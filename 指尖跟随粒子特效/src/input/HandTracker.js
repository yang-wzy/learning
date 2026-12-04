import { HAND_TRACKING } from '../core/config.js';
import {
  analyzeHand,
  interactionPoint,
  palmCenter,
  palmScale,
  pinchStrength,
  handSpan,
  TensionSmoother,
} from './tension.js';

/**
 * 摄像头 + MediaPipe Tasks for Web 手部识别（GestureRecognizer）
 *
 * 架构（与 google-ai-edge/mediapipe-samples-web 的思路一致）：
 *   主线程：拿到新视频帧 → createImageBitmap → 传给 Worker（零拷贝 transfer）
 *   Worker：GestureRecognizer.recognizeForVideo(bitmap, timestamp) → 回传 21 点 + 手势分类
 *   主线程：算张力（tension.js）、指尖位置、稳定性，供状态机使用
 *
 * 这样推理不占主线程，烟花渲染不会因为识别而掉帧；
 * 同时做背压（上一帧没算完就丢弃新帧），避免延迟越积越大。
 *
 * GestureRecognizer 的手势分类（MediaPipe 官方）：
 *   Closed_Fist / Open_Palm / Pointing_Up / Thumb_Down / Thumb_Up / Victory / ILoveYou / None
 * 本项目只用 Closed_Fist（握拳）与 Open_Palm（张手），其余归为 neutral。
 */

export const TRACK_ERROR = {
  UNSUPPORTED: 'unsupported',
  PERMISSION: 'permission',
  NO_DEVICE: 'no-device',
  BUSY: 'busy',
  MODEL: 'model',
  UNKNOWN: 'unknown',
};

/** 官方分类名 → 本项目内部状态 */
const GESTURE_NAMES = {
  Closed_Fist: 'fist',
  Open_Palm: 'open',
  Pointing_Up: 'point',
  Thumb_Up: 'thumbUp',
  Thumb_Down: 'thumbDown',
  Victory: 'victory',
  ILoveYou: 'neutral',
  None: 'none',
};

export class HandTracker {
  constructor({ video, onStatus, onError } = {}) {
    this.video = video || null;
    this.onStatus = onStatus || (() => {});
    this.onError = onError || (() => {});

    this.worker = null;
    this.workerReady = false;
    this.initPromise = null;
    this.inflight = false;
    this.capturing = false;
    this.stream = null;
    this.running = false;
    this.lastDetect = 0;
    this.lastVideoTime = -1;
    this.lastResultAt = 0;
    this.delegate = null;
    this.inferenceMs = 0;
    this.handCount = 0;

    this.smoother = new TensionSmoother({
      freq: 1000 / HAND_TRACKING.intervalMs,
      minCutoff: HAND_TRACKING.filterMinCutoff,
      beta: HAND_TRACKING.filterBeta,
    });

    this.frame = {
      hasHand: false,
      tension: 0.5,
      raw: 0.5,
      stability: 1,
      gesture: 'none',
      gestureRaw: 'None',
      gestureScore: 0,
      point: null,
      palm: null,
      landmarks: null,
      landmarksList: null,
      handedness: null,
      fingers: null,
      extendedCount: 0,
      palmScale: 0.12,
      span: 0,
      pinch: { pinch: 0, pinching: false, ratio: 9 },
      quality: 0,
    };
  }

  /** 摄像头 API 是否可用 */
  static isSupported() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  }

  /**
   * 手势质量打分（0~1）：手太小、贴边、关键点越界都会降分。
   * 分数过低时状态机不接收该帧，避免「手刚伸进画面一角」就误触发。
   */
  static quality(landmarks) {
    if (!landmarks || landmarks.length < 21) return 0;
    const c = palmCenter(landmarks);
    const scale = palmScale(landmarks);

    const sizeScore = clamp01((scale - 0.045) / 0.075);
    const edge = Math.min(c.x, c.y, 1 - c.x, 1 - c.y);
    const edgeScore = clamp01(edge / 0.07);

    let inRange = 0;
    for (let i = 0; i < 21; i += 1) {
      const p = landmarks[i];
      if (p.x > -0.08 && p.x < 1.08 && p.y > -0.08 && p.y < 1.08) inRange += 1;
    }
    const rangeScore = inRange / 21;

    return clamp01(sizeScore * 0.45 + edgeScore * 0.2 + rangeScore * 0.35);
  }

  /* ----------------------------- 摄像头 ----------------------------- */

  async openCamera() {
    if (!HandTracker.isSupported()) {
      throw withCode(new Error('浏览器不支持摄像头 API'), TRACK_ERROR.UNSUPPORTED);
    }
    if (!window.isSecureContext) {
      throw withCode(
        new Error('当前页面不是安全上下文，浏览器会拒绝摄像头'),
        TRACK_ERROR.PERMISSION
      );
    }
    if (this.stream) return this.stream;

    this.onStatus({ stage: 'camera', message: '正在请求摄像头权限…' });
    const constraints = {
      audio: false,
      video: {
        facingMode: 'user',
        width: { ideal: HAND_TRACKING.videoWidth },
        height: { ideal: HAND_TRACKING.videoHeight },
        frameRate: { ideal: HAND_TRACKING.videoFps, max: 30 },
      },
    };

    try {
      this.stream = await navigator.mediaDevices.getUserMedia(constraints);
    } catch (err) {
      throw withCode(err, classifyMediaError(err));
    }

    if (this.video) {
      this.video.srcObject = this.stream;
      this.video.muted = true;
      this.video.playsInline = true;
      try {
        await this.video.play();
      } catch {
        /* 自动播放被拒时忽略：MediaStream 仍可喂给识别 */
      }
    }
    this.onStatus({ stage: 'camera', message: '摄像头已开启' });
    return this.stream;
  }

  /* ----------------------------- Worker ----------------------------- */

  /** 创建 Worker 并等待模型初始化完成 */
  initWorker() {
    if (this.workerReady) return Promise.resolve();
    if (this.initPromise) return this.initPromise;

    this.initPromise = new Promise((resolve, reject) => {
      let settled = false;
      // 注意：必须用 **绝对 URL**。
      // vite 的 base 是 './'，如果直接把 './wasm' 传给 Worker，
      // Worker 会相对自己的脚本地址（/assets/gesture.worker-xxx.js）解析 → 404。
      const baseHref = new URL(import.meta.env.BASE_URL || './', window.location.href);
      const wasmPath = new URL('wasm/', baseHref).href.replace(/\/$/, '');
      const modelUrl = new URL('models/gesture_recognizer.task', baseHref).href;

      let worker;
      try {
        worker = new Worker(new URL('./gesture.worker.js', import.meta.url), {
          type: 'module',
          name: 'gesture-recognizer',
        });
      } catch (err) {
        reject(withCode(err, TRACK_ERROR.MODEL));
        return;
      }

      this.worker = worker;
      this.onStatus({ stage: 'model', message: '正在加载手势模型（首次约 8MB）…' });

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(withCode(new Error('手势模型初始化超时'), TRACK_ERROR.MODEL));
      }, 30000);

      worker.onmessage = (event) => {
        const data = event.data || {};
        switch (data.type) {
          case 'INIT_DONE': {
            clearTimeout(timer);
            this.workerReady = true;
            this.delegate = data.delegate;
            this.onStatus({
              stage: 'ready',
              message: `手势模型已就绪（${data.delegate} · ${data.initMs}ms）`,
            });
            if (!settled) {
              settled = true;
              resolve();
            }
            break;
          }
          case 'INIT_ERROR': {
            clearTimeout(timer);
            if (!settled) {
              settled = true;
              reject(withCode(new Error(data.error), TRACK_ERROR.MODEL));
            }
            break;
          }
          case 'DELEGATE_FALLBACK': {
            this.delegate = 'CPU';
            this.onStatus({
              stage: 'model',
              message: `GPU 加速不可用，已切换到 CPU 推理（${data.reason}）`,
            });
            break;
          }
          case 'RESULT':
            this.onResult(data);
            break;
          case 'SKIP':
            break;
          case 'DETECT_ERROR':
            if (!this._sentError) {
              this._sentError = true;
              this.onError(withCode(new Error(data.error), TRACK_ERROR.UNKNOWN));
            }
            break;
          default:
            break;
        }
      };

      worker.onerror = (err) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(withCode(new Error(err.message || 'Worker 启动失败'), TRACK_ERROR.MODEL));
        }
      };

      worker.postMessage({
        type: 'INIT',
        wasmPath,
        modelUrl,
        numHands: HAND_TRACKING.maxNumHands,
        minHandDetectionConfidence: HAND_TRACKING.minDetectionConfidence,
        minHandPresenceConfidence: HAND_TRACKING.minHandPresenceConfidence,
        minTrackingConfidence: HAND_TRACKING.minTrackingConfidence,
      });
    });

    return this.initPromise;
  }

  /* ----------------------------- 生命周期 ----------------------------- */

  async start() {
    if (this.running) return;
    await this.initWorker();
    await this.openCamera();
    this.running = true;
    this.lastDetect = 0;
    this.onStatus({ stage: 'ready', message: '手势识别已启动' });
  }

  /**
   * 由渲染循环每帧调用。
   * 内部节流到 12~20FPS，并把帧丢给 Worker 推理；上一帧未完成时直接跳过（背压）。
   */
  update(now) {
    if (!this.running || !this.workerReady || !this.video) return this.frame;
    if (this.video.readyState < 2) return this.frame;

    const span = this.frame.span || 0;
    const interval = span > 0.02 ? HAND_TRACKING.intervalMsFar : HAND_TRACKING.intervalMs;
    if (now - this.lastDetect < interval) return this.frame;

    // 视频时间戳没变说明没有新帧，跳过
    if (this.video.currentTime === this.lastVideoTime) return this.frame;

    // 背压：Worker 还在算上一帧，或上一帧的 bitmap 还没抽出来
    if (this.inflight || this.capturing) return this.frame;

    this.lastDetect = now;
    this.lastVideoTime = this.video.currentTime;

    this.capturing = true;
    const timestampMs = Math.round(now);
    createImageBitmap(this.video)
      .then((bitmap) => {
        this.capturing = false;
        if (!this.running || !this.worker) {
          bitmap.close?.();
          return;
        }
        this.inflight = true;
        this.worker.postMessage({ type: 'DETECT', bitmap, timestampMs }, [bitmap]);
      })
      .catch(() => {
        this.capturing = false;
      });

    return this.frame;
  }

  /* ----------------------------- 结果处理 ----------------------------- */

  /** Worker 回传一帧结果：选主手 → 算张力/指尖/稳定性/手势 */
  onResult(data) {
    this.inflight = false;
    this.inferenceMs = data.inferenceMs || 0;

    const now = performance.now();
    const dt = this.lastResultAt
      ? Math.max(0.02, Math.min(0.3, (now - this.lastResultAt) / 1000))
      : 1 / 15;
    this.lastResultAt = now;

    const list = data.landmarks || [];
    this.handCount = list.length;

    if (list.length === 0) {
      this.frame.hasHand = false;
      this.frame.tension = this.smoother.value;
      this.frame.landmarks = null;
      this.frame.landmarksList = null;
      this.frame.fingers = null;
      this.frame.gesture = 'none';
      this.frame.gestureRaw = 'None';
      this.frame.gestureScore = 0;
      this.frame.point = null;
      this.frame.palm = null;
      this.frame.quality = 0;
      return;
    }

    // 选主手：质量分 75% + 靠近画面中心 25%（边缘/太小的手即使居中也不可靠）
    let bestIndex = 0;
    let bestScore = -Infinity;
    for (let i = 0; i < list.length; i += 1) {
      const lm = list[i];
      const q = HandTracker.quality(lm);
      const c = palmCenter(lm);
      const centerBonus = 1 - clamp01(Math.hypot(c.x - 0.5, c.y - 0.5) / 0.7);
      const score = q * 0.75 + centerBonus * 0.25;
      if (score > bestScore) {
        bestScore = score;
        bestIndex = i;
      }
    }

    const landmarks = list[bestIndex];
    const analysis = analyzeHand(landmarks);
    const smooth = this.smoother.push(analysis.raw, dt);
    const point = interactionPoint(landmarks, smooth, analysis);

    const gestureCategory = data.gestures?.[bestIndex]?.[0];
    const gestureRaw = gestureCategory?.categoryName || 'None';
    const gesture = GESTURE_NAMES[gestureRaw] || 'neutral';

    this.frame.hasHand = true;
    this.frame.raw = analysis.raw;
    this.frame.tension = smooth;
    this.frame.stability = this.smoother.stability;
    this.frame.gesture = gesture;
    this.frame.gestureRaw = gestureRaw;
    this.frame.gestureScore = gestureCategory?.score ?? 0;
    this.frame.landmarks = landmarks;
    this.frame.landmarksList = list;
    this.frame.fingers = analysis.fingers;
    this.frame.extendedCount = analysis.extendedCount;
    this.frame.palmScale = analysis.scale;
    this.frame.span = handSpan(landmarks);
    this.frame.pinch = pinchStrength(landmarks);
    this.frame.point = point;
    this.frame.palm = palmCenter(landmarks);
    this.frame.handedness = data.handedness?.[bestIndex]?.[0]?.categoryName || null;
    this.frame.quality = HandTracker.quality(landmarks);
  }

  /* ----------------------------- 控制 ----------------------------- */

  pause() {
    this.running = false;
  }

  resume() {
    if (this.workerReady && this.stream) this.running = true;
  }

  stopCamera() {
    this.running = false;
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    if (this.video) this.video.srcObject = null;
    this.frame.hasHand = false;
    this.frame.gesture = 'none';
    this.handCount = 0;
    this.inflight = false;
    this.smoother.reset();
  }

  /** 完全销毁（关闭 Worker 与摄像头） */
  dispose() {
    this.stopCamera();
    if (this.worker) {
      try {
        this.worker.postMessage({ type: 'CLOSE' });
        this.worker.terminate();
      } catch {
        /* 忽略关闭异常 */
      }
      this.worker = null;
      this.workerReady = false;
      this.initPromise = null;
    }
  }
}

/** 给错误对象打上可识别的 code */
function withCode(err, code) {
  const e = err instanceof Error ? err : new Error(String(err));
  e.code = code;
  return e;
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** 把 DOMException 翻译成可理解的分类 */
export function classifyMediaError(err) {
  const name = err?.name || '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return TRACK_ERROR.PERMISSION;
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return TRACK_ERROR.NO_DEVICE;
  if (name === 'NotReadableError' || name === 'AbortError') return TRACK_ERROR.BUSY;
  if (name === 'NotSupportedError') return TRACK_ERROR.UNSUPPORTED;
  return TRACK_ERROR.UNKNOWN;
}

/** 错误码 -> 用户可读的中文提示 */
export const TRACK_ERROR_TEXT = {
  [TRACK_ERROR.UNSUPPORTED]:
    '这个浏览器不支持摄像头 API（getUserMedia），请升级到最新版 Chrome / Edge / Firefox。',
  [TRACK_ERROR.PERMISSION]:
    '摄像头权限被拒绝。请在地址栏的权限图标里重新允许摄像头，或改用鼠标 / 触屏 / 自动演示模式。注意页面必须通过 https 或 localhost 打开。',
  [TRACK_ERROR.NO_DEVICE]: '没有找到可用的摄像头设备，请检查设备连接后重试。',
  [TRACK_ERROR.BUSY]: '摄像头被其他应用占用（例如相机、会议软件），请关闭它们后重试。',
  [TRACK_ERROR.MODEL]:
    '手势模型加载失败。请确认 public/models/gesture_recognizer.task 与 public/wasm/ 存在（运行 pnpm run setup 可自动准备），或改用鼠标 / 触屏 / 自动演示模式。',
  [TRACK_ERROR.UNKNOWN]: '摄像头识别出现未知错误，可改用鼠标 / 触屏 / 自动演示模式。',
};
