/**
 * 设备能力探测与画质档位配置
 *
 * 这里集中定义「画质档位」和「按设备自动选择初值」的逻辑：
 *  - 安卓 / 移动端：轻量 3000、标准 6000、高画质 9000（上限 10000）
 *  - 桌面端：轻量 6000、标准 12000、高画质 18000（上限 20000）
 * 运行中还会由 QualityManager 依据实际 FPS 动态下调。
 */

export const TIERS = ['lite', 'standard', 'high'];

export const TIER_LABEL = {
  lite: '轻量',
  standard: '标准',
  high: '高画质',
};

/** 单个粒子池的总容量上限（所有烟花共享，超出即复用最旧粒子） */
export const POOL_CAPACITY_MOBILE = 16000;
export const POOL_CAPACITY_DESKTOP = 30000;

/**
 * 三档画质的渲染参数。
 * particleBudget 不是「创建多少粒子」，而是「同时存活粒子的软上限」，
 * Firework 会按它决定单次爆炸的粒子数。
 */
const TIER_TABLE = {
  lite: {
    particleBudget: { mobile: 3000, desktop: 6000 },
    maxConcurrent: 3,
    pixelRatio: { mobile: 1.0, desktop: 1.25 },
    glow: 0.55,
    trail: 0.5,
    sparkle: 0.55,
    shellCount: 1,
    background: 'simple',
  },
  standard: {
    particleBudget: { mobile: 6000, desktop: 12000 },
    maxConcurrent: 4,
    pixelRatio: { mobile: 1.25, desktop: 1.5 },
    glow: 0.85,
    trail: 0.8,
    sparkle: 0.8,
    shellCount: 1,
    background: 'aurora',
  },
  high: {
    particleBudget: { mobile: 9000, desktop: 18000 },
    maxConcurrent: 5,
    pixelRatio: { mobile: 1.5, desktop: 1.5 },
    glow: 1.0,
    trail: 1.0,
    sparkle: 1.0,
    shellCount: 2,
    background: 'aurora',
  },
};

export function tierSettings(tier, kind) {
  const isMobile = kind === 'mobile';
  const t = TIER_TABLE[tier] ?? TIER_TABLE.standard;
  return {
    tier,
    isMobile,
    particleBudget: isMobile ? t.particleBudget.mobile : t.particleBudget.desktop,
    maxConcurrent: t.maxConcurrent,
    pixelRatio: isMobile ? t.pixelRatio.mobile : t.pixelRatio.desktop,
    glow: t.glow,
    trail: t.trail,
    sparkle: t.sparkle,
    shellCount: t.shellCount,
    background: t.background,
  };
}

export function isMobileDevice() {
  const ua = navigator.userAgent || '';
  const uaMobile = /Android|iPhone|iPad|iPod|Windows Phone|Mobile/i.test(ua);
  const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  const small = Math.min(screen.width, screen.height) <= 820;
  const cores = navigator.hardwareConcurrency || 4;
  // 判定为移动端的条件：UA 命中，或（触屏 + 小屏）
  return uaMobile || (coarse && small) || cores <= 3;
}

export function isAndroid() {
  return /Android/i.test(navigator.userAgent || '');
}

export function isIOS() {
  return /iPhone|iPad|iPod/i.test(navigator.userAgent || '');
}

/**
 * 初始画质档位：按设备类型 + 硬件线索给一个保守的起点。
 * 之后 QualityManager 会根据真实帧率继续升降档。
 */
export function pickInitialTier(kind) {
  const cores = navigator.hardwareConcurrency || 4;
  const mem = navigator.deviceMemory || 4;
  if (kind === 'mobile') {
    // 中低端安卓：核心数少或内存小 => 轻量起步
    if (cores <= 4 || mem <= 4 || isIOS()) return 'lite';
    if (cores >= 8 && mem >= 6) return 'standard';
    return 'standard';
  }
  if (cores >= 8) return 'high';
  if (cores >= 4) return 'standard';
  return 'lite';
}

export const CAPACITY = (kind) =>
  kind === 'mobile' ? POOL_CAPACITY_MOBILE : POOL_CAPACITY_DESKTOP;

/** 手势状态机的阈值（见 src/input/gestureSource.js 的说明） */
export const GESTURE = {
  closeThreshold: 0.32, // tension < 0.32 => 握拳蓄能
  openThreshold: 0.66, // tension > 0.66 => 张开（边沿触发引爆）
  rearm: 0.4, // 必须回到该值以下才重新「上膛」
  tensionSmoothing: 0.35, // 指数平滑系数
  holdFrames: 3, // 连续命中帧数，避免抖动误触
  autoRelease: 1.15, // 蓄满所需秒数（满蓄能自动引爆，兜底）
  cooldown: 0.28, // 引爆后的最小冷却时间（秒）
};

/**
 * MediaPipe Tasks for Web（GestureRecognizer）配置
 *
 * 与旧版 @mediapipe/hands 的区别：
 *  - 新版一次性输出「21 点关键点 + 手势分类（Closed_Fist / Open_Palm …）」；
 *  - 没有 modelComplexity，改为 numHands + 三个置信度；
 *  - runningMode 固定 VIDEO，在 Worker 里跑。
 */
export const HAND_TRACKING = {
  intervalMs: 66, // ≈15 FPS（手在画面里较大时）
  intervalMsFar: 50, // 手较小时提高采样率，用更多样本换稳定
  maxNumHands: 2,
  minDetectionConfidence: 0.55,
  minHandPresenceConfidence: 0.5,
  minTrackingConfidence: 0.5,
  videoWidth: 640,
  videoHeight: 480,
  videoFps: 30,
  // One-Euro 滤波参数（见 input/tension.js：静止压抖、动作低延迟）
  filterMinCutoff: 1.6,
  filterBeta: 0.28,
};
