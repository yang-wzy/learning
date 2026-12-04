/**
 * 准备手部识别所需的静态资源（MediaPipe Tasks for Web）
 *
 * 做两件事：
 *   1) 把 @mediapipe/tasks-vision 的 **module 版 wasm** 复制到 public/wasm/
 *      —— Worker 是 `type: 'module'`，必须用 vision_wasm_module_internal.*
 *   2) 若 public/models/gesture_recognizer.task 不存在，则从 Google 官方地址下载（约 8MB）
 *
 * 用法：node scripts/setup-vision.mjs
 * 由 postinstall 自动调用；断网时只警告、不阻断安装（页面会提示模型加载失败）。
 */
import { copyFileSync, existsSync, mkdirSync, statSync, createWriteStream } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');
const pkgWasmDir = join(root, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm');
const wasmDest = join(root, 'public', 'wasm');
const modelsDest = join(root, 'public', 'models');

const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task';
const MODEL_FILE = 'gesture_recognizer.task';

const WASM_FILES = ['vision_wasm_module_internal.js', 'vision_wasm_module_internal.wasm'];

const kb = (bytes) => `${(bytes / 1024).toFixed(0)} KB`;
const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(2)} MB`;

function copyWasm() {
  if (!existsSync(pkgWasmDir)) {
    console.warn('[setup:vision] 找不到 @mediapipe/tasks-vision/wasm，请先安装依赖。');
    return false;
  }
  mkdirSync(wasmDest, { recursive: true });
  for (const file of WASM_FILES) {
    const from = join(pkgWasmDir, file);
    const to = join(wasmDest, file);
    if (!existsSync(from)) {
      console.warn(`[setup:vision] 缺少 wasm 文件：${file}`);
      continue;
    }
    copyFileSync(from, to);
    console.log(`[setup:vision] ${file} -> public/wasm/${file} (${mb(statSync(to).size)})`);
  }
  return true;
}

async function downloadModel() {
  const dest = join(modelsDest, MODEL_FILE);
  mkdirSync(modelsDest, { recursive: true });

  if (existsSync(dest) && statSync(dest).size > 1_000_000) {
    console.log(`[setup:vision] 模型已存在：public/models/${MODEL_FILE} (${mb(statSync(dest).size)})`);
    return true;
  }

  console.log('[setup:vision] 正在下载手势模型（约 8MB，只需一次）…');
  try {
    const response = await fetch(MODEL_URL);
    if (!response.ok || !response.body) {
      throw new Error(`HTTP ${response.status}`);
    }
    await new Promise((resolveWrite, rejectWrite) => {
      const out = createWriteStream(dest);
      Readable.fromWeb(response.body).pipe(out);
      out.on('finish', resolveWrite);
      out.on('error', rejectWrite);
    });
    console.log(`[setup:vision] 模型下载完成：public/models/${MODEL_FILE} (${mb(statSync(dest).size)})`);
    return true;
  } catch (err) {
    console.warn(`[setup:vision] 模型下载失败（${err.message}）。`);
    console.warn('[setup:vision] 可稍后重跑 `pnpm run setup`，或手动把模型放到 public/models/。');
    return false;
  }
}

copyWasm();
const ok = await downloadModel();

if (!ok) {
  process.exitCode = 0; // 不阻断安装；页面会给出「模型加载失败」的提示
} else {
  console.log('[setup:vision] 完成：Worker 将使用 public/wasm + public/models/gesture_recognizer.task');
}
