import * as THREE from 'three';
import { Effects, ScreenProjector } from '../effects/Effects.js';
import { QualityManager } from '../core/quality.js';
import { GestureSource, MODE } from '../input/GestureSource.js';
import { TRACK_ERROR, TRACK_ERROR_TEXT } from '../input/HandTracker.js';
import { Overlay } from '../ui/overlay.js';
import { CameraBackground } from '../three/CameraBackground.js';
import { FpsMeter } from '../core/math.js';
import { GESTURE_STATE } from '../input/GestureMachine.js';

const MODE_LABEL = {
  [MODE.HAND]: '摄像头手势',
  [MODE.POINTER]: '鼠标 / 触屏',
  [MODE.AUTO]: '自动演示',
};

/**
 * 应用总装
 *
 * 数据流：
 *  摄像头 / 鼠标 / 自动演示
 *      ↓（统一的手势帧：tension、指尖 0~1 坐标）
 *  手势状态机（蓄能 / 边沿引爆，禁止重复引爆）
 *      ↓（charge、fire 事件）
 *  特效层（蓄能光球 + 烟花粒子池）
 *      ↓
 *  WebGL 渲染循环（与识别循环完全解耦）
 */
export class App {
  constructor({ hud, overlayCanvas, stageCanvas, video }) {
    this.hud = hud;
    this.started = false;
    this.cameraAllowed = false;
    this.lastFireAt = 0;
    this.fireCount = 0;

    /* ---------------- 渲染器 ---------------- */
    this.renderer = new THREE.WebGLRenderer({
      canvas: stageCanvas,
      antialias: false, // 粒子用加法混合，抗锯齿收益低、开销高
      alpha: true,
      powerPreference: 'high-performance',
      stencil: false,
      depth: true,
    });
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.autoClear = true;
    this.canvas = stageCanvas;

    // 着色器编译/链接失败时（例如 precision 不一致、语法不被支持）记录下来并显示在诊断面板，
    // 避免出现「画面全黑但控制台没有明显提示」的排查困难。
    this.renderer.debug.onShaderError = (gl, program, vs, fs) => {
      const message = [
        gl.getProgramInfoLog(program) || '',
        gl.getShaderInfoLog(vs) || '',
        gl.getShaderInfoLog(fs) || '',
      ]
        .filter(Boolean)
        .join(' | ');
      console.error('[魔法烟花] 着色器错误:', message);
      this.noteShaderError(message);
    };

    /* ---------------- 场景与相机 ---------------- */
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(55, 1, 0.1, 600);
    this.camera.position.set(0, 0, 36);
    this.camera.lookAt(0, 0, 0);

    /* ---------------- 画质 ---------------- */
    this.lastTier = null;
    this.quality = new QualityManager(this.renderer, (settings) => this.onQualityChange(settings));
    this.quality.apply();
    this.lastTier = this.quality.tier;

    /* ---------------- 特效 ---------------- */
    this.effects = new Effects(this.scene, {
      kind: this.quality.kind,
      settings: this.quality.settings,
    });
    this.projector = new ScreenProjector(this.camera, 0);

    /* ---------------- 摄像头背景 ---------------- */
    this.cameraBackground = new CameraBackground({ mirror: true });
    this.cameraBackground.attach(document.body);
    this.scene.add(this.cameraBackground.mesh);
    this.cameraBackground.setOpacity(0.26);

    /* ---------------- 输入 ---------------- */
    this.gesture = new GestureSource({
      video,
      onStatus: (s) => this.onTrackerStatus(s),
      onError: (e) => this.onTrackerError(e),
      onToast: (t) => this.hud.toast(t),
    });

    /* ---------------- UI ---------------- */
    this.overlay = new Overlay(overlayCanvas);
    this.bindUI();
    this.bindPointer();

    /* ---------------- 帧状态 ---------------- */
    this.fpsMeter = new FpsMeter(48);
    this.clock = new THREE.Clock();
    this.simTime = 0;
    this.uiAccum = 0;
    this.lastDetectAt = 0;
    this.keyCharging = false;
    this.spawnScale = 1;
    this.qualityNote = '';
    this.debugHandOverlay = false;
    this.contextLost = false;

    // 世界坐标复用对象（避免每帧新建 Vector3）
    this._focus = new THREE.Vector3();
    this._burstOrigin = new THREE.Vector3();

    this.resize = this.resize.bind(this);
    this.tick = this.tick.bind(this);
    this.onVisibility = this.onVisibility.bind(this);
    this.onContextLost = this.onContextLost.bind(this);
    this.onContextRestored = this.onContextRestored.bind(this);

    window.addEventListener('resize', this.resize);
    window.addEventListener('orientationchange', this.resize);
    window.addEventListener('visibilitychange', this.onVisibility);
    stageCanvas.addEventListener('webglcontextlost', this.onContextLost, false);
    stageCanvas.addEventListener('webglcontextrestored', this.onContextRestored, false);

    this.resize();
  }

  /* ============================ UI 绑定 ============================ */

  bindUI() {
    this.hud.hooks.onStart = () => this.toggleStart();
    this.hud.hooks.onModeHand = () => this.requestHandMode();
    this.hud.hooks.onModePointer = () => this.switchMode(MODE.POINTER);
    this.hud.hooks.onModeAuto = () => this.switchMode(MODE.AUTO);
    this.hud.hooks.onTierLite = () => this.quality.setTier('lite');
    this.hud.hooks.onTierStandard = () => this.quality.setTier('standard');
    this.hud.hooks.onTierHigh = () => this.quality.setTier('high');
    this.hud.hooks.onToggleAutoQuality = () => {
      const next = !this.quality.auto;
      this.quality.setAuto(next);
      this.hud.toast({
        title: next ? '自适应画质已开启' : '自适应画质已关闭',
        message: next
          ? '将持续监测帧率，低于 26FPS 时自动降低粒子数与分辨率。'
          : '画质档位将保持当前设置不再自动调整。',
      });
    };
    this.hud.hooks.onToggleCamera = () => this.toggleCamera();
    this.hud.hooks.onToggleDebug = () => {
      const on = !this.hud.isCameraPanelVisible();
      this.hud.setDebug(on);
      this.debugHandOverlay = on;
      if (on) this.hud.setCameraNote(this.cameraAllowed ? '等待手进入画面…' : '摄像头未开启');
    };
    this.hud.hooks.onCloseCameraPanel = () => {
      this.hud.setDebug(false);
      this.debugHandOverlay = false;
    };
    this.hud.hooks.onBurstRequest = () => this.fireOnce(1, 'manual');
    this.hud.hooks.onToggleSettings = () => {
      const panel = this.hud.element.panel;
      if (panel) panel.hidden = !panel.hidden;
    };
    this.hud.hooks.onCloseSettings = () => {
      const panel = this.hud.element.panel;
      if (panel) panel.hidden = true;
    };
    this.hud.hooks.onSplashStart = () => this.startInteraction({ camera: true });
    this.hud.hooks.onSplashPointer = () => this.startInteraction({ camera: false });
    this.hud.hooks.onSplashCamera = () => this.startInteraction({ camera: true });
    this.hud.hooks.onKeyCharge = (down) => {
      this.keyCharging = down;
    };
    this.hud.hooks.onCameraOpacity = (value) => {
      this.cameraBackground.setOpacity(value);
    };
    this.hud.hooks.onToggleDiag = () => this.hud.showDiag(!this.hud.isDiagVisible());
  }

  bindPointer() {
    this.gesture.attachPointer(this.canvas, {
      onInteract: () => this.ensureRunning(),
      onTap: (p) => this.pointerBurst(p, 0.95),
      onRelease: (p) => this.pointerBurst(p, p.intensity ?? 1.1),
      onCancel: () => {},
    });
  }

  /* ============================ 生命周期 ============================ */

  /** 启动一次完整的互动（含可选的摄像头授权） */
  async startInteraction({ camera = false } = {}) {
    this.hud.hideSplash();
    this.started = true;
    this.hud.setStartButton('暂停互动', false);
    this.clock.getDelta();

    if (camera) {
      const ok = await this.requestHandMode({ silent: true });
      if (!ok) {
        this.switchMode(MODE.POINTER);
        this.hud.toast({
          type: 'warn',
          title: '摄像头不可用，已切到鼠标 / 触屏模式',
          message: '按住画面蓄能、松手引爆；轻点画面可直接施放。',
          duration: 6000,
        });
      }
    } else {
      this.switchMode(MODE.POINTER);
    }
    this.hud.toast({
      title: '魔法就绪',
      message:
        this.gesture.mode === MODE.HAND
          ? '握拳蓄能，张开手掌绽放圆环烟花；再次施放前请先重新握拳。'
          : '按住蓄能、松手引爆，轻点画面可直接施放烟花。',
      duration: 6500,
    });
    this.ensureRunning();
  }

  toggleStart() {
    if (!this.started) {
      this.startInteraction({ camera: true });
      return;
    }
    this.started = false;
    this.hud.setStartButton('继续互动', true);
    this.effects.setSuspended(true);
    this.gesture.tracker.pause();
    this.hud.toast({ title: '已暂停', message: '点击「继续互动」恢复烟花与手势识别。' });
  }

  ensureRunning() {
    if (!this.started) {
      this.started = true;
      this.hud.setStartButton('暂停互动', false);
      this.hud.hideSplash();
    }
    this.effects.setSuspended(false);
    this.clock.getDelta();
  }

  /** 切换输入模式 */
  switchMode(mode) {
    if (mode === MODE.HAND) {
      this.requestHandMode();
      return;
    }
    this.gesture.setMode(mode);
    this.ensureRunning();
  }

  /** 申请并进入摄像头手势模式 */
  async requestHandMode({ silent = false } = {}) {
    this.hud.setSplashText('正在请求摄像头权限并加载手势模型…');
    const ok = await this.gesture.enableHandMode();
    this.hud.setSplashText('正在检查运行环境（WebGL、摄像头、MediaPipe）…');
    if (ok) {
      this.cameraAllowed = true;
      this.cameraBackground.setStream(this.gesture.cameraStream);
      this.hud.setCameraButton(true);
      if (this.hud.isCameraPanelVisible()) this.hud.setDebug(true);
      if (!silent) {
        this.hud.toast({
          type: 'success',
          title: '手势模式已开启',
          message: '握拳蓄能，张开手掌引爆；保持张开不会重复引爆。',
        });
      }
    } else {
      this.cameraAllowed = false;
      this.cameraBackground.setStream(null);
      this.hud.setCameraButton(false);
    }
    this.ensureRunning();
    return ok;
  }

  /** 摄像头开关按钮 */
  async toggleCamera() {
    if (this.cameraAllowed) {
      this.gesture.disableHandMode({ autoFallback: true });
      this.cameraAllowed = false;
      this.cameraBackground.setStream(null);
      this.hud.setCameraButton(false);
      this.hud.toast({
        title: '摄像头已关闭',
        message: '已停止摄像头轨道与识别循环，可继续用鼠标 / 触屏或自动演示。',
      });
    } else {
      await this.requestHandMode();
    }
  }

  /* ============================ 事件回调 ============================ */

  onTrackerStatus(status) {
    if (status.stage === 'camera' || status.stage === 'model') {
      this.hud.setSplashText(status.message);
    }
    if (status.stage === 'ready') {
      this.hud.toast({ type: 'success', title: '摄像头已就绪', message: '把手放进画面，握拳开始蓄能。', duration: 4200 });
    }
  }

  onTrackerError(err) {
    const text = err?.message || TRACK_ERROR_TEXT[TRACK_ERROR.UNKNOWN];
    this.hud.persistentError('摄像头 / 手势识别不可用', text);
    this.hud.setSplashText(text);
    this.cameraAllowed = false;
    this.hud.setCameraButton(false);
    this.cameraBackground.setStream(null);
  }

  onQualityChange(settings) {
    this.renderer.setPixelRatio(
      Math.min(window.devicePixelRatio || 1, settings.pixelRatio ?? 1.5)
    );
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.effects?.applySettings(settings);
    this.updatePixelScale();
    if (settings.tier !== this.lastTier) {
      this.lastTier = settings.tier;
    }
  }

  onVisibility() {
    if (document.hidden) {
      this.gesture.tracker.pause();
      this.effects.setSuspended(true);
    } else if (this.started) {
      this.effects.setSuspended(false);
      if (this.gesture.mode === MODE.HAND) this.gesture.tracker.resume();
      this.clock.getDelta();
    }
  }

  onContextLost(event) {
    event.preventDefault();
    this.contextLost = true;
    this.hud.toast({
      type: 'error',
      title: 'WebGL 上下文丢失',
      message: '正在尝试恢复渲染…',
      duration: 8000,
    });
  }

  onContextRestored() {
    this.contextLost = false;
    this.effects.applySettings(this.quality.settings);
    this.resize();
    this.hud.toast({ type: 'success', title: 'WebGL 已恢复', message: '渲染继续。' });
    setTimeout(() => {
      if (!this.renderer.getContext() || this.renderer.getContext().isContextLost()) {
        this.hud.persistentError(
          'WebGL 未能恢复',
          '请刷新页面重新启动（浏览器地址栏按 F5，或在手机上重新打开页面）。'
        );
      }
    }, 1500);
  }

  /* ============================ 尺寸 ============================ */

  resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(
      Math.min(window.devicePixelRatio || 1, this.quality.settings.pixelRatio ?? 1.5)
    );
    this.renderer.setSize(w, h, false);
    this.overlay.resize();
    this.updatePixelScale();
  }

  /** 粒子大小的透视缩放系数：屏幕高度 / (2*tan(fov/2)) * pixelRatio */
  updatePixelScale() {
    const h = window.innerHeight;
    const fov = (this.camera.fov * Math.PI) / 180;
    const scale = (h / (2 * Math.tan(fov / 2))) * this.renderer.getPixelRatio();
    this.effects?.setPixelScale(scale);
  }

  /* ============================ 施放 ============================ */

  pointerBurst(point, intensity = 1) {
    const world = this.projector.toWorld(point.x, point.y, this._burstOrigin);
    this.effects.burst(world, { intensity });
    this.registerFire();
  }

  fireOnce(intensity = 1, reason = 'manual') {
    const world = this.hasFocus
      ? this._burstOrigin.copy(this.focusWorld)
      : this.projector.toWorld(0.5, 0.4, this._burstOrigin);
    this.effects.burst(world, { intensity });
    this.registerFire(reason);
  }

  registerFire(reason = 'gesture') {
    this.fireCount += 1;
    this.lastFireAt = this.simTime;
    this.effects.setCharge(0);
    void reason;
  }

  /* ============================ 主循环 ============================ */

  start() {
    this.running = true;
    this.clock.getDelta();
    requestAnimationFrame(this.tick);
  }

  tick(nowMs) {
    if (!this.running) return;
    requestAnimationFrame(this.tick);

    try {
      this.frame(nowMs);
    } catch (err) {
      this.running = false;
      console.error('[魔法烟花] 渲染循环异常', err);
      this.hud.persistentError(
        '渲染循环异常',
        `${err?.message || err}\n${String(err?.stack || '').split('\n')[1] || ''}`
      );
      this.hud.setSplashText(`渲染循环异常：${err?.message || err}`);
      this.hud.showSplash();
      window.dispatchEvent(new ErrorEvent('error', { error: err }));
    }
  }

  frame(nowMs) {
    const rawDt = this.clock.getDelta();
    const dt = Math.min(rawDt, 0.05); // 切后台回来时避免一次性大跳
    this.frameCount = (this.frameCount || 0) + 1;
    const fps = this.fpsMeter.push(rawDt);
    this.advance(dt, nowMs, fps, true);
  }

  /**
   * 推进一帧的逻辑（手势 -> 状态机 -> 特效 -> 渲染 -> UI）
   * @param {number} dt    秒（已做上限保护）
   * @param {number} nowMs performance.now()
   * @param {number} fps   当前滑动平均帧率
   * @param {boolean} doRender 是否执行 WebGL 绘制（自检模式下由调用方决定）
   */
  advance(dt, nowMs, fps, doRender = true) {
    this.simTime += dt;

    /* ---------- 1) 手势帧（识别循环，10~20FPS，与渲染解耦） ---------- */
    const frame = this.gesture.update(dt, nowMs);

    // 状态机推进：手势模式按识别间隔推进，其他模式按渲染帧推进
    let machineDt = dt;
    if (this.gesture.mode === MODE.HAND) {
      const detectAt = this.gesture.tracker.lastDetect;
      if (detectAt !== this.lastDetectAt) {
        machineDt = Math.max(0.02, (detectAt - this.lastDetectAt) / 1000);
        this.lastDetectAt = detectAt;
      } else {
        machineDt = 0; // 没有新的识别结果就不推进状态机
      }
    }

    const hardCharge = this.keyCharging ? 1 : 0;
    if (machineDt > 0) {
      const events = this.gesture.stepMachine(frame, machineDt, hardCharge);
      for (const ev of events) {
        if (ev.type === 'fire') {
          const world = this.projector.toWorld(frame.point.x, frame.point.y, this._burstOrigin);
          this.effects.burst(world, { intensity: ev.intensity });
          this.registerFire(ev.reason);
        }
      }
    }

    const machine = this.gesture.machine;
    const point = frame.point || { x: 0.5, y: 0.5 };

    /* ---------- 2) 记录指尖位置（只作为爆发点；蓄能视觉在 2D 叠加层里画圆环） ---------- */
    const charge = machine.charge;
    if (!this.focusWorld) this.focusWorld = new THREE.Vector3();
    const focusWorld = this.projector.toWorld(point.x, point.y, this.focusWorld);
    this.hasFocus = !!frame.hasHand;
    this.effects.setFocus(focusWorld);
    this.effects.setCharge(charge);

    /* ---------- 3) 特效与渲染 ---------- */
    if (doRender && !this.contextLost) {
      this.cameraBackground.update(dt, {
        coverAspect: window.innerWidth / Math.max(1, window.innerHeight),
      });
      this.effects.update(dt);
      this.renderer.render(this.scene, this.camera);
    } else if (!doRender) {
      this.effects.update(dt);
    }

    /* ---------- 4) 2D 叠加层 ---------- */
    const landmarks = this.gesture.tracker.frame.landmarksList;
    this.overlay.render(dt, {
      mode: this.gesture.mode,
      point: frame.point || { x: 0.5, y: 0.5 },
      charge,
      chargeActive: machine.charging,
      tension: frame.tension ?? 0.5,
      handVisible: !!frame.hasHand,
      pointerActive: this.gesture.pointer.pressed,
      debug: this.debugHandOverlay,
      landmarks,
      mirrored: true,
      handOpacity: 0.9,
    });

    /* ---------- 5) UI 刷新（约每 150ms 一次，避免频繁改 DOM） ---------- */
    this.uiAccum += dt;
    if (this.uiAccum > 0.15) {
      this.uiAccum = 0;
      const particles = this.effects.aliveParticles;
      this.quality.update(dt * 8, fps, particles, this.effects.density);

      const qualityHint = this.quality.auto
        ? this.quality.downSteps > 0
          ? `已自动降档 ${this.quality.downSteps} 次`
          : ''
        : '自适应已关闭';

      this.hud.update({
        modeLabel: MODE_LABEL[this.gesture.mode],
        modeKey: this.gesture.mode,
        stateLabel: machine.describe(),
        fps,
        particles,
        tier: this.quality.tier,
        kind: this.quality.kind,
        qualityNote: qualityHint,
        autoQuality: this.quality.auto,
        charge,
        tension: frame.tension ?? 0.5,
        hint: this.hintText(machine, frame),
        fireCount: this.fireCount,
        deviceText: `${this.quality.kind === 'mobile' ? '移动端' : '桌面端'} · 像素比 ${this.renderer
          .getPixelRatio()
          .toFixed(2)} · 池容量 ${this.effects.capacity}`,
      });

      // 摄像头预览 + 关键点调试
      if (this.hud.isCameraPanelVisible()) {
        const video = this.gesture.tracker.video;
        this.hud.drawCameraPreview(video, landmarks, true);
        if (this.cameraAllowed) {
          this.hud.setCameraNote(
            landmarks && landmarks.length
              ? `检测到 ${landmarks.length} 只手 · tension ${(frame.tension ?? 0).toFixed(2)}`
              : '等待手进入画面…'
          );
        }
      }

      // 底部诊断面板
      const size = this.renderer.getSize(new THREE.Vector2());
      const tracker = this.gesture.tracker;
      this.hud.setDiagLines(
        `帧 ${this.frameCount} · FPS ${fps.toFixed(0)} · 画布 ${Math.round(size.x)}×${Math.round(
          size.y
        )} · 推理 ${tracker.inferenceMs || '—'}ms · 后端 ${tracker.delegate || '未启动'}`,
        `模式 ${MODE_LABEL[this.gesture.mode]} · 手势 ${frame.gesture || 'none'}(${(
          frame.gestureScore ?? 0
        ).toFixed(2)}) · tension ${(frame.tension ?? 0).toFixed(2)} · 状态 ${
          machine.state
        } · 蓄能 ${charge.toFixed(2)} · 存活粒子 ${particles}/${
          this.effects.capacity
        } · 档位 ${this.quality.tier} · 施放 ${this.fireCount} 次`
      );
    }
  }

  /* ============================ 自检 ============================ */

  /**
   * 视觉模型自检：**不需要摄像头权限**，只创建识别 Worker 并等模型加载完成。
   * 用来验证 public/wasm + public/models 这条链路是否正常（本次迁移最大的风险点）。
   * 入口：?vision=1
   */
  async testVision() {
    this.hud.showDiag(true);
    this.hud.setDiagLines('视觉模型自检：正在加载 wasm 与模型…', '');
    try {
      await this.gesture.tracker.initWorker();
      const delegate = this.gesture.tracker.delegate;
      this.hud.setDiagError('');
      this.hud.setDiagLines(
        `视觉模型自检 通过 ✓ · 推理后端 ${delegate}`,
        'Worker / wasm / gesture_recognizer.task 均已成功加载'
      );
      console.log('[视觉自检] 通过，delegate =', delegate);
      return { ok: true, delegate };
    } catch (err) {
      const message = err?.message || String(err);
      this.hud.setDiagError(`视觉模型自检 失败 ✗：${message}`);
      console.error('[视觉自检] 失败', err);
      return { ok: false, error: message };
    }
  }

  /**
   * 确定性自检：不依赖 requestAnimationFrame 与摄像头，手动推进固定帧数并渲染一帧。
   * 用途：
   *  1) 在无头浏览器 / CI 里确认「粒子池 + 着色器 + 状态机」真的能跑；
   *  2) 在低端安卓上排查性能与渲染问题。
   * 入口：?selftest=1（可加 &frames=120&burst=30 调整帧数与引爆帧）。
   *
   * 判据说明：headless 环境下 readPixels 可能因未保留绘制缓冲而恒返回 0，
   * 所以这里用「提交绘制的顶点数 + GL 错误码 + 着色器编译状态」判断，而不是读像素。
   */
  runSelfTest({ frames = 90, dt = 1 / 60, burstAt = 30 } = {}) {
    this.started = true;
    this.effects.setSuspended(false);
    this.hud.showDiag(true);

    const t0 = performance.now();
    for (let i = 0; i < frames; i += 1) {
      // 中途在画面中央引爆一次，覆盖「绽放 → 减速 → 下落 → 淡出」全流程
      if (i === burstAt) {
        const world = this.projector.toWorld(0.5, 0.42, this._burstOrigin);
        this.effects.burst(world, { intensity: 1.2 });
        this.registerFire('selftest');
      }
      this.advance(dt, i * dt * 1000, 60, false);
    }

    this.cameraBackground.update(dt, {
      coverAspect: window.innerWidth / Math.max(1, window.innerHeight),
    });
    this.effects.update(dt);
    this.renderer.render(this.scene, this.camera);
    const elapsed = performance.now() - t0;

    const render = this.renderer.info.render;
    const gl = this.renderer.getContext();
    const info = {
      frames,
      elapsedMs: Math.round(elapsed),
      msPerFrame: +(elapsed / frames).toFixed(2),
      particles: this.effects.aliveParticles,
      capacity: this.effects.capacity,
      fireCount: this.fireCount,
      drawCalls: render.calls,
      points: render.points,
      glError: gl.getError(),
      shaderError: this.lastShaderError || null,
      tier: this.quality.tier,
      deviceKind: this.quality.kind,
      canvas: `${gl.drawingBufferWidth}×${gl.drawingBufferHeight}`,
    };

    // 判据：粒子确实被提交绘制（points > 0），且没有 GL / 着色器错误
    const ok = info.points > 0 && info.glError === 0 && !info.shaderError;
    info.ok = ok;

    this.hud.setDiagLines(
      `自检 ${ok ? '通过 ✓' : '失败 ✗'} · 画布 ${info.canvas} · 帧数 ${frames} · ` +
        `${info.msPerFrame} ms/帧 · drawCalls ${info.drawCalls} · 提交顶点 ${info.points}`,
      `存活粒子 ${info.particles}/${info.capacity} · 施放 ${info.fireCount} 次 · 档位 ${
        info.tier
      } · 设备 ${info.deviceKind} · GL 错误码 ${info.glError}`
    );
    this.hud.setDiagError(
      ok ? '' : `自检未通过：${info.shaderError || `GL 错误码 ${info.glError}`}`
    );
    console.log('[自检结果]', JSON.stringify(info));
    return info;
  }

  /** 记录着色器编译/链接失败（在构造时挂到 renderer.debug.onShaderError） */
  noteShaderError(message) {
    this.lastShaderError = String(message).split('\n').slice(0, 3).join(' ');
    this.hud.setDiagError(`着色器错误：${this.lastShaderError}`);
  }

  hintText(machine, frame) {
    if (this.gesture.mode === MODE.AUTO) return '自动演示中：握拳蓄能 → 张开引爆循环播放';
    if (this.gesture.mode === MODE.POINTER) {
      return this.gesture.pointer.pressed
        ? '蓄能中…松手引爆'
        : '按住画面蓄能，松手引爆；轻点直接施放';
    }
    if (!frame.hasHand) return '把手放进摄像头画面中';
    if (machine.charging) return '蓄能中…张开手掌引爆';
    if (machine.state === GESTURE_STATE.OPEN) return '已引爆 · 重新握拳才能再次施放';
    return '握拳开始蓄能';
  }
}

