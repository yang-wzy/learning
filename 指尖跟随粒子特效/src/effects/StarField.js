import * as THREE from 'three';
import { SPARK_VERTEX, SPARK_FRAGMENT } from '../shaders/spark.js';
import { rand, GOLDEN_ANGLE } from '../core/math.js';

/**
 * 背景星尘
 *
 * 用「程序化粒子」（顶点着色器解析位置）画一层缓慢自转的星空，
 * 成本极低：CPU 每帧只更新一个自转角 uniform。
 * 颜色偏冷紫 / 淡金，亮度很低，只作为氛围，不遮挡烟花主体。
 */
export class StarField {
  constructor(count = 900) {
    this.count = count;
    this.radius = 140;
    this.spin = 0;

    const geo = new THREE.BufferGeometry();
    const position = new Float32Array(count * 3);
    const color = new Float32Array(count * 3);
    const size = new Float32Array(count);
    const alpha = new Float32Array(count);
    const seed = new Float32Array(count);
    const dash = new Float32Array(count);
    const burst = new Float32Array(count);
    const kind = new Float32Array(count);

    const palette = [
      [0.62, 0.66, 1.0],
      [1.0, 0.92, 0.7],
      [0.8, 0.6, 1.0],
      [0.7, 0.9, 1.0],
    ];

    for (let i = 0; i < count; i += 1) {
      // 球壳上的均匀分布
      const y = 1 - (i / Math.max(1, count - 1)) * 2;
      const r = Math.sqrt(Math.max(0, 1 - y * y));
      const theta = GOLDEN_ANGLE * i;
      const dist = this.radius * rand(0.75, 1.25);
      position[i * 3] = Math.cos(theta) * r * dist;
      position[i * 3 + 1] = y * dist * 0.75;
      position[i * 3 + 2] = Math.sin(theta) * r * dist;

      const tint = palette[(Math.random() * palette.length) | 0];
      color[i * 3] = tint[0] * 0.5;
      color[i * 3 + 1] = tint[1] * 0.5;
      color[i * 3 + 2] = tint[2] * 0.55;

      size[i] = rand(0.5, 1.9);
      alpha[i] = rand(0.12, 0.5);
      seed[i] = Math.random();
      dash[i] = 0;
      burst[i] = 0;
      kind[i] = 1; // 程序化
    }

    const attr = (arr, n) => new THREE.BufferAttribute(arr, n);
    geo.setAttribute('position', attr(position, 3));
    geo.setAttribute('aColor', attr(color, 3));
    geo.setAttribute('aSize', attr(size, 1));
    geo.setAttribute('aAlpha', attr(alpha, 1));
    geo.setAttribute('aSeed', attr(seed, 1));
    geo.setAttribute('aVel', attr(new Float32Array(count * 3), 3));
    geo.setAttribute('aDash', attr(dash, 1));
    geo.setAttribute('aBurst', attr(burst, 1));
    geo.setAttribute('aKind', attr(kind, 1));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uPixelScale: { value: 700 },
        uGlow: { value: 0.7 },
        uSparkle: { value: 0.5 },
        uMotion: { value: 1 },
        // 星空专用：整体自转角 + 球壳半径（顶点着色器按这两个值生成位置）
        uSpin: { value: 0 },
        uStarRadius: { value: this.radius },
      },
      vertexShader: SPARK_VERTEX,
      fragmentShader: SPARK_FRAGMENT,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthTest: false,
      depthWrite: false,
    });

    this.geometry = geo;
    this.points = new THREE.Points(geo, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = -1;
  }

  update(dt, time) {
    this.spin += dt * 0.012;
    const u = this.material.uniforms;
    u.uTime.value = time;
    // 星空整体缓慢自转
    u.uSpin.value = this.spin;
  }

  setPixelScale(v) {
    this.material.uniforms.uPixelScale.value = v;
  }

  setQuality(settings) {
    this.material.uniforms.uGlow.value = (settings.glow ?? 0.8) * 0.55;
    this.material.uniforms.uSparkle.value = (settings.sparkle ?? 0.8) * 0.7;
  }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
  }
}
