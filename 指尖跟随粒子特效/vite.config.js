import { defineConfig } from 'vite';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * 开发服务器配置
 *
 * - host: true   => 监听 0.0.0.0，安卓手机可用 http://<电脑局域网IP>:5173 访问
 * - https        => 若存在 certs/key.pem + certs/cert.pem 则自动启用 HTTPS（手机调用摄像头需要安全上下文）
 *
 * 生成自签名证书（任选其一）：
 *   1) mkcert localhost 192.168.1.x
 *   2) openssl req -x509 -newkey rsa:2048 -nodes -keyout certs/key.pem -out certs/cert.pem -days 365 -subj "/CN=localhost"
 */
const keyPath = resolve(process.cwd(), 'certs/key.pem');
const certPath = resolve(process.cwd(), 'certs/cert.pem');
const hasCert = existsSync(keyPath) && existsSync(certPath);
const forceHttps = process.env.DSH_DEV_HTTPS === '1';

const https = hasCert
  ? { key: readFileSync(keyPath), cert: readFileSync(certPath) }
  : forceHttps
    ? true // 交给 Vite 生成临时证书（仅用于调试，手机端会提示证书不受信任）
    : false;

export default defineConfig({
  base: './',
  server: {
    host: true,
    port: 5173,
    strictPort: false,
    https,
    watch: {
      // 避免监听构建产物 / 截图 / 验证用的临时目录，减少无谓的文件句柄占用
      ignored: ['**/dist/**', '**/screenshots/**', '**/.tmp-*/**', '**/.pnpm-store/**'],
    },
  },
  preview: {
    host: true,
    port: 4173,
    https,
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 4096,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('@mediapipe')) return 'mediapipe';
          if (id.includes('three')) return 'three';
          return undefined;
        },
      },
    },
  },
  // tasks-vision 是 ESM + 内含 wasm 加载器，交给 Vite 依赖预构建处理
  optimizeDeps: {
    include: ['@mediapipe/tasks-vision'],
  },
  // 识别 Worker 必须是 ES module 格式：
  // tasks-vision 的 wasm 加载器在 module worker 里用动态 import()，classic worker 里会失败
  worker: {
    format: 'es',
  },
});
