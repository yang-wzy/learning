import * as THREE from 'three';

const VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const FRAG = /* glsl */ `
precision mediump float;
uniform sampler2D uTex;
uniform float uOpacity;
uniform float uMirror;
uniform vec2 uScale;   // cover 缩放
varying vec2 vUv;

void main() {
  vec2 uv = (vUv - 0.5) * uScale + 0.5;
  if (uMirror > 0.5) uv.x = 1.0 - uv.x;
  vec3 c = texture2D(uTex, uv).rgb;
  // 提亮一点 + 轻微淡化，作为氛围背景而不是主体
  c = pow(c, vec3(1.15)) * 0.95;
  gl_FragColor = vec4(c, uOpacity);
}
`;

/**
 * 摄像头背景
 *
 * 用一块全屏三角形把 <video> 作为纹理铺在场景后面，
 * 深度测试关闭、不写深度，永远在烟花粒子之下，不会遮挡主体。
 * 默认不透明度较低（0.22~0.4），只提供「我在施法」的氛围；
 * 用户可以在面板里调节或彻底关闭。
 */
export class CameraBackground {
  constructor({ mirror = true } = {}) {
    this.video = document.createElement('video');
    this.video.autoplay = true;
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.setAttribute('playsinline', '');
    this.video.setAttribute('aria-hidden', 'true');
    this.video.style.cssText =
      'position:fixed;left:-10000px;top:0;width:320px;height:240px;opacity:0;pointer-events:none;';

    this.texture = new THREE.VideoTexture(this.video);
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.generateMipmaps = false;
    this.texture.colorSpace = THREE.SRGBColorSpace;

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uTex: { value: this.texture },
        uOpacity: { value: 0 },
        uMirror: { value: mirror ? 1 : 0 },
        uScale: { value: new THREE.Vector2(1, 1) },
      },
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });

    this.geometry = new THREE.PlaneGeometry(2, 2);
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -100; // 最先绘制
    this.targetOpacity = 0;
    this.opacity = 0;
    this.active = false;
  }

  /** 挂到 DOM（部分安卓浏览器要求 video 在文档里才会解码） */
  attach(container = document.body) {
    if (!this.video.isConnected) container.appendChild(this.video);
  }

  setStream(stream) {
    this.video.srcObject = stream || null;
    this.active = !!stream;
    if (stream) {
      this.video.play().catch(() => {});
    }
  }

  setOpacity(value) {
    this.targetOpacity = Math.max(0, Math.min(0.7, value));
  }

  get isActive() {
    return this.active && !!this.video.srcObject;
  }

  update(dt, { coverAspect = window.innerWidth / window.innerHeight } = {}) {
    // 平滑过度，避免开关摄像头时画面突变
    this.opacity += (this.targetOpacity - this.opacity) * Math.min(1, dt * 4);
    const vw = this.video.videoWidth || 640;
    const vh = this.video.videoHeight || 480;
    const videoAspect = vw / vh;
    const uScale = this.material.uniforms.uScale.value;
    // cover：视频比例比屏幕宽 => 横向裁剪；否则纵向裁剪
    if (videoAspect > coverAspect) {
      uScale.set(coverAspect / videoAspect, 1);
    } else {
      uScale.set(1, videoAspect / coverAspect);
    }
    this.material.uniforms.uOpacity.value = this.isActive ? this.opacity : 0;
  }

  dispose() {
    this.texture.dispose();
    this.material.dispose();
    this.geometry.dispose();
    if (this.video.parentNode) this.video.parentNode.removeChild(this.video);
  }
}
