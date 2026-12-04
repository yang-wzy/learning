/**
 * 极简静态服务器（零依赖）
 *
 * 用途：
 *  - 没有 Vite / 没装依赖时，直接 `node scripts/serve.mjs` 就能用本地 HTTP 服务预览
 *    （默认托管 dist/，加 --src 则托管项目根目录的源码版页面，依赖浏览器原生 ESM）
 *  - 方便在手机上通过局域网 IP 访问验证
 *
 * 用法：
 *   node scripts/serve.mjs                # 托管 dist/，端口 4173
 *   node scripts/serve.mjs --src          # 托管源码（需要浏览器支持原生 ESM + 裸模块解析不支持，不推荐）
 *   node scripts/serve.mjs --port 8080
 *
 * 注意：摄像头 API 需要 https 或 localhost，用局域网 IP + http 访问时浏览器会拒绝摄像头。
 */
import { createServer } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { networkInterfaces } from 'node:os';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');

const args = process.argv.slice(2);
const useSrc = args.includes('--src');
const portArg = args.indexOf('--port');
const port = portArg >= 0 ? Number(args[portArg + 1]) : useSrc ? 5173 : 4173;
const dir = resolve(root, useSrc ? '.' : 'dist');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.data': 'application/octet-stream',
  '.binarypb': 'application/octet-stream',
  '.tflite': 'application/octet-stream',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.map': 'application/json; charset=utf-8',
};

if (!existsSync(dir)) {
  console.error(`[serve] 目录不存在：${dir}`);
  console.error('[serve] 请先执行构建：pnpm build / npm run build');
  process.exit(1);
}

const server = createServer((req, res) => {
  const url = decodeURIComponent((req.url || '/').split('?')[0]);
  let filePath = join(dir, normalize(url).replace(/^([/\\])+/, ''));
  if (!filePath.startsWith(dir)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  if (existsSync(filePath) && statSync(filePath).isDirectory()) {
    filePath = join(filePath, 'index.html');
  }
  if (!existsSync(filePath)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('404 Not Found');
    return;
  }
  const type = MIME[extname(filePath).toLowerCase()] || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': type,
    // 开发/验证用：禁用强缓存，避免改完代码还看到旧文件
    'Cache-Control': 'no-store, must-revalidate',
    'Cross-Origin-Opener-Policy': 'same-origin',
  });
  createReadStream(filePath).pipe(res);
});

server.listen(port, '0.0.0.0', () => {
  const nets = networkInterfaces();
  const ips = [];
  for (const list of Object.values(nets)) {
    for (const net of list || []) {
      if (net.family === 'IPv4' && !net.internal) ips.push(net.address);
    }
  }
  console.log(`[serve] 本地访问：http://localhost:${port}/`);
  for (const ip of ips) console.log(`[serve] 局域网访问：http://${ip}:${port}/  （手机需同一 Wi-Fi）`);
  console.log(`[serve] 托管目录：${dir}`);
  console.log('[serve] 提示：摄像头只在 https 或 localhost 下可用。');
});
