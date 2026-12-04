import { TIER_LABEL, tierSettings } from '../core/config.js';

/**
 * UI 控制层
 *
 * 负责按钮状态同步、状态栏文本、提示条（toast）、摄像头预览与关键点调试视图。
 * 所有业务动作都通过 hooks 回调交给 App 处理，UI 本身不含业务逻辑。
 */
export class HUD {
  constructor(hooks = {}) {
    this.hooks = hooks;
    this.els = {};
    this.last = {};
    this._bind();
  }

  /* ------------------------------ DOM ------------------------------ */

  _bind() {
    const ids = [
      'stage',
      'overlay',
      'hud',
      'telemetry',
      'stat-mode',
      'stat-state',
      'stat-fps',
      'stat-particles',
      'stat-tier',
      'stat-quality',
      'gauge',
      'gauge-tension',
      'charge-fill',
      'gauge-hint',
      'cam-panel',
      'cam-video',
      'cam-canvas',
      'cam-note',
      'btn-cam-close',
      'panel',
      'btn-panel-close',
      'mode-value',
      'tier-value',
      'device-value',
      'fire-value',
      'cam-opacity',
      'panel-note',
      'controls',
      'btn-start',
      'btn-mode-hand',
      'btn-mode-pointer',
      'btn-mode-auto',
      'btn-tier-lite',
      'btn-tier-standard',
      'btn-tier-high',
      'btn-auto-quality',
      'btn-cam-toggle',
      'btn-debug-toggle',
      'btn-burst',
      'btn-settings',
      'toasts',
      'diag',
      'diag-a',
      'diag-b',
      'diag-err',
      'splash',
      'splash-text',
      'btn-splash-start',
      'btn-splash-pointer',
      'btn-splash-camera',
    ];
    for (const id of ids) this.els[id] = document.getElementById(id);

    // 简易声明式绑定：data-action 属性 -> hooks
    const buttons = document.querySelectorAll('button[id]');
    buttons.forEach((btn) => {
      const key = btn.dataset.action || idToAction(btn.id);
      btn.addEventListener('click', () => {
        const fn = this.hooks[key];
        if (typeof fn === 'function') fn(btn);
      });
    });

    // 摄像头叠加不透明度
    const slider = this.els['cam-opacity'];
    if (slider) {
      slider.addEventListener('input', () => {
        const value = Number(slider.value) / 100;
        this.hooks.onCameraOpacity?.(value);
      });
      slider.value = String(Math.round((this.hooks.initialCameraOpacity ?? 0.26) * 100));
    }

    // 数字键盘快捷键（桌面端便利操作，不影响触屏）
    window.addEventListener('keydown', (e) => {      if (e.repeat || e.target instanceof HTMLInputElement) return;
      const key = e.key.toLowerCase();
      if (key === ' ') {
        e.preventDefault();
        this.hooks.onKeyCharge?.(true);
      } else if (key === 'b') {
        this.hooks.onBurstRequest?.();
      } else if (key === 'a') {
        this.hooks.onModeAuto?.();
      } else if (key === 'h') {
        this.hooks.onModeHand?.();
      } else if (key === 'p') {
        this.hooks.onModePointer?.();
      } else if (key === 'd') {
        this.hooks.onToggleDiag?.();
      }
    });
    window.addEventListener('keyup', (e) => {
      if (e.key === ' ') this.hooks.onKeyCharge?.(false);
    });

    // 窄屏用更短的按钮文案（完整文案保留在 title 里），避免手机竖屏下文字被裁切
    this.applyButtonLabels();
    window.addEventListener('resize', () => this.applyButtonLabels());
    window.addEventListener('orientationchange', () => this.applyButtonLabels());
  }

  /** 依据窗口宽度在「完整文案」与「窄屏短文案」之间切换按钮文字 */
  applyButtonLabels() {
    const compact = window.innerWidth <= 700;
    document.querySelectorAll('button[data-short]').forEach((btn) => {
      const short = btn.dataset.short;
      const full = btn.dataset.full || btn.textContent.trim();
      if (!btn.dataset.full) btn.dataset.full = full;
      const wanted = compact ? short : btn.dataset.full;
      if (btn.textContent !== wanted) btn.textContent = wanted;
    });
  }

  get element() {
    return this.els;
  }

  canvas() {
    return this.els.stage;
  }

  overlayCanvas() {
    return this.els.overlay;
  }

  /* ------------------------------ 启动遮罩 ------------------------------ */

  setSplashText(text) {
    if (this.els['splash-text']) this.els['splash-text'].textContent = text;
  }

  setSplashStartEnabled(enabled) {
    const b = this.els['btn-splash-start'];
    if (b) b.disabled = !enabled;
  }

  hideSplash() {
    const s = this.els.splash;
    if (!s || s.hidden) return;
    s.classList.add('is-hiding');
    setTimeout(() => {
      s.hidden = true;
      s.classList.remove('is-hiding');
    }, 380);
  }

  showSplash() {
    const s = this.els.splash;
    if (s) s.hidden = false;
  }

  /* ------------------------------ 提示条 ------------------------------ */

  toast({ type = 'info', title = '', message = '', duration = 4200 } = {}) {
    const box = this.els.toasts;
    if (!box) return;
    const el = document.createElement('div');
    el.className = 'toast';
    el.dataset.type = type;
    const t = document.createElement('div');
    t.className = 'toast__title';
    t.textContent = title;
    const m = document.createElement('div');
    m.className = 'toast__msg';
    m.textContent = message;
    el.append(t, m);
    box.appendChild(el);
    // 最多同时显示 3 条
    while (box.children.length > 3) box.removeChild(box.firstChild);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity .3s ease';
      setTimeout(() => el.remove(), 320);
    }, duration);
    return el;
  }

  /** 持续性错误提示（不自动消失） */
  persistentError(title, message) {
    return this.toast({ type: 'error', title, message, duration: 1000 * 60 * 30 });
  }

  /* ------------------------------ 摄像头预览 ------------------------------ */

  setCameraPanelVisible(visible) {
    const p = this.els['cam-panel'];
    if (p) p.hidden = !visible;
  }

  isCameraPanelVisible() {
    return !!this.els['cam-panel'] && !this.els['cam-panel'].hidden;
  }

  setDebug(on) {
    const btn = this.els['btn-debug-toggle'];
    if (btn) btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    this.setCameraPanelVisible(on);
    const note = this.els['cam-note'];
    if (note) {
      note.textContent = on ? '手部 21 个关键点实时叠加显示' : '手部关键点调试视图';
    }
  }

  setCameraNote(text) {
    const note = this.els['cam-note'];
    if (note) note.textContent = text;
  }

  /** 把摄像头画面与关键点画到预览里 */
  drawCameraPreview(video, landmarksList, mirrored = true) {
    const canvas = this.els['cam-canvas'];
    if (!canvas || !video) return;
    const vw = video.videoWidth || 640;
    const vh = video.videoHeight || 480;
    if (canvas.width !== vw || canvas.height !== vh) {
      canvas.width = vw;
      canvas.height = vh;
    }
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, vw, vh);
    if (!landmarksList || landmarksList.length === 0) return;
    drawSkeleton(ctx, landmarksList, vw, vh, mirrored);
  }

  /* ------------------------------ 状态刷新 ------------------------------ */

  /**
   * @param {object} s
   *   modeLabel, stateLabel, fps, particles, tier, qualityNote,
   *   charge, tension, hint, fireCount, modeKey, autoQuality
   */
  update(s) {
    const last = this.last;

    if (s.modeLabel !== last.modeLabel) {
      setText(this.els['stat-mode'], s.modeLabel);
      setText(this.els['mode-value'], s.modeLabel);
      const handBtn = this.els['btn-mode-hand'];
      const pointerBtn = this.els['btn-mode-pointer'];
      const autoBtn = this.els['btn-mode-auto'];
      if (handBtn) handBtn.classList.toggle('is-active', s.modeKey === 'hand');
      if (pointerBtn) pointerBtn.classList.toggle('is-active', s.modeKey === 'pointer');
      if (autoBtn) autoBtn.classList.toggle('is-active', s.modeKey === 'auto');
      last.modeLabel = s.modeLabel;
    }

    if (s.stateLabel !== last.stateLabel) {
      setText(this.els['stat-state'], s.stateLabel);
      last.stateLabel = s.stateLabel;
    }

    const fpsText = `${Math.round(s.fps)} FPS`;
    if (fpsText !== last.fpsText) {
      setText(this.els['stat-fps'], fpsText);
      last.fpsText = fpsText;
    }

    const particleText = `${s.particles} 粒子`;
    if (particleText !== last.particleText) {
      setText(this.els['stat-particles'], particleText);
      last.particleText = particleText;
    }

    if (s.tier !== last.tier) {
      setText(this.els['stat-tier'], TIER_LABEL[s.tier] || s.tier);
      const settings = tierSettings(s.tier, s.kind || 'desktop');
      setText(
        this.els['tier-value'],
        `${TIER_LABEL[s.tier]} · ${settings.particleBudget} 粒子上限 · ${settings.maxConcurrent} 朵同屏`
      );
      for (const t of ['lite', 'standard', 'high']) {
        const btn = this.els[`btn-tier-${t}`];
        if (btn) btn.classList.toggle('is-active', t === s.tier);
      }
      last.tier = s.tier;
    }

    if (s.qualityNote !== last.qualityNote) {
      const chip = this.els['stat-quality'];
      if (chip) {
        chip.hidden = !s.qualityNote;
        chip.textContent = s.qualityNote || '';
      }
      last.qualityNote = s.qualityNote;
    }

    if (s.autoQuality !== undefined && s.autoQuality !== last.autoQuality) {
      const btn = this.els['btn-auto-quality'];
      if (btn) btn.setAttribute('aria-pressed', s.autoQuality ? 'true' : 'false');
      last.autoQuality = s.autoQuality;
    }

    // 蓄能条（每帧更新，属于高频元素，但只改两个样式属性）
    const fill = this.els['charge-fill'];
    if (fill) fill.style.width = `${Math.round(Math.min(1, Math.max(0, s.charge)) * 100)}%`;
    const tensionText = (s.tension ?? 0).toFixed(2);
    if (tensionText !== last.tensionText) {
      setText(this.els['gauge-tension'], tensionText);
      last.tensionText = tensionText;
    }
    if (s.hint !== last.hint) {
      setText(this.els['gauge-hint'], s.hint);
      last.hint = s.hint;
    }

    const fireText = `${s.fireCount} 次`;
    if (fireText !== last.fireText) {
      setText(this.els['fire-value'], fireText);
      last.fireText = fireText;
    }

    if (s.deviceText !== last.deviceText) {
      setText(this.els['device-value'], s.deviceText);
      last.deviceText = s.deviceText;
    }
  }

  /** 更新某个按钮的完整 / 短文案（窄屏时由 applyButtonLabels 决定显示哪个） */
  setButtonLabel(id, full, short) {
    const btn = this.els[id];
    if (!btn) return;
    btn.dataset.full = full;
    if (short) btn.dataset.short = short;
    btn.textContent = window.innerWidth <= 700 ? short || full : full;
  }

  setCameraButton(on) {
    if (on) this.setButtonLabel('btn-cam-toggle', '关闭摄像头', '关闭');
    else this.setButtonLabel('btn-cam-toggle', '开启摄像头', '摄像头');
  }

  setStartButton(label, primary = true) {
    const btn = this.els['btn-start'];
    if (!btn) return;
    const isStop = label.includes('暂停');
    this.setButtonLabel('btn-start', label, isStop ? '暂停' : '开始');
    btn.dataset.primary = primary ? 'true' : 'false';
  }

  setPanelNote(text) {
    setText(this.els['panel-note'], text);
  }

  /** 诊断面板：两行常规信息 + 一行错误信息（便于用户截图反馈） */
  setDiagLines(lineA, lineB) {
    setText(this.els['diag-a'], lineA);
    setText(this.els['diag-b'], lineB);
  }

  setDiagError(text) {
    const el = this.els['diag-err'];
    if (!el) return;
    el.hidden = !text;
    setText(el, text || '');
    if (text) this.showDiag(true);
  }

  showDiag(on = true) {
    const el = this.els.diag;
    if (el) el.hidden = !on;
    // 配合 CSS：窄屏下诊断面板和状态标签会挤在一起，展开时把标签挪一行
    document.body.classList.toggle('diag-open', !!on);
  }

  isDiagVisible() {
    return !!this.els.diag && !this.els.diag.hidden;
  }
}

function setText(el, text) {
  if (el && el.textContent !== text) el.textContent = text;
}

function idToAction(id) {
  // btn-mode-hand -> onModeHand, btn-tier-lite -> onTierLite（显式映射更清晰）
  const map = {
    'btn-start': 'onStart',
    'btn-mode-hand': 'onModeHand',
    'btn-mode-pointer': 'onModePointer',
    'btn-mode-auto': 'onModeAuto',
    'btn-tier-lite': 'onTierLite',
    'btn-tier-standard': 'onTierStandard',
    'btn-tier-high': 'onTierHigh',
    'btn-auto-quality': 'onToggleAutoQuality',
    'btn-cam-toggle': 'onToggleCamera',
    'btn-debug-toggle': 'onToggleDebug',
    'btn-burst': 'onBurstRequest',
    'btn-settings': 'onToggleSettings',
    'btn-cam-close': 'onCloseCameraPanel',
    'btn-panel-close': 'onCloseSettings',
    'btn-splash-start': 'onSplashStart',
    'btn-splash-pointer': 'onSplashPointer',
    'btn-splash-camera': 'onSplashCamera',
  };
  return map[id] || 'onUnknown';
}

/** 在预览画布上画手部骨架（已镜像） */
function drawSkeleton(ctx, landmarksList, width, height, mirrored) {
  const mx = (x) => (mirrored ? (1 - x) * width : x * width);
  const my = (y) => y * height;
  const connections = [
    [0, 1], [1, 2], [2, 3], [3, 4],
    [0, 5], [5, 6], [6, 7], [7, 8],
    [5, 9], [9, 10], [10, 11], [11, 12],
    [9, 13], [13, 14], [14, 15], [15, 16],
    [13, 17], [17, 18], [18, 19], [19, 20],
    [0, 17],
  ];
  ctx.save();
  ctx.lineWidth = 2;
  for (const landmarks of landmarksList) {
    ctx.strokeStyle = 'rgba(255, 214, 120, 0.9)';
    ctx.beginPath();
    for (const [a, b] of connections) {
      ctx.moveTo(mx(landmarks[a].x), my(landmarks[a].y));
      ctx.lineTo(mx(landmarks[b].x), my(landmarks[b].y));
    }
    ctx.stroke();
    for (let i = 0; i < landmarks.length; i += 1) {
      const isTip = i === 4 || i === 8 || i === 12 || i === 16 || i === 20;
      ctx.fillStyle = isTip ? 'rgba(255,205,106,1)' : 'rgba(120,220,255,0.9)';
      ctx.beginPath();
      ctx.arc(mx(landmarks[i].x), my(landmarks[i].y), isTip ? 4.5 : 2.6, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}
