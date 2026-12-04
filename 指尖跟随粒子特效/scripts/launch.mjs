/**
 * 一键启动器（配合根目录的「启动.bat」使用）
 *
 * 行为：
 *   1) 先探测本机是否已经有一个本项目的服务器在跑（5173~5177）
 *      → 有的话直接打开浏览器并退出，不再起第二个（避免「端口被占用」报错）
 *   2) 没有的话：检查依赖/模型 → 找一个真正空闲的端口 → 启动 Vite
 *   3) 从 Vite 的输出里解析它实际使用的地址，再打开浏览器
 *      （不硬编码 5173，所以端口被别的程序占用时也能正常工作）
 *
 * 环境变量：
 *   NO_OPEN=1  只启动服务器、不自动打开浏览器（自检 / 脚本里用）
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer, connect } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const NO_OPEN = process.env.NO_OPEN === '1';
const CANDIDATE_PORTS = [5173, 5174, 5175, 5176, 5177];
const HOST = 'localhost';

function fail(title, detail) {
  console.error(`\n[启动失败] ${title}\n${detail}\n`);
  process.exit(1);
}

/* ---------------- 打开浏览器 ---------------- */
let openedUrl = null;
function openBrowser(url) {
  if (NO_OPEN) return;
  openedUrl = url;
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
    console.log(`已在浏览器打开：${url}`);
  } catch {
    console.log(`请手动在浏览器打开：${url}`);
  }
}

/* ---------------- 是否已有本项目在运行 ---------------- */
async function probeExisting(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(800) });
    if (!res.ok) return false;
    const html = await res.text();
    // 用页面里稳定存在的标记判断「这是本项目的服务器」
    return html.includes('id="splash"');
  } catch {
    return false;
  }
}

/* ---------------- 端口是否真的可用 ---------------- */
async function isPortBusy(port) {
  // 1) 能建立 TCP 连接 → 一定有人监听
  const connected = await new Promise((done) => {
    const sock = connect({ port, host: '127.0.0.1' });
    const finish = (v) => {
      try {
        sock.destroy();
      } catch {
        /* ignore */
      }
      done(v);
    };
    sock.once('connect', () => finish(true));
    sock.once('error', () => finish(false));
    sock.setTimeout(400, () => finish(false));
  });
  if (connected) return true;

  // 2) 在 0.0.0.0 上试绑定（Vite 监听所有网卡，只测 127.0.0.1 会误判）
  return new Promise((done) => {
    const srv = createServer();
    srv.once('error', () => done(true));
    srv.once('listening', () => srv.close(() => done(false)));
    srv.listen(port);
  });
}

/* ---------------- 主流程 ---------------- */

// 1) 已经有本项目在跑？直接打开浏览器
for (const port of CANDIDATE_PORTS) {
  if (await probeExisting(port)) {
    const url = `http://${HOST}:${port}/`;
    console.log('==============================================');
    console.log(' 检测到服务器已经在运行，直接打开浏览器');
    console.log(` 访问地址：${url}`);
    console.log('==============================================\n');
    openBrowser(url);
    if (NO_OPEN) console.log('（NO_OPEN=1，未打开浏览器）');
    process.exit(0);
  }
}

// 2) 依赖检查
const viteBin = join(root, 'node_modules', 'vite', 'bin', 'vite.js');
if (!existsSync(viteBin)) {
  fail('依赖没有安装', '请在项目目录执行：npm install\n（安装完成后会顺带准备手势模型）');
}

const modelPath = join(root, 'public', 'models', 'gesture_recognizer.task');
const wasmPath = join(root, 'public', 'wasm', 'vision_wasm_module_internal.wasm');
if (!existsSync(modelPath) || !existsSync(wasmPath)) {
  console.warn('\n[提示] 手势模型或 wasm 尚未就绪，手势模式会不可用（鼠标 / 触屏 / 自动演示仍可玩）。');
  console.warn('       补齐方式：在项目目录执行  npm run setup\n');
}

// 3) 选一个真正空闲的端口
let port = CANDIDATE_PORTS[0];
for (const p of CANDIDATE_PORTS) {
  if (!(await isPortBusy(p))) {
    port = p;
    break;
  }
}

console.log('==============================================');
console.log(' 魔法手势烟花 · 本地服务器');
console.log(` 端口：${port}（浏览器会自动打开）`);
console.log(' 关闭本窗口或按 Ctrl+C 即可停止服务器');
console.log('==============================================\n');

// 4) 启动 Vite（管道输出：既转发日志，也用来解析真实地址）
const vite = spawn(process.execPath, [viteBin, '--port', String(port)], {
  cwd: root,
  stdio: ['ignore', 'pipe', 'pipe'],
});

let picked = false;
function handleOutput(chunk) {
  const text = chunk.toString();
  process.stdout.write(text);

  // Vite 会打印 "Local:   http://localhost:5173/"
  const match = /(http:\/\/localhost:\d+\/?)/.exec(text);
  if (match && !picked) {
    picked = true;
    openBrowser(match[1]);
  }
}
vite.stdout.on('data', handleOutput);
vite.stderr.on('data', handleOutput);

// 兜底：10 秒还没解析出地址，就按选定端口打开
setTimeout(() => {
  if (!picked) {
    picked = true;
    openBrowser(`http://${HOST}:${port}/`);
  }
}, 10000);

vite.on('error', (err) => fail('无法启动 Vite', String(err?.message || err)));
vite.on('exit', (code) => {
  console.log(`\n服务器已退出（code ${code}）。`);
  process.exit(code ?? 0);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    try {
      vite.kill();
    } catch {
      /* ignore */
    }
    process.exit(0);
  });
}
