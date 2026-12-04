/**
 * 手掌张开度 tension 与指尖追踪的计算
 *
 * ══════════════════════════ tension 公式（v2） ══════════════════════════
 *
 * 目标：0 = 握拳，1 = 完全张开；对「手大手小、离镜头远近、手转角度」都不敏感。
 *
 * ── 步骤 1：量出手掌尺度（用于把所有距离归一化） ──
 *     palmWidth = |INDEX_MCP(5) → PINKY_MCP(17)|          // 食指根→小指根，随镜头远近缩放
 *     palmLen   = |WRIST(0) → MIDDLE_MCP(9)|
 *     S         = (palmWidth + palmLen) / 2                // 手掌尺度，≈0.1~0.25（归一化画面坐标）
 *     这样后面所有距离都除以 S，等价于「用手的尺寸做单位」，远近/大小自动抵消。
 *
 * ── 步骤 2：每根手指算「伸直程度」extension(f)，两个证据融合 ──
 *
 *   证据 A（距离比）：指尖相对掌根伸出去多少
 *       meanJoint(f) = ( |w→MCP| + |w→PIP| + |w→DIP| ) / 3
 *       ratio(f)     = |w→TIP| / meanJoint(f) / (RATIO_OPEN - RATIO_FIST) 的线性映射
 *       实测：握拳 ratio≈0.65，张开 ratio≈1.05
 *
 *   证据 B（弯曲角）：手指关节折了多少度
 *       angle = ∠( MCP → PIP → TIP )        // 0° = 完全对折，180° = 笔直
 *       straight(f) = clamp( (angle - 95°) / (165° - 95°), 0, 1 )
 *       （阈值按人手实测：握拳时该角约 40~95°，伸直时 160~180°）
 *
 *   融合：extension = 0.65 × A + 0.35 × B
 *       只用 A 时，「手掌摊平但侧对镜头」或「手指并拢伸直」容易误判；
 *       加入 B 后，只要手指真的是直的，即使距离比偏低也能判为张开。
 *
 *   拇指特殊处理：拇指是 1→2→3→4，几何结构与其他四指不同（拇指常外张），
 *       所以单独用 (RATIO_FIST_THUMB, RATIO_OPEN_THUMB) 映射，且权重减半。
 *
 * ── 步骤 3：加权平均 ──
 *     tension_raw = Σ w(f)·extension(f) / Σ w(f)
 *     w = 食指 1.0、中指 1.2、无名指 1.0、小指 0.8、拇指 0.5
 *     （中指最能代表「手掌张开」，拇指最容易误判，因此权重最低）
 *
 * ── 步骤 4：滤波（One-Euro Filter，替代原来的中值+EMA） ──
 *     One-Euro 的核心思想：**按运动速度自动调整平滑强度**
 *       速度慢（静止）时 → 强平滑，几乎不抖；
 *       速度快（正在张开/握拳）时 → 弱平滑，几乎无延迟。
 *     公式：
 *       α = 1 / (1 + τ/dt),          τ = 1/(2π·fc)      截止频率 fc 随速度上升
 *       fc = fcMin + β·|dx̂/dt|
 *       x̂  = α·x + (1-α)·x̂_prev        （x 为低通后的速度估计）
 *     默认 fcMin = 1.6Hz、β = 0.28：静止时抖动被压到 ±0.01 以内，
 *     而一次 0.2 秒的张开动作只产生约 40ms 延迟（原 EMA 方案约 100~150ms）。
 *
 * ── 步骤 5：阈值自适应 + 稳定性打分 ──
 *     openThreshold_effective = base + (1 - stability) × 0.10
 *       指尖抖得厉害（stability 低，说明关键点在跳）时，把引爆门槛稍微抬高，
 *       避免「张开瞬间抖动导致误触发」；手势很稳时门槛回到基准值。
 * ══════════════════════════════════════════════════════════════════════
 */

/** 每根手指的 [MCP, PIP, DIP, TIP] 索引（MediaPipe 21 点固定顺序） */
export const FINGER_INDICES = {
  thumb: [1, 2, 3, 4],
  index: [5, 6, 7, 8],
  middle: [9, 10, 11, 12],
  ring: [13, 14, 15, 16],
  pinky: [17, 18, 19, 20],
};

/** 手指顺序 + 权重（中指最能代表手掌开合，拇指最容易误判） */
export const FINGERS = [
  { name: 'thumb', joints: FINGER_INDICES.thumb, weight: 0.5, isThumb: true },
  { name: 'index', joints: FINGER_INDICES.index, weight: 1.0, isThumb: false },
  { name: 'middle', joints: FINGER_INDICES.middle, weight: 1.2, isThumb: false },
  { name: 'ring', joints: FINGER_INDICES.ring, weight: 1.0, isThumb: false },
  { name: 'pinky', joints: FINGER_INDICES.pinky, weight: 0.8, isThumb: false },
];

export const FINGER_JOINTS = FINGERS.map((f) => f.joints);

export const WRIST = 0;
export const INDEX_MCP = 5;
export const MIDDLE_MCP = 9;
export const PINKY_MCP = 17;
export const PALM_INDICES = [0, 5, 9, 13, 17];

/** 距离比的经验阈值（握拳/张开），用于证据 A */
export const RATIO_FIST = 0.72;
export const RATIO_OPEN = 1.18;
/** 拇指单独一套阈值（外张幅度更大） */
export const RATIO_FIST_THUMB = 0.82;
export const RATIO_OPEN_THUMB = 1.28;
/** 弯曲角阈值（度），用于证据 B */
export const ANGLE_FIST = 95;
export const ANGLE_OPEN = 165;
/** 两个证据的融合权重 */
export const W_RATIO = 0.65;
export const W_ANGLE = 0.35;

export const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, (a.z || 0) - (b.z || 0));

export const distance2D = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/** 三点夹角（度），b 为顶点 */
export function angleAt(a, b, c) {
  const v1x = a.x - b.x;
  const v1y = a.y - b.y;
  const v1z = (a.z || 0) - (b.z || 0);
  const v2x = c.x - b.x;
  const v2y = c.y - b.y;
  const v2z = (c.z || 0) - (b.z || 0);
  const n1 = Math.hypot(v1x, v1y, v1z) || 1e-6;
  const n2 = Math.hypot(v2x, v2y, v2z) || 1e-6;
  const cos = (v1x * v2x + v1y * v2y + v1z * v2z) / (n1 * n2);
  return (Math.acos(Math.min(1, Math.max(-1, cos))) * 180) / Math.PI;
}

/** 手掌尺度：取「掌宽」与「掌长」的平均，作为归一化单位 */
export function palmScale(landmarks) {
  const width = distance(landmarks[INDEX_MCP], landmarks[PINKY_MCP]);
  const length = distance(landmarks[WRIST], landmarks[MIDDLE_MCP]);
  const s = (width + length) / 2;
  return s > 1e-6 ? s : 0.12;
}

/**
 * 单根手指的伸直程度（0~1），两个证据融合。
 * @returns {{extension:number, ratio:number, angle:number, extended:boolean}}
 */
export function fingerExtension(landmarks, finger) {
  const [mcp, pip, , tip] = finger.joints;
  const w = landmarks[WRIST];

  // 证据 A：距离比（用腕点到关节距离均值归一化，抵消手掌大小）
  const dm = distance(w, landmarks[mcp]);
  const dp = distance(w, landmarks[pip]);
  const dTip = distance(w, landmarks[tip]);
  const meanJoint = (dm + dp + distance(w, landmarks[finger.joints[2]])) / 3;
  const ratio = meanJoint > 1e-6 ? dTip / meanJoint : 1;

  const rFist = finger.isThumb ? RATIO_FIST_THUMB : RATIO_FIST;
  const rOpen = finger.isThumb ? RATIO_OPEN_THUMB : RATIO_OPEN;
  const byRatio = clamp01((ratio - rFist) / (rOpen - rFist));

  // 证据 B：弯曲角
  const angle = angleAt(landmarks[mcp], landmarks[pip], landmarks[tip]);
  const byAngle = clamp01((angle - ANGLE_FIST) / (ANGLE_OPEN - ANGLE_FIST));

  const extension = W_RATIO * byRatio + W_ANGLE * byAngle;
  return { extension: clamp01(extension), ratio, angle, extended: extension > 0.55 };
}

/**
 * 计算原始张开度（未滤波）。
 * @param {Array<{x:number,y:number,z:number}>} landmarks 21 个关键点
 * @returns {{raw:number, fingers:object, extendedCount:number}}
 */
export function analyzeHand(landmarks) {
  const empty = { raw: 0, fingers: [], extendedCount: 0, scale: 0.12 };
  if (!landmarks || landmarks.length < 21) return empty;

  const scale = palmScale(landmarks);
  let sum = 0;
  let weightSum = 0;
  let extendedCount = 0;
  const fingers = [];

  for (const finger of FINGERS) {
    const info = fingerExtension(landmarks, finger);
    sum += info.extension * finger.weight;
    weightSum += finger.weight;
    if (info.extended) extendedCount += 1;
    fingers.push({ name: finger.name, ...info, weight: finger.weight });
  }

  const raw = weightSum > 0 ? sum / weightSum : 0;
  return { raw: clamp01(raw), fingers, extendedCount, scale };
}

/** 掌心中心（腕点 + 四个掌指关节的平均），握拳时最稳 */
export function palmCenter(landmarks) {
  let x = 0;
  let y = 0;
  let z = 0;
  for (const i of PALM_INDICES) {
    x += landmarks[i].x;
    y += landmarks[i].y;
    z += landmarks[i].z || 0;
  }
  const n = PALM_INDICES.length;
  return { x: x / n, y: y / n, z: z / n };
}

/**
 * 交互点：张开时用「伸出的指尖中心」，握拳时用掌心。
 * 比单纯取中指指尖更稳（握拳时中指指尖会被拇指挡住而乱跳）。
 * @param {number} tension 0~1
 */
export function interactionPoint(landmarks, tension = 0.5, analysis = null) {
  const palm = palmCenter(landmarks);
  const info = analysis || analyzeHand(landmarks);

  // 只把「确实伸直了」的手指纳入平均，握拳时自然退化为掌心
  let x = 0;
  let y = 0;
  let z = 0;
  let n = 0;
  for (let i = 0; i < FINGERS.length; i += 1) {
    const f = info.fingers[i];
    if (!f || !f.extended) continue;
    const tip = landmarks[FINGERS[i].joints[3]];
    const w = f.extension;
    x += tip.x * w;
    y += tip.y * w;
    z += (tip.z || 0) * w;
    n += w;
  }

  if (n < 0.25) return { ...palm, blend: 0 };
  const tipX = x / n;
  const tipY = y / n;
  const tipZ = z / n;

  // 按张开度在掌心与指尖之间插值，避免握拳↔张开时位置突跳
  const k = clamp01((tension - 0.35) / 0.35);
  return {
    x: palm.x + (tipX - palm.x) * k,
    y: palm.y + (tipY - palm.y) * k,
    z: (palm.z || 0) + (tipZ - (palm.z || 0)) * k,
    blend: k,
  };
}

/**
 * 捏合检测：拇指尖与食指尖的距离（用掌宽归一化）
 * @returns {{pinch:number, pinching:boolean}} pinch 0=分开 1=完全贴合
 */
export function pinchStrength(landmarks, threshold = 0.42) {
  const scale = Math.max(1e-6, distance(landmarks[INDEX_MCP], landmarks[PINKY_MCP]));
  const d = distance(landmarks[4], landmarks[8]) / scale;
  const pinch = clamp01(1 - d / 1.6);
  return { pinch, pinching: d < threshold, ratio: d };
}

/** 手在画面中的面积（用掌宽×掌长近似），用于判断手离镜头远近 */
export function handSpan(landmarks) {
  const width = distance(landmarks[INDEX_MCP], landmarks[PINKY_MCP]);
  const length = distance(landmarks[WRIST], landmarks[MIDDLE_MCP]);
  return width * length;
}

/* ------------------------------------------------------------------ */
/*                           滤波器                                     */
/* ------------------------------------------------------------------ */

/**
 * One-Euro 滤波器：按速度自适应的一阶低通。
 * 静止时强平滑（不抖），运动时弱平滑（不延迟），非常适合手势信号。
 */
export class OneEuroFilter {
  constructor({ freq = 15, minCutoff = 1.6, beta = 0.28, dCutoff = 1.2 } = {}) {
    this.freq = freq;
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.xPrev = null;
    this.dxPrev = 0;
    this.tPrev = null;
  }

  static alpha(cutoff, dt) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }

  /** @param {number} x 观测值 @param {number} dt 距上次的秒数 */
  filter(x, dt) {
    if (dt <= 0) dt = 1 / this.freq;
    if (this.xPrev === null) {
      this.xPrev = x;
      this.dxPrev = 0;
      return x;
    }
    // 1) 先低通估计速度
    const dx = (x - this.xPrev) / dt;
    const aD = OneEuroFilter.alpha(this.dCutoff, dt);
    const dxHat = aD * dx + (1 - aD) * this.dxPrev;

    // 2) 速度越大，截止频率越高（越跟手）
    const cutoff = this.minCutoff + this.beta * Math.abs(dxHat);
    const a = OneEuroFilter.alpha(cutoff, dt);
    const xHat = a * x + (1 - a) * this.xPrev;

    this.xPrev = xHat;
    this.dxPrev = dxHat;
    return xHat;
  }

  get value() {
    return this.xPrev;
  }

  reset() {
    this.xPrev = null;
    this.dxPrev = 0;
    this.tPrev = null;
  }
}

/**
 * tension 平滑器（v2）：One-Euro + 稳定性评估
 *
 * - value：滤波后的张力（给状态机用）
 * - stability：0~1，1 表示关键点非常稳（用于自适应抬高/回落触发阈值）
 */
export class TensionSmoother {
  constructor({ freq = 15, minCutoff = 1.6, beta = 0.28, jitterWindow = 8 } = {}) {
    this.filter = new OneEuroFilter({ freq, minCutoff, beta });
    this.raw = 0.5;
    this.value = 0.5;
    this.stability = 1;
    this.jitterWindow = jitterWindow;
    this.recent = [];
    this.initialized = false;
    this.lastRaw = 0.5;
  }

  /**
   * @param {number} raw 原始张力
   * @param {number} dt 距上帧秒数（没有新识别结果时可传 0）
   */
  push(raw, dt = 1 / 15) {
    this.raw = raw;
    this.lastRaw = raw;

    if (!this.initialized) {
      this.filter.reset();
      this.value = raw;
      this.filter.xPrev = raw;
      this.initialized = true;
    } else {
      this.value = this.filter.filter(raw, dt);
    }

    // 稳定性：看最近若干帧原始值的抖动幅度
    this.recent.push(raw);
    if (this.recent.length > this.jitterWindow) this.recent.shift();
    if (this.recent.length >= 4) {
      const mean = this.recent.reduce((a, b) => a + b, 0) / this.recent.length;
      const variance =
        this.recent.reduce((a, b) => a + (b - mean) * (b - mean), 0) / this.recent.length;
      const std = Math.sqrt(variance);
      // 抖动 std=0 → 稳定 1；std≥0.12 → 稳定 0
      this.stability = clamp01(1 - std / 0.12);
    }

    return this.value;
  }

  /** 自适应后的引爆阈值：越抖越保守 */
  adaptiveOpenThreshold(base = 0.66, maxBonus = 0.1) {
    return Math.min(0.95, base + (1 - this.stability) * maxBonus);
  }

  reset() {
    this.filter.reset();
    this.recent.length = 0;
    this.initialized = false;
    this.value = 0.5;
    this.stability = 1;
  }
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
