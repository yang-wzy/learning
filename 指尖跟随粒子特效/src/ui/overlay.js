import { clamp } from '../core/math.js';

/**
 * 2D 叠加层：魔法阵 / 能量环 / 指针光环 / 手部关键点调试
 *
 * 全部在 2D Canvas 上绘制（比在 Three.js 里做同样的东西便宜得多），
 * 只在有交互（蓄能、张开、点击）时才绘制，空闲时直接跳过以省电。
 */
export class Overlay {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = 0;
    this.height = 0;
    this.time = 0;
    this.resize();
  }

  /** 供自检使用：临时关闭 2D 叠加层，避免干扰对 3D 画面的判读 */
  setEnabled(on) {
    this.enabled = on !== false;
    if (!this.enabled) {
      this.clear();
      this.canvas.style.display = 'none';
    } else {
      this.canvas.style.display = '';
    }
  }

  resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.floor(w * this.dpr);
    this.canvas.height = Math.floor(h * this.dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.width = w;
    this.height = h;
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  clear() {
    const { ctx, width, height } = this;
    ctx.clearRect(0, 0, width, height);
  }

  /**
   * @param {number} dt
   * @param {object} state
   *   mode, point{x,y}(0~1), charge(0~1), chargeActive(bool), tension(0~1),
   *   debug(bool), landmarks(Array|null), mirrored(bool), handVisible(bool)
   */
  render(dt, state) {
    this.time += dt;
    const interacting =
      state.chargeActive || (state.charge ?? 0) > 0.02 || state.debug || state.mode === 'pointer';

    if (!interacting) {
      if (this.wasDrawing) {
        this.clear();
        this.wasDrawing = false;
      }
      return;
    }
    this.wasDrawing = true;
    this.clear();

    const { ctx } = this;
    const cx = clamp(state.point?.x ?? 0.5, 0, 1) * this.width;
    const cy = clamp(state.point?.y ?? 0.5, 0, 1) * this.height;
    const charge = clamp(state.charge ?? 0, 0, 1);
    const tension = clamp(state.tension ?? 0, 0, 1);

    // 1) 魔法阵：随蓄能展开、旋转
    if (state.chargeActive || charge > 0.02) {
      this.drawMagicCircle(ctx, cx, cy, charge, tension);
    }

    // 2) 能量环：显示当前 tension（0~1）
    if (state.mode === 'hand' && state.handVisible) {
      this.drawTensionRing(ctx, cx, cy, tension, charge);
    }

    // 3) 指针光环：鼠标 / 触屏模式下的落点反馈
    if (state.mode === 'pointer') {
      this.drawPointerRing(ctx, cx, cy, state.pointerActive, charge);
    }

    // 4) 手部关键点调试（不透明度由面板控制）
    if (state.debug && state.landmarks) {
      this.drawHandDebug(ctx, state.landmarks, state.mirrored !== false, state.handOpacity ?? 1);
    }
  }

  drawMagicCircle(ctx, x, y, charge, tension) {
    const base = 46 + charge * 74;
    const spin = this.time * (0.5 + charge * 1.8);
    const alpha = 0.18 + charge * 0.55;

    ctx.save();
    ctx.translate(x, y);

    // 外层符文环
    ctx.save();
    ctx.rotate(spin);
    ctx.strokeStyle = `rgba(255, 205, 106, ${alpha})`;
    ctx.lineWidth = 1.4;
    ctx.setLineDash([7, 9]);
    ctx.beginPath();
    ctx.arc(0, 0, base * 1.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // 符文刻度
    const runes = 12;
    for (let i = 0; i < runes; i += 1) {
      const a = (i / runes) * Math.PI * 2;
      const r1 = base * 1.5;
      const r2 = base * (1.5 + 0.1 + 0.05 * Math.sin(this.time * 3 + i));
      ctx.strokeStyle = `rgba(190, 140, 255, ${alpha * 0.85})`;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * r1, Math.sin(a) * r1);
      ctx.lineTo(Math.cos(a) * r2, Math.sin(a) * r2);
      ctx.stroke();
    }
    ctx.restore();

    // 内层反向旋转的实线环
    ctx.save();
    ctx.rotate(-spin * 1.35);
    ctx.strokeStyle = `rgba(150, 210, 255, ${alpha * 0.9})`;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.arc(0, 0, base * 1.02, 0, Math.PI * 2);
    ctx.stroke();
    // 三角咒印
    ctx.beginPath();
    for (let i = 0; i <= 3; i += 1) {
      const a = (i / 3) * Math.PI * 2 - Math.PI / 2;
      const px = Math.cos(a) * base * 0.72;
      const py = Math.sin(a) * base * 0.72;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.strokeStyle = `rgba(255, 205, 106, ${alpha * 0.75})`;
    ctx.stroke();
    ctx.restore();

    // 蓄能圆环（空心线框）
    //
    // 这里以前画的是一块「径向渐变实心圆」，是「画面中心一直有白色光球」的直接来源之一：
    // 只要进入蓄能状态就会填出一团近纯白的光核，而且没有真正的可见度归零。
    // 现在改成：只画细圆环 + 一段蓄能进度弧，不给任何实心填充。
    const ringR = base * (0.55 + 0.28 * charge);
    ctx.save();
    ctx.rotate(-spin * 2.1);
    ctx.strokeStyle = `rgba(255, 225, 150, ${0.22 + 0.5 * charge})`;
    ctx.lineWidth = 1.4 + charge * 1.2;
    ctx.beginPath();
    ctx.arc(0, 0, ringR, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    if (charge > 0.01) {
      // 蓄能进度弧：从 12 点方向顺时针增长
      ctx.strokeStyle = `rgba(120, 220, 255, ${0.45 + 0.45 * charge})`;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.arc(0, 0, ringR, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * charge);
      ctx.stroke();
    }

    ctx.restore();
  }

  drawTensionRing(ctx, x, y, tension, charge) {
    const r = 78;
    const start = -Math.PI / 2;
    ctx.save();
    ctx.translate(x, y);
    ctx.lineCap = 'round';

    // 轨道
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(0, 0, r, start, start + Math.PI * 1.6);
    ctx.stroke();

    // tension 值
    const end = start + Math.PI * 1.6 * tension;
    const grad = ctx.createLinearGradient(-r, -r, r, r);
    grad.addColorStop(0, 'rgba(86, 200, 255, 0.95)');
    grad.addColorStop(1, 'rgba(255, 205, 106, 0.95)');
    ctx.strokeStyle = grad;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(0, 0, r, start, end);
    ctx.stroke();

    // 阈值刻度：0.32（握拳）与 0.66（张开）
    for (const [value, color] of [
      [0.32, 'rgba(190,140,255,0.9)'],
      [0.66, 'rgba(255,140,120,0.9)'],
    ]) {
      const a = start + Math.PI * 1.6 * value;
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * (r - 7), Math.sin(a) * (r - 7));
      ctx.lineTo(Math.cos(a) * (r + 7), Math.sin(a) * (r + 7));
      ctx.stroke();
    }

    ctx.fillStyle = 'rgba(242,236,255,0.85)';
    ctx.font = '600 12px "Segoe UI", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(`tension ${tension.toFixed(2)}`, 0, r + 20);
    if (charge > 0.01) {
      ctx.fillStyle = 'rgba(255,205,106,0.9)';
      ctx.fillText(`蓄能 ${(charge * 100).toFixed(0)}%`, 0, r + 36);
    }
    ctx.restore();
  }

  drawPointerRing(ctx, x, y, active, charge) {
    const r = 26 + charge * 30 + Math.sin(this.time * 3) * 1.5;
    ctx.save();
    ctx.translate(x, y);
    ctx.strokeStyle = active ? 'rgba(255,205,106,0.9)' : 'rgba(255,255,255,0.35)';
    ctx.lineWidth = active ? 2 : 1.2;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(176,107,255,0.75)';
    ctx.beginPath();
    ctx.moveTo(-r - 6, 0);
    ctx.lineTo(-r + 4, 0);
    ctx.moveTo(r - 4, 0);
    ctx.lineTo(r + 6, 0);
    ctx.moveTo(0, -r - 6);
    ctx.lineTo(0, -r + 4);
    ctx.moveTo(0, r - 4);
    ctx.lineTo(0, r + 6);
    ctx.stroke();
    ctx.restore();
  }

  /** 手部关键点调试：直接画在 overlay 上（坐标已镜像，和用户看到的画面一致） */
  drawHandDebug(ctx, landmarksList, mirrored, opacity = 1) {
    const w = this.width;
    const h = this.height;
    const mx = (x) => (mirrored ? (1 - x) * w : x * w);
    const my = (y) => y * h;

    ctx.save();
    ctx.globalAlpha = opacity;
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(120, 220, 255, 0.55)';

    for (const landmarks of landmarksList) {
      for (let i = 0; i < landmarks.length; i += 1) {
        for (let j = i + 1; j < landmarks.length; j += 1) {
          // 只连相邻关键点（模拟骨架）
          const d = Math.hypot(landmarks[i].x - landmarks[j].x, landmarks[i].y - landmarks[j].y);
          if (d > 0.12) continue;
          ctx.beginPath();
          ctx.moveTo(mx(landmarks[i].x), my(landmarks[i].y));
          ctx.lineTo(mx(landmarks[j].x), my(landmarks[j].y));
          ctx.stroke();
        }
      }
      for (let i = 0; i < landmarks.length; i += 1) {
        const isTip = i === 4 || i === 8 || i === 12 || i === 16 || i === 20;
        ctx.fillStyle = isTip ? 'rgba(255,205,106,0.95)' : 'rgba(176,107,255,0.8)';
        ctx.beginPath();
        ctx.arc(mx(landmarks[i].x), my(landmarks[i].y), isTip ? 4 : 2.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }
}
