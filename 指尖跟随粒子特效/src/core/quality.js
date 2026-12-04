import { TIERS, tierSettings, pickInitialTier, isMobileDevice } from './config.js';

/**
 * 画质管理：
 *  1) 依据设备给出初始档位；
 *  2) 运行中根据真实 FPS 自动升降档（持续低帧率优先降粒子数 / 分辨率 / 特效强度）；
 *  3) 把档位设置同步给粒子系统与渲染器。
 */
export class QualityManager {
  constructor(renderer, onChange) {
    this.renderer = renderer;
    this.onChange = onChange || (() => {});
    this.kind = isMobileDevice() ? 'mobile' : 'desktop';
    this.tier = pickInitialTier(this.kind);
    this.settings = tierSettings(this.tier, this.kind);
    this.auto = true;
    this.downSteps = 0; // 自动降档次数（用于限制自动升档不超过初始档位）
    this.maxTier = TIERS[TIERS.indexOf(this.tier)];
    this.lowTimer = 0;
    this.highTimer = 0;
    this.info = {
      renderer: '-',
      fps: 60,
      particles: 0,
      density: 1,
    };
  }

  apply() {
    this.settings = tierSettings(this.tier, this.kind);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.settings.pixelRatio));
    this.onChange(this.settings);
  }

  /** 手动切档 */
  setTier(tier, { manual = true } = {}) {
    if (!TIERS.includes(tier)) return;
    if (manual) {
      this.auto = false;
      this.maxTier = tier;
    }
    if (tier === this.tier) {
      this.apply();
      return;
    }
    this.tier = tier;
    this.apply();
  }

  /** 用户显式开关自动调节 */
  setAuto(auto) {
    this.auto = auto;
    this.lowTimer = 0;
    this.highTimer = 0;
    if (auto) this.maxTier = TIERS[Math.min(TIERS.length - 1, TIERS.indexOf(this.tier) + 1)];
  }

  /** 每帧调用：dt 秒、fps 滑动平均、当前存活粒子数 */
  update(dt, fps, particles, density = 1) {
    this.info.fps = fps;
    this.info.particles = particles;
    this.info.density = density;

    if (!this.auto) return;

    // 持续低帧率 => 降档（第 2 次降档时同时把粒子密度再压低 20%）
    if (fps < 26) {
      this.lowTimer += dt;
      this.highTimer = 0;
      if (this.lowTimer > 3) {
        this.lowTimer = 0;
        const idx = TIERS.indexOf(this.tier);
        if (idx > 0) {
          this.downSteps += 1;
          this.setTier(TIERS[idx - 1], { manual: false });
        } else {
          // 已经在轻量档，进一步削减粒子密度（下限 0.5）
          this.info.densityHint = Math.max(0.5, (this.info.densityHint || 1) - 0.15);
          this.onChange({ ...this.settings, densityScale: this.info.densityHint });
        }
      }
    } else {
      this.lowTimer = Math.max(0, this.lowTimer - dt * 0.5);
    }

    // 长时间高帧率 => 在不超过初始档位的前提下回补
    if (fps > 52 && this.downSteps > 0) {
      this.highTimer += dt;
      if (this.highTimer > 10) {
        this.highTimer = 0;
        const idx = TIERS.indexOf(this.tier);
        const capIdx = TIERS.indexOf(this.maxTier);
        if (idx < capIdx) {
          this.downSteps -= 1;
          this.info.densityHint = Math.min(1, (this.info.densityHint || 1) + 0.15);
          this.setTier(TIERS[idx + 1], { manual: false });
        }
      }
    } else {
      this.highTimer = 0;
    }
  }
}
