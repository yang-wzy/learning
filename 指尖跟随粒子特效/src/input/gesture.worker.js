/**
 * 手部识别 Worker（MediaPipe Tasks for Web）
 *
 * 参考实现：google-ai-edge/mediapipe-samples-web（Apache-2.0）里的
 * `src/workers/hand-landmarker.worker.ts` 与 `src/workers/base-worker.ts`。
 * 这里只保留本项目需要的部分：加载 GestureRecognizer、逐帧识别、GPU 失败回退 CPU。
 *
 * 为什么用 GestureRecognizer 而不是 HandLandmarker：
 *   它一次性返回 **21 点关键点 + 手势分类**（Closed_Fist / Open_Palm / ...），
 *   正好对上「握拳蓄能、张手绽放」，比只拿关键点自己猜要稳。
 *
 * 为什么放 Worker：
 *   单帧推理 10~30ms，放主线程会卡渲染；Worker 里只做推理，主线程只负责抽帧和画烟花。
 */

import { FilesetResolver, GestureRecognizer } from '@mediapipe/tasks-vision';

/** 推理实例 */
let recognizer = null;
/** 当前是否有一帧正在推理（背压：忙时丢帧而不是排队，避免延迟累积） */
let busy = false;
/** 当前使用的 delegate，GPU 初始化失败会退到 CPU */
let delegate = 'GPU';
/** 初始化是否进行中（避免重复 INIT 并发） */
let initializing = null;

const post = (type, extra = {}) => self.postMessage({ type, ...extra });

/**
 * 创建识别实例。
 * @param {object} cfg
 *   wasmPath / modelUrl：都从主线程传入（主线程才知道 BASE_URL）
 */
async function createRecognizer(cfg) {
  // 第二个参数 useModule=true：因为我们在 module worker 里，
  // 必须使用 vision_wasm_module_internal.js/.wasm 这一套（否则 importScripts 会在 module worker 里失败）
  const fileset = await FilesetResolver.forVisionTasks(cfg.wasmPath, true);

  const response = await fetch(cfg.modelUrl);
  if (!response.ok) {
    throw new Error(`手势模型下载失败：HTTP ${response.status}（${cfg.modelUrl}）`);
  }
  const buffer = await response.arrayBuffer();

  return GestureRecognizer.createFromOptions(fileset, {
    baseOptions: {
      modelAssetBuffer: new Uint8Array(buffer),
      delegate, // 'GPU' | 'CPU'
    },
    runningMode: 'VIDEO',
    numHands: cfg.numHands ?? 2,
    minHandDetectionConfidence: cfg.minHandDetectionConfidence ?? 0.5,
    minHandPresenceConfidence: cfg.minHandPresenceConfidence ?? 0.5,
    minTrackingConfidence: cfg.minTrackingConfidence ?? 0.5,
  });
}

/** 初始化（含 GPU→CPU 自动回退） */
async function initialize(cfg) {
  if (initializing) return initializing;

  initializing = (async () => {
    const started = performance.now();
    try {
      recognizer = await createRecognizer(cfg);
    } catch (err) {
      if (delegate === 'GPU') {
        // 常见于 Firefox、关闭硬件加速的 Chrome、或被软件渲染兜底的设备
        post('DELEGATE_FALLBACK', {
          reason: String(err?.message || err),
        });
        delegate = 'CPU';
        recognizer = await createRecognizer(cfg);
      } else {
        throw err;
      }
    }

    post('INIT_DONE', {
      delegate,
      initMs: Math.round(performance.now() - started),
    });
  })();

  try {
    await initializing;
  } finally {
    initializing = null;
  }
}

/** 单帧识别 */
async function detect({ bitmap, timestampMs }) {
  if (!recognizer) {
    bitmap.close?.();
    post('SKIP', { reason: 'not-ready' });
    return;
  }
  if (busy) {
    // 上一帧还没算完：直接丢弃这一帧，保证延迟不累积
    bitmap.close?.();
    post('SKIP', { reason: 'busy' });
    return;
  }

  busy = true;
  const started = performance.now();
  try {
    const result = recognizer.recognizeForVideo(bitmap, timestampMs);
    post('RESULT', {
      landmarks: result.landmarks || [],
      worldLandmarks: result.worldLandmarks || [],
      handedness: result.handedness || [],
      gestures: result.gestures || [],
      inferenceMs: Math.round(performance.now() - started),
      delegate,
    });
  } catch (err) {
    post('DETECT_ERROR', { error: String(err?.message || err) });
  } finally {
    bitmap.close?.();
    busy = false;
  }
}

self.onmessage = async (event) => {
  const data = event.data || {};
  switch (data.type) {
    case 'INIT':
      try {
        await initialize(data);
      } catch (err) {
        post('INIT_ERROR', { error: String(err?.message || err) });
      }
      break;

    case 'DETECT':
      await detect(data);
      break;

    case 'CLOSE':
      try {
        recognizer?.close?.();
      } catch {
        /* 忽略关闭异常 */
      }
      recognizer = null;
      post('CLOSED');
      break;

    default:
      break;
  }
};
