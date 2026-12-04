import * as THREE from 'three';
import { clamp, rand, pick, fibonacciSphere } from '../core/math.js';
import { SPARK_PROFILES, BURST_FLASH_PROFILE } from './profiles.js';

/** 可复现的伪随机数（用于按相同种子重放同一朵烟花） */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function rng() {
    a += 0x6d2b79f5;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const _tmpSphere = { x: 0, y: 0, z: 0 };

/**
 * 单朵魔法烟花
 *
 * 生命周期：绽放（burst）→ 减速 → 受重力下落 → 淡出。
 * 粒子槽位从 SparkPool 环形复用，粒子死亡即刻归还 freeList，不会无限增长。
 */
export class Firework {
  constructor({ pool, budget, density = 1, spawnScale = 1 }) {
    this.pool = pool;
    this.budget = budget;
    this.density = density;
    this.spawnScale = spawnScale;

    this.origin = new THREE.Vector3();
    this.active = false;
    this.particleCount = 0;
    this.slots = null; // Int32Array：每个粒子在池中的槽位（-1 表示已回收）
    this.ages = null; // Float32Array
    this.lives = null;
    // 注意：这里不能再声明 this.dash / this.burst 字段，
    // 否则会覆盖同名原型方法（burst() / 无 dash 方法），导致 this.burst(...) 报「不是函数」
    this.alpha0 = null; // 初始透明度（用于淡出曲线）
    this.rng = Math.random;
    this.crackled = null;
    this.profile = SPARK_PROFILES[0];
    this.intensity = 1;
  }

  /** 依据当前画质预算更新可用粒子数 */
  configure({ budget, density }) {
    if (typeof budget === 'number') this.budget = budget;
    if (typeof density === 'number') this.density = density;
  }

  /** 生成正交基（环/心形/螺旋等平面分布用） */
  makeBasis(rng) {
    // 随机单位法向
    const z = rand(-1, 1);
    const t = rng() * Math.PI * 2;
    const r = Math.sqrt(Math.max(0, 1 - z * z));
    const normal = new THREE.Vector3(r * Math.cos(t), r * Math.sin(t), z).normalize();
    const up = Math.abs(normal.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
    const axisA = new THREE.Vector3().crossVectors(normal, up).normalize();
    const axisB = new THREE.Vector3().crossVectors(normal, axisA).normalize();
    return { normal, axisA, axisB };
  }

  /**
   * 在指尖位置引爆。
   * @param {THREE.Vector3} origin 世界坐标（指尖/鼠标指向的位置）
   * @param {object} opts { intensity: 0.6~1.4, seed }
   */
  burst(origin, { intensity = 1, seed = (Math.random() * 1e9) | 0 } = {}) {
    const rng = mulberry32(seed);
    this.rng = rng;
    this.origin.copy(origin);
    this.intensity = intensity;

    const profile = pick(SPARK_PROFILES);
    this.profile = profile;

    // 单次爆炸粒子数：受画质预算、随机强度、蓄能强度共同影响；
    // 上限 4000 保证烟花主体清晰且不会一次吃满整个池子。
    const wanted = this.budget * this.density * rand(0.6, 1.0) * clamp(intensity, 0.6, 1.4);
    const count = Math.max(420, Math.min(4000, Math.floor(wanted)));

    const basis = this.makeBasis(rng);

    if (!this.slots || this.slots.length < count) {
      this.slots = new Int32Array(count);
      this.ages = new Float32Array(count);
      this.lives = new Float32Array(count);
      this.alpha0 = new Float32Array(count);
      this.crackled = new Uint8Array(count);
    } else {
      this.crackled.fill(0, 0, count);
    }

    const layers = profile.layers || 1;
    const sizeBoost = 1 + (this.spawnScale - 1) * 0.5;

    for (let i = 0; i < count; i += 1) {
      const layer = layers > 1 ? i % layers : 0;
      const layerScale = layers > 1 ? 0.62 + layer * 0.42 : 1;

      // ---- 方向分布：先取球面均匀方向，再投影到同一个随机平面 → 平面圆环 ----
      fibonacciSphere(i + rng() * 0.6, count, _tmpSphere);
      let dx = _tmpSphere.x;
      let dy = _tmpSphere.y;
      let dz = _tmpSphere.z;
      if (profile.ring) {
        // 去掉法向分量 => 所有方向落在过爆心、法向为 basis.normal 的平面上
        const dot = dx * basis.normal.x + dy * basis.normal.y + dz * basis.normal.z;
        dx -= basis.normal.x * dot;
        dy -= basis.normal.y * dot;
        dz -= basis.normal.z * dot;
        const len = Math.hypot(dx, dy, dz) || 1;
        dx /= len;
        dy /= len;
        dz /= len;
        // ring 越大环带越厚（在平面内外做少量缩放）
        const jitter = 1 - profile.ring + profile.ring * rng();
        dx *= jitter;
        dy *= jitter;
        dz *= jitter;
      }

      // ---- 速度 ----
      const speed = rand(profile.speed[0], profile.speed[1]) * layerScale * this.spawnScale;
      let vx = dx * speed;
      let vy = dy * speed + profile.biasY * rand(0.3, 1.2);
      let vz = dz * speed;
      if (profile.tangential) {
        const tx = dy * basis.normal.z - dz * basis.normal.y;
        const ty = dz * basis.normal.x - dx * basis.normal.z;
        const tz = dx * basis.normal.y - dy * basis.normal.x;
        vx += tx * speed * profile.tangential;
        vy += ty * speed * profile.tangential;
        vz += tz * speed * profile.tangential;
      }
      // 随机扰动，让爆炸不至于机械
      vx += rand(-0.5, 0.5);
      vy += rand(-0.4, 0.6);
      vz += rand(-0.5, 0.5);

      // ---- 颜色（由内向外做渐变，中心更亮） ----
      const palette = profile.colors;
      const base = palette[(rng() * palette.length) | 0];
      const white = clamp(1 - Math.hypot(dx, dy, dz) * 0.25, 0, 1);
      const r = clamp(base[0] * (0.75 + 0.45 * white));
      const g = clamp(base[1] * (0.72 + 0.5 * white));
      const b = clamp(base[2] * (0.7 + 0.55 * white));

      // ---- 寿命 / 尺寸 ----
      const life = rand(profile.life[0], profile.life[1]) * rand(0.9, 1.1);
      const size =
        rand(profile.size[0], profile.size[1]) * sizeBoost * (0.9 + 0.25 * this.intensity);

      const slot = this.pool.spawnDynamic({
        x: this.origin.x + dx * 0.35,
        y: this.origin.y + dy * 0.35,
        z: this.origin.z + dz * 0.35,
        vx,
        vy,
        vz,
        r,
        g,
        b,
        size,
        alpha: 1,
        seed: rng(),
        dash: profile.dash,
        burst: profile.burst,
      });

      this.slots[i] = slot;
      this.ages[i] = 0;
      this.lives[i] = life;
      this.alpha0[i] = rand(0.7, 1.0);
    }

    this.particleCount = count;
    this.active = true;

    // 爆闪：几颗大而短命的粒子，制造绽放瞬间的过曝感
    this.spawnFlash(rng, intensity);
    return this;
  }

  spawnFlash(rng, intensity) {
    const n = 6;
    for (let i = 0; i < n; i += 1) {
      const tint = BURST_FLASH_PROFILE.colors[i % BURST_FLASH_PROFILE.colors.length];
      const dir = fibonacciSphere(i, n, _tmpSphere);
      const slot = this.pool.spawnDynamic({
        x: this.origin.x,
        y: this.origin.y,
        z: this.origin.z,
        vx: dir.x * 1.6,
        vy: dir.y * 1.6 + 0.4,
        vz: dir.z * 1.6,
        r: tint[0],
        g: tint[1],
        b: tint[2],
        size: BURST_FLASH_PROFILE.size * (1.2 + rng()) * intensity,
        alpha: 0.62,
        seed: rng(),
        dash: 0,
        burst: 1,
      });
      // 复用主数组尾部之外的小缓存（不参与 crackle 判定）
      if (!this.flashSlots) {
        this.flashSlots = new Int32Array(n);
        this.flashAges = new Float32Array(n);
        this.flashLives = new Float32Array(n);
      }
      this.flashSlots[i] = slot;
      this.flashAges[i] = 0;
      this.flashLives[i] = 0.12 + rng() * 0.12;
    }
  }

  /** 从池子里回收一个粒子 */
  releaseIndex(i) {
    const slot = this.slots[i];
    if (slot < 0) return;
    this.pool.release(slot);
    this.slots[i] = -1;
  }

  update(dt, time) {
    if (!this.active) return;
    const pool = this.pool;
    const p = pool.position;
    const v = pool.velocity;
    const alpha = pool.alpha;
    const burstArr = pool.burst;
    const profile = this.profile;
    const gravity = profile.gravity;
    const dragFactor = Math.exp(-profile.drag * dt);
    let alive = 0;

    for (let i = 0; i < this.particleCount; i += 1) {
      const slot = this.slots[i];
      if (slot < 0) continue;

      const age = this.ages[i] + dt;
      this.ages[i] = age;
      const life = this.lives[i];
      if (age >= life) {
        this.releaseIndex(i);
        continue;
      }

      const i3 = slot * 3;
      // 物理积分：速度 -> 重力 -> 阻尼 -> 位置
      let vx = v[i3];
      let vy = v[i3 + 1] + gravity * dt;
      let vz = v[i3 + 2];
      vx *= dragFactor;
      vy *= dragFactor;
      vz *= dragFactor;

      v[i3] = vx;
      v[i3 + 1] = vy;
      v[i3 + 2] = vz;

      p[i3] += vx * dt;
      p[i3 + 1] += vy * dt;
      p[i3 + 2] += vz * dt;

      // 寿命曲线：前 15% 保持全亮（爆闪），之后平滑淡出
      const t = age / life;
      let a = this.alpha0[i];
      if (t > 0.15) {
        const k = (t - 0.15) / 0.85;
        a *= (1 - k) * (1 - k * 0.35);
      }
      alpha[slot] = a;

      // 爆闪在 0.1 秒内衰减掉
      if (burstArr[slot] > 0) {
        burstArr[slot] = Math.max(0, burstArr[slot] - dt * 7);
      }

      // 二次炸裂：少部分粒子在中途再次绽放
      if (
        profile.crackle > 0 &&
        this.crackled[i] === 0 &&
        t > 0.28 &&
        t < 0.36 &&
        this.rng() < profile.crackle
      ) {
        this.crackled[i] = 1;
        this.applyCrackle(slot, i);
      }

      alive += 1;
    }

    // 爆闪粒子
    if (this.flashSlots) {
      for (let i = 0; i < this.flashSlots.length; i += 1) {
        const slot = this.flashSlots[i];
        if (slot < 0) continue;
        this.flashAges[i] += dt;
        const t = this.flashAges[i] / this.flashLives[i];
        if (t >= 1) {
          pool.release(slot);
          this.flashSlots[i] = -1;
          continue;
        }
        const i3 = slot * 3;
        p[i3] += v[i3] * dt;
        p[i3 + 1] += v[i3 + 1] * dt;
        p[i3 + 2] += v[i3 + 2] * dt;
        alpha[slot] = 0.62 * (1 - t) * (1 - t);
        burstArr[slot] = Math.max(0, burstArr[slot] - dt * 6);
      }
    }

    this.aliveCount = alive;
    if (alive === 0) this.active = false;
    pool.flushDynamic();
  }

  /** 二次炸裂：把当前粒子改造成一小簇飞散火花 */
  applyCrackle(slot, i) {
    const pool = this.pool;
    const v = pool.velocity;
    const i3 = slot * 3;
    const palette = this.profile.colors;
    const tint = palette[(this.rng() * palette.length) | 0];

    const speed = rand(2.5, 5.5);
    const dir = fibonacciSphere((i * 7) % 32, 32, _tmpSphere);
    v[i3] = dir.x * speed;
    v[i3 + 1] = dir.y * speed + 1.2;
    v[i3 + 2] = dir.z * speed;

    const c3 = slot * 3;
    pool.color[c3] = tint[0];
    pool.color[c3 + 1] = tint[1];
    pool.color[c3 + 2] = tint[2];
    pool.geometry.attributes.aColor.needsUpdate = true;

    // 重置寿命，让粒子重新亮起（短促的二次火花）
    this.ages[i] = 0;
    this.lives[i] = rand(0.25, 0.55);
    this.alpha0[i] = 1;
    pool.burst[slot] = 1;
    pool.size[slot] = rand(0.09, 0.18);
    pool.geometry.attributes.aSize.needsUpdate = true;
  }

  /** 立即结束并归还所有粒子（例如切换画质、页面暂停时） */
  kill() {
    for (let i = 0; i < this.particleCount; i += 1) this.releaseIndex(i);
    if (this.flashSlots) {
      for (let i = 0; i < this.flashSlots.length; i += 1) {
        if (this.flashSlots[i] >= 0) {
          this.pool.release(this.flashSlots[i]);
          this.flashSlots[i] = -1;
        }
      }
    }
    this.active = false;
    this.aliveCount = 0;
  }
}
