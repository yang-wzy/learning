/**
 * 烟花「形态档案」与配色（v2：只保留平面圆环）
 *
 * 需求变更：「不要复杂的烟花效果，不要球状，圆的就好」。
 * 所以这里**只有圆环类形态**：
 *   - ring      单环：一整圈向四周平铺扩散
 *   - rings     同心双环：两个半径不同、颜色不同的圆环套在一起
 *   - swirlRing 旋涡环：圆环上再叠加切向速度，扩散时带旋转
 *   - thickRing 宽环：环带更厚，视觉上更像一朵圆盘状的礼花
 *
 * 所有形态都满足：
 *   ring > 0  →  Firework 会把粒子方向投影到同一个平面上（平面圆环，而不是球面爆发）
 *   layers > 1 →  同一平面内按半径分层（同心环）
 *
 * 颜色均为线性 RGB（0~1），加法混合下会自然产生光晕。
 */

// 调色板：魔法金 / 紫罗兰 / 幽蓝 / 绯红 / 青绿（原创配色）
export const PALETTES = {
  gold: [
    [1.0, 0.86, 0.42],
    [1.0, 0.72, 0.22],
    [1.0, 0.95, 0.7],
  ],
  violet: [
    [0.72, 0.42, 1.0],
    [0.52, 0.3, 0.95],
    [0.88, 0.66, 1.0],
  ],
  azure: [
    [0.32, 0.72, 1.0],
    [0.22, 0.5, 1.0],
    [0.6, 0.9, 1.0],
  ],
  crimson: [
    [1.0, 0.35, 0.5],
    [1.0, 0.2, 0.32],
    [1.0, 0.6, 0.62],
  ],
  verdant: [
    [0.4, 1.0, 0.72],
    [0.2, 0.9, 0.68],
    [0.75, 1.0, 0.85],
  ],
  goldViolet: [
    [1.0, 0.84, 0.4],
    [0.68, 0.4, 1.0],
    [1.0, 0.62, 0.28],
    [0.5, 0.32, 0.95],
  ],
  azureCrimson: [
    [0.32, 0.74, 1.0],
    [1.0, 0.32, 0.45],
    [0.6, 0.9, 1.0],
    [1.0, 0.55, 0.5],
  ],
};

/**
 * 形态档案字段说明：
 *  speed      初速范围（世界单位/秒）
 *  life       寿命范围（秒）
 *  size       粒子尺寸（世界单位，顶点着色器会做透视缩放）
 *  gravity    重力加速度（负值向下）
 *  drag       空气阻尼系数（速度按 exp(-drag*dt) 衰减）
 *  dash       拖尾强度 0~1
 *  burst      爆闪强度
 *  biasY      向上速度偏置（圆环保持小值，否则会变成椭圆）
 *  tangential 切向速度比例（旋涡感）
 *  ring       环带宽度：0 = 球面，>0 = 平面圆环（越大环带越厚）
 *  colors     取色板
 *  layers     同心环层数
 *  crackle    二次炸裂比例（保持很低，避免「复杂」）
 *  strength   相对规模系数
 */
export const SPARK_PROFILES = [
  {
    id: 'ring',
    name: '单环',
    speed: [8.5, 11.5],
    life: [0.95, 1.5],
    size: [0.13, 0.24],
    gravity: -5.2,
    drag: 0.95,
    dash: 0.35,
    burst: 0.85,
    biasY: 0.15,
    tangential: 0,
    ring: 0.05, // 窄环
    colors: PALETTES.gold,
    layers: 1,
    crackle: 0.02,
    strength: 1.0,
  },
  {
    id: 'rings',
    name: '同心双环',
    speed: [7.5, 10.5],
    life: [1.05, 1.65],
    size: [0.12, 0.22],
    gravity: -5.0,
    drag: 0.92,
    dash: 0.32,
    burst: 0.8,
    biasY: 0.12,
    tangential: 0,
    ring: 0.045,
    colors: PALETTES.goldViolet,
    layers: 2, // 两个同心圆环
    crackle: 0.02,
    strength: 1.1,
  },
  {
    id: 'swirlRing',
    name: '旋涡环',
    speed: [7, 9.5],
    life: [1.0, 1.6],
    size: [0.12, 0.23],
    gravity: -4.6,
    drag: 1.0,
    dash: 0.45,
    burst: 0.75,
    biasY: 0.1,
    tangential: 0.55, // 切向速度 => 扩散时带旋转
    ring: 0.08,
    colors: PALETTES.azure,
    layers: 1,
    crackle: 0.02,
    strength: 1.0,
  },
  {
    id: 'thickRing',
    name: '宽环',
    speed: [6.5, 9],
    life: [1.1, 1.7],
    size: [0.14, 0.28],
    gravity: -4.8,
    drag: 1.05,
    dash: 0.25,
    burst: 0.7,
    biasY: 0.1,
    tangential: 0.08,
    ring: 0.22, // 厚环带
    colors: PALETTES.crimson,
    layers: 1,
    crackle: 0.02,
    strength: 0.95,
  },
];

/** 爆闪粒子（绽放瞬间中心的那一下白光，尺寸/亮度都比粒子大） */
export const BURST_FLASH_PROFILE = {
  colors: [
    [1.0, 0.95, 0.78],
    [1.0, 0.86, 0.45],
  ],
  size: 0.85,
  dash: 0,
};
