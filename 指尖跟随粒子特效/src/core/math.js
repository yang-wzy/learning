/** 通用数学与帧率工具 */

export const clamp = (v, min = 0, max = 1) => (v < min ? min : v > max ? max : v);

export const lerp = (a, b, t) => a + (b - a) * t;

/**
 * 帧率无关的指数缓动：
 * 等价于每帧 `current += (target - current) * k`（60FPS 下的 k），
 * 但把 k 换算成与 dt 相关的形式，避免高刷屏和低帧率下速度不一致。
 */
export const damp = (current, target, k, dt) =>
  current + (target - current) * (1 - Math.pow(1 - k, dt * 60));

export const rand = (min, max) => min + Math.random() * (max - min);

export const randInt = (min, max) => Math.floor(rand(min, max + 1));

export const pick = (arr) => arr[(Math.random() * arr.length) | 0];

/** 近似高斯分布（-1 ~ 1 之间，中心更密），比均匀分布更适合做爆炸扰动 */
export function gaussian() {
  let u = 0;
  let v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v) * 0.4;
}

/** 黄金角，用于球面均匀分布 */
export const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

/** 生成 N 个近似均匀分布的球面单位向量（斐波那契球） */
export function fibonacciSphere(i, n, out = { x: 0, y: 0, z: 0 }) {
  const y = 1 - (i / Math.max(1, n - 1)) * 2;
  const r = Math.sqrt(Math.max(0, 1 - y * y));
  const theta = GOLDEN_ANGLE * i;
  out.x = Math.cos(theta) * r;
  out.y = y;
  out.z = Math.sin(theta) * r;
  return out;
}

/** 由 {R,G,B} 线性插值出 THREE.Color 需要的 [r,g,b] */
export function mixColor(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** 简易 FPS/性能统计：滑动平均 + 低帧率持续计时 */
export class FpsMeter {
  constructor(window = 60) {
    this.window = window;
    this.samples = [];
    this.fps = 60;
    this.lowFor = 0;
    this.highFor = 0;
  }

  push(dt) {
    const fps = dt > 0 ? 1 / dt : 60;
    this.samples.push(fps);
    if (this.samples.length > this.window) this.samples.shift();
    const sum = this.samples.reduce((a, b) => a + b, 0);
    this.fps = sum / this.samples.length;

    // 低帧率/高帧率持续时长（秒）
    if (this.fps < 26) this.lowFor += dt;
    else this.lowFor = 0;

    if (this.fps > 52) this.highFor += dt;
    else this.highFor = 0;

    return this.fps;
  }
}
