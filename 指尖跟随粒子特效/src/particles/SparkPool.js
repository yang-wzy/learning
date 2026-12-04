import * as THREE from 'three';
import { SPARK_VERTEX, SPARK_FRAGMENT } from '../shaders/spark.js';

/**
 * 粒子池
 *
 * 只负责「烟花粒子」（aKind = 0）。背景星空是独立的 StarField 对象，
 * 在着色器里用 aKind = 1 的分支按自转角解析生成位置，不经过这个池子。
 *
 * 全场景只创建一个 THREE.Points（一个几何体 + 一个 ShaderMaterial），
 * 所有烟花共享它，通过槽位（slot）环形复用，
 * 避免频繁创建对象导致的 GC 抖动与内存增长。
 */
export const KIND_DYNAMIC = 0;

export class SparkPool {
  constructor(capacity, initial = { glow: 0.85, sparkle: 0.8 }) {
    this.capacity = capacity;
    this.cursor = 0; // 环形分配指针
    this.freeList = [];

    const geo = new THREE.BufferGeometry();

    this.position = new Float32Array(capacity * 3);
    this.velocity = new Float32Array(capacity * 3);
    this.color = new Float32Array(capacity * 3);
    this.size = new Float32Array(capacity);
    this.alpha = new Float32Array(capacity);
    this.seed = new Float32Array(capacity);
    this.kind = new Float32Array(capacity);
    this.dash = new Float32Array(capacity);
    this.burst = new Float32Array(capacity);

    // 初始把粒子藏到视野外，避免未使用的槽位在原点闪烁
    for (let i = 0; i < capacity; i += 1) {
      this.position[i * 3 + 1] = 1e9;
    }

    const attr = (array, itemSize, usage) =>
      new THREE.BufferAttribute(array, itemSize).setUsage(usage);

    geo.setAttribute('position', attr(this.position, 3, THREE.DynamicDrawUsage));
    geo.setAttribute('aVel', attr(this.velocity, 3, THREE.DynamicDrawUsage));
    geo.setAttribute('aColor', attr(this.color, 3, THREE.StaticDrawUsage));
    geo.setAttribute('aSize', attr(this.size, 1, THREE.StaticDrawUsage));
    geo.setAttribute('aAlpha', attr(this.alpha, 1, THREE.DynamicDrawUsage));
    geo.setAttribute('aSeed', attr(this.seed, 1, THREE.StaticDrawUsage));
    geo.setAttribute('aKind', attr(this.kind, 1, THREE.StaticDrawUsage));
    geo.setAttribute('aDash', attr(this.dash, 1, THREE.StaticDrawUsage));
    geo.setAttribute('aBurst', attr(this.burst, 1, THREE.DynamicDrawUsage));

    // 粒子分布在整个天空，包围球不可靠，直接关闭视锥剔除
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uPixelScale: { value: 700 },
        uGlow: { value: initial.glow },
        uSparkle: { value: initial.sparkle },
        uMotion: { value: 1 },
        // 星空相关 uniform 在 SparkPool 里不使用，但着色器需要它们存在；
        // 背景星空用自己的材质实例，这两项只在那个实例上有实际取值。
        uSpin: { value: 0 },
        uStarRadius: { value: 140 },
      },
      vertexShader: SPARK_VERTEX,
      fragmentShader: SPARK_FRAGMENT,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthTest: true,
      depthWrite: false,
    });

    this.geometry = geo;
    this.points = new THREE.Points(geo, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 10;
  }

  static markDynamicDirty() {}

  allocate() {
    if (this.freeList.length) return this.freeList.pop();
    const slot = this.cursor;
    this.cursor = (this.cursor + 1) % this.capacity;
    return slot;
  }

  release(slot) {
    if (slot < 0) return;
    this.kind[slot] = KIND_DYNAMIC;
    this.alpha[slot] = 0;
    this.position[slot * 3 + 1] = 1e9; // 挪出视野
    this.freeList.push(slot);
  }

  /** 分配并写入一个动态粒子 */
  spawnDynamic(o) {
    const slot = this.allocate();
    const i3 = slot * 3;

    this.position[i3] = o.x;
    this.position[i3 + 1] = o.y;
    this.position[i3 + 2] = o.z;
    this.velocity[i3] = o.vx || 0;
    this.velocity[i3 + 1] = o.vy || 0;
    this.velocity[i3 + 2] = o.vz || 0;
    this.color[i3] = o.r;
    this.color[i3 + 1] = o.g;
    this.color[i3 + 2] = o.b;
    this.size[slot] = o.size;
    this.alpha[slot] = o.alpha;
    this.seed[slot] = o.seed;
    this.kind[slot] = KIND_DYNAMIC;
    this.dash[slot] = o.dash || 0;
    this.burst[slot] = o.burst || 0;

    this.markDirty();
    return slot;
  }

  markDirty() {
    const a = this.geometry.attributes;
    a.position.needsUpdate = true;
    a.aVel.needsUpdate = true;
    a.aColor.needsUpdate = true;
    a.aSize.needsUpdate = true;
    a.aAlpha.needsUpdate = true;
    a.aSeed.needsUpdate = true;
    a.aKind.needsUpdate = true;
    a.aDash.needsUpdate = true;
    a.aBurst.needsUpdate = true;
  }

  /** 每帧批量提交动态粒子缓冲 */
  flushDynamic() {
    const a = this.geometry.attributes;
    a.position.needsUpdate = true;
    a.aVel.needsUpdate = true;
    a.aAlpha.needsUpdate = true;
    a.aBurst.needsUpdate = true;
  }

  applyQuality(settings) {
    this.material.uniforms.uGlow.value = settings.glow ?? 0.85;
    this.material.uniforms.uSparkle.value = settings.sparkle ?? 0.8;
  }

  setPixelScale(v) {
    this.material.uniforms.uPixelScale.value = v;
  }

  update(time) {
    this.material.uniforms.uTime.value = time;
  }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
  }
}
