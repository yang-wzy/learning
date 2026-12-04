import { clamp } from '../core/math.js';
import { GESTURE } from '../core/config.js';

/**
 * 手势状态机（边沿触发，避免「一直张着手」重复引爆）
 *
 * 输入信号有两条，优先用手势分类，分类不可靠时退回张力阈值：
 *
 *   signal = 'fist'   ← GestureRecognizer 输出 Closed_Fist
 *   signal = 'open'   ← GestureRecognizer 输出 Open_Palm
 *   其它分类 / None 时，用 tension 兜底：
 *        tension < 0.32 → 'fist'
 *        tension > 0.66 → 'open'
 *        中间           → 'neutral'
 *
 * 状态迁移：
 *   连续 holdFrames 帧 'fist'  → 进入 CHARGING（蓄能），并「上膛」armed = true
 *   连续 holdFrames 帧 'open' 且 armed 且当前在 CHARGING → **引爆一次**
 *   引爆后 armed = false，必须重新握拳才能再次引爆（这就是「不重复引爆」的保证）
 *
 * 另外两条兜底：
 *   1) 蓄能满（默认 1.15s）自动引爆一次，避免用户一直攥拳却看不到效果；
 *   2) 引爆后 0.28s 冷却，防止抖动连发。
 */

export const STATE = {
  IDLE: 'idle',
  CHARGING: 'charging',
  OPEN: 'open',
};

export class GestureMachine {
  constructor(options = {}) {
    this.close = options.closeThreshold ?? GESTURE.closeThreshold; // 0.32
    this.open = options.openThreshold ?? GESTURE.openThreshold; // 0.66
    this.rearm = options.rearm ?? GESTURE.rearm; // 0.40
    this.holdFrames = options.holdFrames ?? GESTURE.holdFrames; // 3
    this.autoRelease = options.autoRelease ?? GESTURE.autoRelease; // 1.15s
    this.cooldown = options.cooldown ?? GESTURE.cooldown; // 0.28s
    this.chargeRate = options.chargeRate ?? 0.55; // 每秒基础充能速度

    this.reset();
  }

  reset() {
    this.state = STATE.IDLE;
    this.charge = 0;
    this.charging = false;
    this.armed = true; // 「上膛」标志：只有蓄能过才能引爆
    this.openFrames = 0;
    this.closeFrames = 0;
    this.cooldownLeft = 0;
    this.lastTension = 0.5;
    this.lastSignal = 'neutral';
    this.hasHand = false;
    this.handLostFor = 0;
    this.fireCount = 0;
    this.lastFireIntensity = 0;
    this.lastFireReason = '';
  }

  /**
   * 把一帧输入解析成 'fist' | 'open' | 'neutral'
   * @param {object} frame { hasHand, tension, gesture }
   */
  resolveSignal(frame) {
    const tension = clamp(frame?.tension ?? this.lastTension, 0, 1);
    this.lastTension = tension;

    if (!frame?.hasHand) return 'neutral';

    const g = frame.gesture;
    if (g === 'fist') return 'fist';
    if (g === 'open') return 'open';

    // 模型给的分类是 None / 其它手势时，用张力兜底
    if (tension < this.close) return 'fist';
    if (tension > this.open) return 'open';
    return 'neutral';
  }

  /**
   * 推进一个识别帧。
   * @param {object} frame { hasHand, tension, gesture }
   * @param {number} dt 距离上一帧的秒数
   * @param {number} hardCharge 外部强制蓄能（键盘长按 / 自动演示 = 1）
   */
  update(frame, dt, hardCharge = 0) {
    const events = [];
    const hasHand = !!frame?.hasHand;
    const signal = hardCharge > 0 ? 'fist' : this.resolveSignal(frame);
    this.lastSignal = signal;

    // 手丢失：连续 0.3 秒没有手才判定为「离开」
    if (hasHand) {
      this.hasHand = true;
      this.handLostFor = 0;
    } else {
      this.handLostFor += dt;
      if (this.handLostFor > 0.3) this.hasHand = false;
    }

    this.cooldownLeft = Math.max(0, this.cooldownLeft - dt);

    // ---- 握拳：进入蓄能 ----
    if (signal === 'fist') {
      this.closeFrames += 1;
      this.openFrames = 0;
      if (this.closeFrames >= this.holdFrames && this.state !== STATE.CHARGING) {
        this.state = STATE.CHARGING;
        this.charging = true;
        this.armed = true;
        events.push({ type: 'chargeStart' });
      }
    } else {
      this.closeFrames = 0;
    }

    // ---- 张手：上升沿引爆（同一段「张开」只会触发一次）----
    if (signal === 'open') {
      this.openFrames += 1;
      const canFire =
        this.armed &&
        this.state === STATE.CHARGING &&
        this.openFrames >= this.holdFrames &&
        this.cooldownLeft <= 0;

      if (canFire) {
        const intensity = clamp(0.6 + this.charge * 0.8, 0.6, 1.4);
        events.push({ type: 'fire', intensity, reason: 'open' });
        this.fireCount += 1;
        this.lastFireIntensity = intensity;
        this.lastFireReason = 'open';
        this.armed = false; // 关键：必须重新握拳才能再次引爆
        this.charging = false;
        this.charge = 0;
        this.cooldownLeft = this.cooldown;
      }
      if (this.openFrames >= this.holdFrames) this.state = STATE.OPEN;
    } else {
      this.openFrames = 0;
    }

    // ---- 蓄能进度 ----
    if (this.charging) {
      // 拳头越紧充能越快；用张力换算「紧握程度」，分类驱动时给一个中性值
      const tightness = clamp((this.close - this.lastTension) / this.close, 0, 1);
      const grip = signal === 'fist' ? 0.55 + 0.75 * tightness : 0.55;
      this.charge = clamp(this.charge + dt * this.chargeRate * grip, 0, 1);

      if (this.charge >= 1) {
        const intensity = 1.4;
        events.push({ type: 'fire', intensity, reason: 'full' });
        this.fireCount += 1;
        this.lastFireIntensity = intensity;
        this.lastFireReason = 'full';
        this.charge = 0;
        this.charging = false;
        this.armed = false;
        this.state = STATE.OPEN;
        this.cooldownLeft = this.cooldown;
      }
    }

    // 未在蓄能时能量自然回落
    if (!this.charging && this.charge > 0) {
      this.charge = Math.max(0, this.charge - dt * 0.9);
    }

    // 重新握拳后重新上膛（分类驱动时靠 fist 信号；兜底时靠张力回落到 0.40 以下）
    if (this.state !== STATE.CHARGING) {
      if (signal === 'fist' || this.lastTension < this.rearm) {
        this.armed = true;
      }
      if (signal !== 'fist' && this.openFrames === 0) {
        this.charging = false;
      }
      // 手长时间离开则回空闲
      if (!hasHand && this.handLostFor > 0.8) this.state = STATE.IDLE;
    } else {
      this.armed = true;
    }

    return events;
  }

  /** HUD 文案用的状态描述 */
  describe() {
    switch (this.state) {
      case STATE.CHARGING:
        return '蓄能中';
      case STATE.OPEN:
        return '已绽放 · 重新握拳再施放';
      default:
        return '待机 · 握拳开始蓄能';
    }
  }
}

export { STATE as GESTURE_STATE };
