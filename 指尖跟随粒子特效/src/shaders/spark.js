/**
 * 星尘粒子着色器（Three.js ShaderMaterial 用的 GLSL ES 1.0）
 *
 * v2 变化：蓄能光球被整个删掉了，所以这里只剩两件事：
 *   1) 烟花粒子（aKind = 0）：位置由 CPU 每帧写入
 *   2) 背景星空（aKind = 1）：位置在顶点着色器里按种子 + 自转角解析生成
 *
 * 注意：片元着色器里 **不要写 precision 声明**。
 * Three.js 会给顶点/片元注入同样的 precision，自己声明 mediump 会出现
 * 「uniform 精度不一致」的链接错误，表现为粒子完全画不出来。
 */

export const SPARK_VERTEX = /* glsl */ `
attribute vec3 aColor;
attribute float aSize;
attribute float aAlpha;
attribute vec3 aVel;
attribute float aSeed;
attribute float aKind;
attribute float aDash;
attribute float aBurst;

uniform float uTime;
uniform float uPixelScale;   // 屏幕高度 / (2*tan(fov/2)) * pixelRatio
uniform float uGlow;         // 光晕强度（画质档位）
uniform float uSparkle;      // 闪烁强度（画质档位）
uniform float uMotion;       // 全局尺寸倍率
uniform float uSpin;         // 背景星空自转角
uniform float uStarRadius;   // 背景星空半径

varying vec3  vColor;
varying float vAlpha;
varying float vSeed;
varying float vDash;
varying vec2  vDashDir;
varying float vKind;

float seedNoise(float s) {
  return fract(sin(s * 127.1 + 311.7) * 43758.5453);
}

void main() {
  vec3 pos;
  vec3 vel;

  if (aKind > 0.5) {
    // ---------- 背景星空：绕 Y 轴缓慢自转 ----------
    vec3 dir = normalize(position + vec3(0.0001, 0.0001, 0.0001));
    float ca = cos(uSpin);
    float sa = sin(uSpin);
    pos = vec3(dir.x * ca - dir.z * sa, dir.y, dir.x * sa + dir.z * ca) * uStarRadius;
    vel = vec3(0.0);
  } else {
    // ---------- 烟花粒子 ----------
    pos = position;
    vel = aVel;
  }

  vec4 mv = modelViewMatrix * vec4(pos, 1.0);
  gl_Position = projectionMatrix * mv;

  // 透视缩放：越远的粒子越小；爆闪时整体变大
  float perspective = uPixelScale / max(0.001, -mv.z);
  float size = aSize * perspective * (1.0 + aBurst * 0.6) * uMotion;
  gl_PointSize = clamp(size, 1.0, 128.0);

  // 闪烁：用种子错开相位，避免所有粒子同步呼吸
  float twinkle = 0.72 + 0.28 * sin(uTime * (7.0 + aSeed * 9.0) + seedNoise(aSeed) * 12.0);
  float sparkle = mix(1.0, twinkle, uSparkle);

  vColor = aColor * (1.0 + aBurst * 1.6) * (0.85 + 0.3 * uGlow);
  vAlpha = aAlpha * sparkle;
  vSeed = aSeed;
  vKind = aKind;
  vDash = aDash * (1.0 + aBurst * 0.8);

  // 屏幕空间运动方向（用于拖尾拉伸）
  vec4 mvPos = modelViewMatrix * vec4(pos + vel * 0.05, 1.0);
  vec4 clipNow = projectionMatrix * mv;
  vec4 clipNext = projectionMatrix * mvPos;
  vec2 screenNow = clipNow.xy / max(0.0001, clipNow.w);
  vec2 screenNext = clipNext.xy / max(0.0001, clipNext.w);
  vDashDir = (screenNext - screenNow) * vec2(1.0, -1.0);
}
`;

export const SPARK_FRAGMENT = /* glsl */ `
// 注意：不要在这里写 precision 声明（见文件头注释）
uniform float uGlow;

varying vec3  vColor;
varying float vAlpha;
varying float vSeed;
varying float vDash;
varying vec2  vDashDir;
varying float vKind;

void main() {
  vec2 uv = gl_PointCoord - 0.5;

  // 拖尾：沿运动方向把光斑压扁拉长
  if (vDash > 0.01 && length(vDashDir) > 0.0001) {
    vec2 d = normalize(vDashDir);
    float along = dot(uv, d);
    float across = dot(uv, vec2(-d.y, d.x));
    uv = vec2(along / (1.0 + vDash * 6.0), across);
  }

  float r = length(uv) * 2.0;
  if (r > 1.0) discard;

  // 内核 + 柔和光晕（软边），加法混合下自然形成光晕
  float core = pow(1.0 - r, 2.2);
  float halo = pow(1.0 - r, 1.2) * 0.5 * uGlow;
  float a = (core + halo) * vAlpha;
  if (a <= 0.003) discard;

  gl_FragColor = vec4(vColor, a);
}
`;
