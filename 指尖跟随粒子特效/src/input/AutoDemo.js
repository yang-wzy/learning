import { clamp, rand } from '../core/math.js';

/**
 * 自动演示模式
 *
 * 不依赖摄像头和鼠标：程序自己产生一条「握拳蓄能 → 张开引爆」的合成手势信号，
 * 并让合成指尖在画面里缓慢游走（缓慢的二维叠加正弦，看起来更有意图、不是纯随机）。
 *
 * 输出格式与手势识别完全一致：
 *   { hasHand, tension, point: {x,y}, phase }
 * 因此状态机、光球、粒子都不需要为演示模式写任何特例。
 */
export class AutoDemo {
  constructor() {
    this.time = 0;
    this.t = 0; // 当前阶段的进度
    this.phase = 'gather'; // gather 蓄能 -> pull 收手 -> release 张开
    this.durations = {
      gather: 1.2,
      pull: 0.42,
      release: 0.16,
      rest: 0.5,
    };
    this.tension = 0.4;
    this.x = 0.5;
    this.y = 0.5;
    this.paused = false;
    this.speed = 1;
  }

  reset() {
    this.time = 0;
    this.t = 0;
    this.phase = 'gather';
    this.tension = 0.4;
  }

  /**
   * @param {number} dt 秒
   * @returns {{hasHand:boolean, tension:number, point:{x:number,y:number}, phase:string}}
   */
  update(dt) {
    this.time += dt * this.speed;
    this.t += dt * this.speed;

    const d = this.durations;
    switch (this.phase) {
      case 'gather': {
        // 握拳：张力降到 0.2 以下（低于 close 阈值 0.32），开始蓄能
        this.tension = 0.5 - 0.42 * clamp(this.t / (d.gather * 0.35), 0, 1);
        if (this.t > d.gather) this.next('pull');
        break;
      }
      case 'pull': {
        // 保持握拳（能量继续累积），但指尖略微收拢，模拟「把能量攥紧」
        this.tension = 0.18 + 0.1 * Math.sin(this.t * 12) * 0.5;
        if (this.t > d.pull) this.next('release');
        break;
      }
      case 'release': {
        // 张开手掌：张力瞬间冲过 open 阈值 0.66 → 触发一次引爆
        this.tension = 0.2 + 0.75 * clamp(this.t / d.release, 0, 1);
        if (this.t > d.release + 0.1) this.next('rest');
        break;
      }
      default: {
        // 回落休息，随后重新握拳
        this.tension = 0.95 - 0.4 * clamp(this.t / d.rest, 0, 1);
        if (this.t > d.rest) this.next('gather');
        break;
      }
    }

    // 合成指尖位置：两个不同频率的正弦叠加，缓慢游走并始终留在画面内
    const cx = 0.5 + 0.3 * Math.sin(this.time * 0.31) + 0.08 * Math.sin(this.time * 0.83 + 1.1);
    const cy = 0.46 + 0.22 * Math.sin(this.time * 0.23 + 0.7) + 0.07 * Math.cos(this.time * 0.61);

    // 张开/休息阶段让指尖稍微向上飘一点，像把烟花抛出去
    const lift = this.phase === 'release' || this.phase === 'rest' ? 0.04 : 0;
    this.x = clamp(cx + rand(-0.002, 0.002), 0.06, 0.94);
    this.y = clamp(cy - lift + rand(-0.002, 0.002), 0.08, 0.86);

    return {
      hasHand: true,
      tension: clamp(this.tension, 0, 1),
      point: { x: this.x, y: this.y },
      phase: this.phase,
      synthetic: true,
    };
  }

  next(phase) {
    this.phase = phase;
    this.t = 0;
  }
}
