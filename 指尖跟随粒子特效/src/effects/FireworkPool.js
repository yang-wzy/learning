import { Firework } from './Firework.js';
import { rand } from '../core/math.js';

/**
 * 同时存活的烟花数量上限管理 + 粒子预算分配。
 *
 * - maxConcurrent 由画质档位决定（轻量 3 / 标准 4 / 高画质 5）；
 * - 达到上限时优先终结「存活粒子最少」的那一朵，保证新施放总能立刻看到效果；
 * - 每朵烟花按 当前预算 / 同时数量 分配粒子数，避免多朵叠加时超出预算。
 */
export class FireworkPool {
  constructor(pool, { maxConcurrent = 4, budget = 6000, density = 1 }) {
    this.pool = pool;
    this.maxConcurrent = maxConcurrent;
    this.budget = budget;
    this.density = density;
    this.fireworks = [];
    this.spawnScale = 1;
  }

  configure({ maxConcurrent, budget, density, spawnScale }) {
    if (typeof maxConcurrent === 'number') this.maxConcurrent = maxConcurrent;
    if (typeof budget === 'number') this.budget = budget;
    if (typeof density === 'number') this.density = density;
    if (typeof spawnScale === 'number') this.spawnScale = spawnScale;
    // 让已经在飞的烟花也即时生效
    for (const fw of this.fireworks) {
      fw.configure({ budget: this.perFireworkBudget(), density: this.density });
    }
  }

  perFireworkBudget() {
    return Math.floor(this.budget / Math.max(1, this.maxConcurrent));
  }

  get activeCount() {
    let n = 0;
    for (const fw of this.fireworks) if (fw.active) n += 1;
    return n;
  }

  /** 当前存活粒子总数（用于 HUD 显示与自适应降档） */
  get aliveParticles() {
    let n = 0;
    for (const fw of this.fireworks) if (fw.active) n += fw.aliveCount || 0;
    return n;
  }

  /**
   * 施放一朵烟花。
   * @param {THREE.Vector3} origin 指尖 / 鼠标位置对应的世界坐标
   * @param {object} opts { intensity, seed }
   */
  launch(origin, opts = {}) {
    const per = this.perFireworkBudget();
    const intensity = opts.intensity ?? 1;

    // 槽位复用：优先找空闲的 Firework 对象，找不到就抢最弱的一朵
    let target = this.fireworks.find((fw) => !fw.active);
    if (!target) {
      if (this.fireworks.length < this.maxConcurrent) {
        target = new Firework({
          pool: this.pool,
          budget: per,
          density: this.density,
          spawnScale: this.spawnScale,
        });
        this.fireworks.push(target);
      } else {
        let weakest = this.fireworks[0];
        for (const fw of this.fireworks) {
          if ((fw.aliveCount || 0) < (weakest.aliveCount || 0)) weakest = fw;
        }
        weakest.kill();
        target = weakest;
      }
    }
    target.configure({ budget: per, density: this.density });
    target.spawnScale = this.spawnScale;
    target.burst(origin, { intensity, seed: opts.seed ?? (rand(0, 1e9) | 0) });
    return target;
  }

  update(dt, time) {
    for (const fw of this.fireworks) fw.update(dt, time);
  }

  killAll() {
    for (const fw of this.fireworks) fw.kill();
  }
}
