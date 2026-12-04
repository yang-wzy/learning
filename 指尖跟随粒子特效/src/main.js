/**
 * 入口文件
 *
 * 顺序很重要：
 *   1) 先做最基础的环境检查（WebGL / 摄像头 API / 安全上下文），
 *      不通过就直接给用户看得懂的提示，而不是抛一堆异常；
 *   2) 再动态 import 主程序（这样 Three.js / MediaPipe 只在需要时才加载，
 *      首屏更快，也避免在老旧设备上直接崩在解析阶段）；
 *   3) 最后启动渲染循环，并挂上全局错误兜底。
 */
import { HUD } from './ui/hud.js';

const hud = new HUD();
const splash = document.getElementById('splash');

/* ------------------------------ 环境检查 ------------------------------ */

function detectEnvironment() {
  const report = {
    webgl: false,
    webgl2: false,
    renderer: '-',
    cameraApi: !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia),
    secure: window.isSecureContext,
    dpr: window.devicePixelRatio || 1,
    cores: navigator.hardwareConcurrency || 0,
    memory: navigator.deviceMemory || 0,
    mobile: /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || ''),
    problems: [],
  };

  // WebGL 可用性：先试 WebGL2，再退回 WebGL1
  try {
    const canvas = document.createElement('canvas');
    const gl2 = canvas.getContext('webgl2');
    if (gl2) {
      report.webgl = true;
      report.webgl2 = true;
      const dbg = gl2.getExtension('WEBGL_debug_renderer_info');
      report.renderer = dbg ? gl2.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl2.getParameter(gl2.VERSION);
      gl2.getExtension('WEBGL_lose_context')?.loseContext();
    } else {
      const gl1 = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
      if (gl1) {
        report.webgl = true;
        report.renderer = gl1.getParameter(gl1.VERSION);
        gl1.getExtension('WEBGL_lose_context')?.loseContext();
      }
    }
  } catch {
    report.webgl = false;
  }

  if (!report.webgl) {
    report.problems.push(
      '当前浏览器/设备无法创建 WebGL 上下文。请更新显卡驱动、在 Chrome 中开启硬件加速，或换用最新版 Chrome / Edge / Safari。'
    );
  }
  if (!report.cameraApi) {
    report.problems.push('浏览器不支持摄像头 API（getUserMedia），手势模式不可用，可用鼠标 / 触屏或自动演示。');
  }
  if (report.cameraApi && !report.secure) {
    report.problems.push(
      '当前不是安全上下文（https 或 localhost），浏览器会拒绝摄像头权限；请改用 https 或 http://localhost 访问。'
    );
  }
  return report;
}

async function boot() {
  // 直接双击 index.html 打开时是 file:// 协议。
  // 浏览器会以 CORS 为由拒绝加载 ES 模块，页面会永远停在「正在检查运行环境…」，
  // 所以这里提前给出手把手的提示，而不是让用户干等。
  if (location.protocol === 'file:') {
    hud.setSplashText(
      [
        '当前是以「本地文件」方式打开的（地址栏是 file://），',
        '浏览器不允许加载模块脚本，所以这个项目无法这样运行。',
        '',
        '请任选一种方式：',
        '① 双击项目根目录里的「启动.bat」（最简单，会自动开服务器并打开浏览器）',
        '② 在项目目录执行  npm run dev  然后访问  http://localhost:5173/',
        '③ 或执行  node scripts/serve.mjs  访问  http://localhost:4173/',
      ].join('\n')
    );
    hud.setSplashStartEnabled(false);
    hud.showDiag(true);
    hud.setDiagError('file:// 协议无法运行本项目，请改用 启动.bat 或 npm run dev');
    hud.persistentError(
      '不能直接双击 index.html',
      '这个项目需要本地 HTTP 服务才能运行。请双击「启动.bat」，或在项目目录执行 npm run dev 后访问 http://localhost:5173/。'
    );
    return;
  }

  const env = detectEnvironment();
  window.__ENV__ = env;

  const lines = [];
  lines.push(
    env.webgl
      ? `WebGL ✓ ${env.webgl2 ? 'WebGL2' : 'WebGL1'} · ${String(env.renderer).slice(0, 46)}`
      : 'WebGL ✗ 不可用'
  );
  lines.push(
    env.cameraApi
      ? env.secure
        ? '摄像头 API ✓ 安全上下文正常'
        : '摄像头 API ✓ 但当前不是安全上下文（需要 https 或 localhost）'
      : '摄像头 API ✗ 不可用'
  );
  lines.push(
    `设备：${env.mobile ? '移动端' : '桌面端'} · ${env.cores || '?'} 核 · 像素比 ${env.dpr}`
  );
  hud.setSplashText(lines.join('\n'));

  if (!env.webgl) {
    hud.persistentError(
      'WebGL 不可用',
      '无法初始化 3D 渲染，请更新浏览器或开启硬件加速后刷新页面。'
    );
    hud.setSplashStartEnabled(false);
    return;
  }

  hud.setSplashStartEnabled(true);

  if (!env.cameraApi || !env.secure) {
    hud.toast({
      type: 'warn',
      title: '摄像头手势不可用',
      message: env.cameraApi
        ? '当前页面不是 https / localhost，浏览器会拒绝摄像头。可先用鼠标 / 触屏或自动演示体验。'
        : '浏览器没有摄像头 API，可先用鼠标 / 触屏或自动演示体验。',
      duration: 9000,
    });
  }

  try {
    const { App } = await import('./app/App.js');
    const app = new App({
      hud,
      stageCanvas: document.getElementById('stage'),
      overlayCanvas: document.getElementById('overlay'),
      video: document.getElementById('cam-video'),
    });
    window.__APP__ = app;
    app.start();

    // 默认先进自动演示，用户点击「开始互动 / 开启摄像头手势」再切换
    app.switchMode('auto');
    hud.setSplashText(
      [
        ...lines,
        '',
        '准备就绪：点击「开始互动」开启摄像头手势（推荐），',
        '或点击「先用鼠标 / 触屏」直接体验。',
      ].join('\n')
    );

    // 自检模式：?selftest=1，手动推进固定帧数并输出诊断（用于无头浏览器 / 性能排查）
    const params = new URLSearchParams(location.search);
    if (params.has('vision')) {
      // ?vision=1：无需摄像头，验证 wasm + 手势模型能否加载成功
      hud.hideSplash();
      hud.showDiag(true);
      app.switchMode('auto');
      app.testVision();
    } else if (params.has('selftest')) {
      app.runSelfTest({
        frames: Number(params.get('frames')) || 90,
        burstAt: Number(params.get('burst')) || 30,
      });
      hud.hideSplash();
      hud.showDiag(true);
    } else if (params.has('nospash') || params.has('auto')) {
      // ?auto=1：跳过启动卡片，直接进入自动演示（便于截图 / 展示）
      hud.hideSplash();
      app.startInteraction({ camera: false });
    }
  } catch (err) {
    console.error('[魔法烟花] 启动失败', err);
    const detail = buildErrorDetail(err);
    hud.persistentError(
      '启动失败',
      `渲染程序加载失败：${detail.message}。请刷新页面重试；若反复失败，请检查浏览器是否支持 WebGL2。`
    );
    // 把错误摘要直接写在启动卡片上，便于用户截图反馈
    hud.setSplashText(`启动失败：${detail.message}\n${detail.stackFirst || ''}`);
    if (splash) hud.showSplash();
  }
}

/** 把异常整理成可读的摘要（含首个堆栈帧，便于排查） */
function buildErrorDetail(err) {
  const message = err?.message || String(err);
  let stackFirst = '';
  if (err?.stack) {
    const lines = String(err.stack)
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('Error') && !l.includes(message.slice(0, 12)));
    stackFirst = lines.find((l) => l.startsWith('at ')) || '';
  }
  return { message, stackFirst };
}

/* ------------------------------ 全局兜底 ------------------------------ */

window.addEventListener('error', (e) => {
  const detail = buildErrorDetail(e.error || e.message);
  console.error('[魔法烟花] 未捕获错误', e.error || e.message);
  hud.setDiagError(`未捕获错误：${detail.message}${detail.stackFirst ? ` @ ${detail.stackFirst}` : ''}`);
  hud.setSplashText(`运行时错误：${detail.message}`);
  hud.persistentError('运行时错误', `${detail.message}${detail.stackFirst ? `\n${detail.stackFirst}` : ''}`);
});

window.addEventListener('unhandledrejection', (e) => {
  console.error('[魔法烟花] 未处理的 Promise 拒绝', e.reason);
  const detail = buildErrorDetail(e.reason);
  hud.toast({
    type: 'warn',
    title: '异步任务出错',
    message: `${detail.message}（可能是摄像头或模型加载失败，可改用鼠标 / 触屏）`,
    duration: 8000,
  });
});

window.addEventListener('beforeunload', () => {
  try {
    window.__APP__?.gesture?.tracker?.stopCamera();
  } catch {
    /* 忽略卸载异常 */
  }
});

boot();
