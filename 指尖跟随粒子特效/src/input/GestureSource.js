import { clamp } from '../core/math.js';
import { GESTURE } from '../core/config.js';
import { GestureMachine } from './GestureMachine.js';
import { HandTracker, TRACK_ERROR, TRACK_ERROR_TEXT } from './HandTracker.js';
import { AutoDemo } from './AutoDemo.js';

export const MODE = {
  AUTO: 'auto',
  HAND: 'hand',
  POINTER: 'pointer',
};

const TAP_MAX = 0.18; // 短于该秒数的按压视为「点击直接施放」

/**
 * 鼠标 / 触屏输入源
 *
 * 与摄像头完全无关的备用操作：
 *   - 按住：开始蓄能（光球跟随指针聚集）
 *   - 松开：引爆（蓄能时间越长强度越高）
 *   - 快速点击：直接施放一次烟花
 * 同一套代码同时支持 Pointer Events（鼠标 / 触屏 / 触控笔）。
 */
export class PointerSource {
  constructor() {
    this.x = 0.5;
    this.y = 0.5;
    this.pressed = false;
    this.pressTime = 0;
    this.elapsed = 0;
    this.energy = 0;
    this.moved = 0;
    this.lastEventTime = 0;
    this.source = 'mouse';
  }

  attach(target, hooks = {}) {
    this.hooks = hooks;
    this.target = target;
    this.onDown = (e) => this.down(e);
    this.onMove = (e) => this.move(e);
    this.onUp = (e) => this.up(e);
    this.onCancel = () => this.cancel();

    target.addEventListener('pointerdown', this.onDown);
    target.addEventListener('pointermove', this.onMove);
    target.addEventListener('pointerup', this.onUp);
    target.addEventListener('pointercancel', this.onCancel);
    target.addEventListener('pointerleave', this.onCancel);
    target.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  detach() {
    const t = this.target;
    if (!t) return;
    t.removeEventListener('pointerdown', this.onDown);
    t.removeEventListener('pointermove', this.onMove);
    t.removeEventListener('pointerup', this.onUp);
    t.removeEventListener('pointercancel', this.onCancel);
    t.removeEventListener('pointerleave', this.onCancel);
    this.target = null;
  }

  toLocal(e) {
    const rect = this.target.getBoundingClientRect();
    return {
      x: clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1),
      y: clamp((e.clientY - rect.top) / Math.max(1, rect.height), 0, 1),
    };
  }

  down(e) {
    // 只响应主键 / 触摸
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const p = this.toLocal(e);
    this.x = p.x;
    this.y = p.y;
    this.pressed = true;
    this.elapsed = 0;
    this.energy = 0;
    this.moved = 0;
    this.source = e.pointerType || 'mouse';
    this.hooks?.onInteract?.();
  }

  move(e) {
    const p = this.toLocal(e);
    this.moved += Math.hypot(p.x - this.x, p.y - this.y);
    this.x = p.x;
    this.y = p.y;
    this.lastEventTime = performance.now() / 1000;
  }

  up(e) {
    if (!this.pressed) return;
    const p = e ? this.toLocal(e) : { x: this.x, y: this.y };
    this.x = p.x;
    this.y = p.y;
    this.pressed = false;

    if (this.elapsed < TAP_MAX) {
      // 快速点击 -> 直接施放
      this.hooks?.onTap?.({ x: this.x, y: this.y });
    } else {
      // 长按松开 -> 引爆（能量越高越强）
      const intensity = clamp(0.7 + this.energy * 0.7, 0.7, 1.4);
      this.hooks?.onRelease?.({ x: this.x, y: this.y, intensity });
    }
    this.energy = 0;
    this.elapsed = 0;
  }

  cancel() {
    if (!this.pressed) return;
    this.pressed = false;
    this.energy = 0;
    this.elapsed = 0;
    this.hooks?.onCancel?.();
  }

  update(dt) {
    if (this.pressed) {
      this.elapsed += dt;
      this.energy = clamp(this.energy + dt * 0.75, 0, 1);
    }
    return {
      hasHand: this.pressed,
      tension: this.pressed ? clamp(1 - this.energy, 0, 1) : 0.85,
      raw: this.pressed ? clamp(1 - this.energy, 0, 1) : 0.85,
      point: { x: this.x, y: this.y },
      phase: this.pressed ? 'charge' : 'idle',
      pointer: true,
    };
  }
}

/**
 * 输入总控
 *
 * 三种模式共用同一个手势状态机，因此「握拳蓄能 / 张开引爆 / 不重复引爆」的规则
 * 在摄像头、鼠标、触屏、自动演示下完全一致。
 */
export class GestureSource {
  constructor({ video, onStatus, onError, onToast } = {}) {
    this.mode = MODE.AUTO;
    this.onStatus = onStatus || (() => {});
    this.onError = onError || (() => {});
    this.onToast = onToast || (() => {});
    this.onCameraFrame = null; // HUD 用来画摄像头预览

    this.machine = new GestureMachine();
    this.tracker = new HandTracker({
      video,
      onStatus: (s) => this.onStatus(s),
      onError: (e) => this.onError(e),
    });
    this.pointer = new PointerSource();
    this.demo = new AutoDemo();
  }

  /** 摄像头是否已经打开 */
  get cameraOn() {
    return !!this.tracker.stream;
  }

  get cameraStream() {
    return this.tracker.stream;
  }

  attachPointer(target, hooks) {
    this.pointer.attach(target, hooks);
  }

  detachPointer() {
    this.pointer.detach();
  }

  /** 切换到摄像头手势模式 */
  async enableHandMode() {
    if (!HandTracker.isSupported()) {
      const err = new Error(TRACK_ERROR_TEXT[TRACK_ERROR.UNSUPPORTED]);
      err.code = TRACK_ERROR.UNSUPPORTED;
      this.onError(err);
      return false;
    }
    try {
      await this.tracker.start();
      this.setMode(MODE.HAND);
      return true;
    } catch (err) {
      const code = err?.code || TRACK_ERROR.UNKNOWN;
      const e = new Error(TRACK_ERROR_TEXT[code] || TRACK_ERROR_TEXT[TRACK_ERROR.UNKNOWN]);
      e.code = code;
      e.cause = err;
      this.onError(e);
      return false;
    }
  }

  /** 关闭摄像头 */
  disableHandMode({ autoFallback = true } = {}) {
    this.tracker.stopCamera();
    if (autoFallback && this.mode === MODE.HAND) {
      this.setMode(MODE.POINTER);
    }
  }

  setMode(mode, { restart = false } = {}) {
    if (mode === this.mode && !restart) return;
    this.mode = mode;
    this.machine.reset();
    this.demo.reset();
    if (mode !== MODE.HAND) {
      // 离开手势模式时保留摄像头轨道（用户可能只是临时切回来），
      // 但停止推理以省电
      this.tracker.pause();
    } else if (this.tracker.stream) {
      this.tracker.resume();
    }
    this.onStatus({ stage: 'mode', message: `已切换到${modeLabel(mode)}` });
  }

  /** 摄像头不可用时的降级：自动演示 -> 鼠标/触屏 */
  fallback() {
    this.setMode(MODE.POINTER);
    this.onToast?.({
      type: 'warn',
      title: '已切换到鼠标 / 触屏模式',
      message: '摄像头不可用时依然可以按住蓄能、松手引爆。',
      duration: 5200,
    });
  }

  /**
   * 每帧推进：返回统一的手势帧
   * @returns {{hasHand:boolean,tension:number,raw:number,point:{x:number,y:number},phase:string}}
   */
  update(dt, nowMs) {
    if (this.mode === MODE.AUTO) {
      return this.demo.update(dt);
    }
    if (this.mode === MODE.HAND) {
      this.tracker.update(nowMs, dt);
      return handFrame(this.tracker.frame);
    }
    return this.pointer.update(dt);
  }

  /** 推进状态机（由 App 用识别帧的间隔作为 dt 调用） */
  stepMachine(frame, dt, hardCharge = 0) {
    return this.machine.update(frame, dt, hardCharge);
  }

  get cameraAspect() {
    const v = this.tracker.video;
    if (v && v.videoWidth && v.videoHeight) return v.videoWidth / v.videoHeight;
    return 4 / 3;
  }
}

/** 把 MediaPipe 的关键点结果换算成统一的 0~1 画面坐标帧 */
function handFrame(f) {
  if (!f.hasHand) {
    return {
      hasHand: false,
      tension: f.tension,
      raw: f.raw,
      gesture: 'none',
      point: { x: 0.5, y: 0.5 },
      phase: 'lost',
    };
  }
  const tension = f.tension;
  const tip = f.point;
  const palm = f.palm;
  // 前置摄像头 + 摄像头背景做了水平镜像，所以坐标也要镜像，
  // 这样画面里「手往左移，光效也往左移」
  const point = {
    x: clamp(1 - tip.x, 0, 1),
    y: clamp(tip.y, 0, 1),
  };
  // 握拳时指尖不可靠，改用掌心；再按张开度插值，避免位置突跳
  const k = clamp(tension / GESTURE.openThreshold, 0, 1);
  const palmX = clamp(1 - (palm?.x ?? tip.x), 0, 1);
  const palmY = clamp(palm?.y ?? tip.y, 0, 1);
  point.x = palmX + (point.x - palmX) * k;
  point.y = palmY + (point.y - palmY) * k;

  return {
    hasHand: true,
    tension,
    raw: f.raw,
    // GestureRecognizer 的分类直接透传给状态机（fist / open / neutral / none）
    gesture: f.gesture || 'none',
    gestureScore: f.gestureScore ?? 0,
    stability: f.stability ?? 1,
    quality: f.quality ?? 1,
    point,
    palm: { x: palmX, y: palmY },
    phase:
      f.gesture === 'fist'
        ? 'charge'
        : f.gesture === 'open'
          ? 'open'
          : tension < GESTURE.closeThreshold
            ? 'charge'
            : tension > GESTURE.openThreshold
              ? 'open'
              : 'mid',
  };
}

function modeLabel(mode) {
  if (mode === MODE.HAND) return '摄像头手势模式';
  if (mode === MODE.POINTER) return '鼠标 / 触屏模式';
  return '自动演示模式';
}

export { TRACK_ERROR_TEXT, TRACK_ERROR };
