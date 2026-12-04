import * as THREE from 'three';
import { SparkPool } from '../particles/SparkPool.js';
import { FireworkPool } from './FireworkPool.js';
import { StarField } from './StarField.js';
import { CAPACITY } from '../core/config.js';

/**
 * 特效总控
 *
 * v2 简化的结果：**没有蓄能光球了**。
 * 之前那团 3D 星尘光球（OrbField）会一直停在画面中心，
 * 现在蓄能的视觉表现完全交给 2D 叠加层（一个细圆环），
 * 场景里只剩两类 3D 物体：背景星空 + 烟花粒子。
 *
 * 对外只暴露：
 *   setFocus()  记录指尖世界坐标（作为爆发点）
 *   burst()     在指定位置绽放一朵圆环烟花
 */
export class Effects {
  constructor(scene, { kind = 'desktop', settings }) {
    this.scene = scene;
    this.kind = kind;

    const capacity = CAPACITY(kind);
    this.pool = new SparkPool(capacity, settings);
    scene.add(this.pool.points);

    this.starField = new StarField(kind === 'mobile' ? 500 : 1100);
    scene.add(this.starField.points);

    this.fireworks = new FireworkPool(this.pool, {
      maxConcurrent: settings.maxConcurrent,
      budget: settings.particleBudget,
      density: 1,
    });

    this.settings = settings;
    this.density = 1;
    this.time = 0;
    this.charge = 0;
    this.suspended = false;
    this.focus = new THREE.Vector3();
    this.hasFocus = false;
    this.tier = settings.tier;
  }

  /** 画质变化（手动切档或自适应降档） */
  applySettings(settings) {
    this.settings = settings;
    const tierChanged = settings.tier !== this.tier;
    this.tier = settings.tier;

    this.pool.applyQuality(settings);
    this.starField.setQuality(settings);

    // 自适应降档时会附带 densityScale（粒子密度进一步下调）
    const density = settings.densityScale ?? 1;
    this.density = density;
    this.fireworks.configure({
      maxConcurrent: settings.maxConcurrent,
      budget: Math.floor(settings.particleBudget * density),
      density,
    });

    if (tierChanged) {
      // 换档只影响烟花的粒子预算，不再需要重建任何常驻粒子
      this.pool.setPixelScale(this.pool.material.uniforms.uPixelScale.value);
    }
  }

  setPixelScale(v) {
    this.pool.setPixelScale(v);
    this.starField.setPixelScale(v);
  }

  /** 记录指尖的世界坐标（只作为爆发点，不再渲染光球） */
  setFocus(vec3) {
    this.focus.copy(vec3);
    this.hasFocus = true;
  }

  /** 蓄能进度仅用于诊断显示，不再驱动任何 3D 物体 */
  setCharge(value) {
    this.charge = value;
  }

  /** 在指定位置绽放一朵圆环烟花 */
  burst(origin, opts) {
    const target = origin || this.focus;
    return this.fireworks.launch(target, opts);
  }

  setSuspended(v) {
    this.suspended = v;
  }

  update(dt) {
    this.time += dt;
    this.pool.update(this.time);
    this.starField.update(dt, this.time);

    if (this.suspended) return;
    this.fireworks.update(dt, this.time);
  }

  /** 当前存活的烟花粒子数（HUD 与自适应降档使用） */
  get aliveParticles() {
    return Math.min(this.pool.capacity, this.fireworks.aliveParticles);
  }

  get capacity() {
    return this.pool.capacity;
  }

  dispose() {
    this.pool.dispose();
    this.starField.dispose();
    this.scene.remove(this.pool.points);
    this.scene.remove(this.starField.points);
  }
}

/** 屏幕归一化坐标 -> z=0 平面上的世界坐标（指尖映射成发射点） */
export class ScreenProjector {
  constructor(camera, planeZ = 0) {
    this.camera = camera;
    this.planeZ = planeZ;
  }

  /** @param {number} nx 0~1（0=左） @param {number} ny 0~1（0=上） */
  toWorld(nx, ny, out = new THREE.Vector3()) {
    const ndcX = nx * 2 - 1;
    const ndcY = -(ny * 2 - 1);
    const vec = new THREE.Vector3(ndcX, ndcY, 0.5).unproject(this.camera);
    const origin = this.camera.position;
    const dir = vec.sub(origin).normalize();
    const denom = dir.z || 1e-6;
    const t = (this.planeZ - origin.z) / denom;
    out.copy(origin).addScaledVector(dir, t);
    return out;
  }
}
