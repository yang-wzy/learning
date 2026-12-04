# learning
# 魔法手势烟花 · Magic Gesture Fireworks (v2)

握拳蓄能、张手绽放。手部识别换成 **MediaPipe Tasks for Web（GestureRecognizer）**，
烟花简化为**平面圆环**，并移除了画面上那团一直停着的白色光球。

- 3D 粒子：**Three.js**（`THREE.Points` + `ShaderMaterial`，单个几何体渲染全部粒子）
- 手势识别：**`@mediapipe/tasks-vision` 1.1.x** 的 `GestureRecognizer`（21 关键点 + 手势分类），跑在 **Web Worker** 里
- 构建：**Vite 5**；原生 HTML / CSS / JavaScript（无框架）
- 目标浏览器：最新版 **Chrome / Edge / Firefox**（桌面 + 安卓 Chrome）

> 视觉与命名均为原创：没有使用任何《哈利·波特》角色、电影画面、商标或现成素材。
> 参考了官方示例仓库的组织方式（Apache-2.0），只移植 API 用法，未拷贝其 UI 代码。

---

## 1. 快速开始

环境：**Node.js ≥ 18**（推荐 20+）。

### 方式一（最简单）：双击 `启动.bat`

双击项目根目录的 **`启动.bat`**：它会自动检查 Node、缺依赖就装、缺模型就下，
然后启动本地服务器并打开浏览器（地址 `http://localhost:5173/`）。
**注意：不能直接双击 `index.html`** —— `file://` 下浏览器不允许加载 ES 模块，
页面会停在提示上（现在会明确告诉你该用哪种方式打开）。

### 方式二：命令行

```bash
pnpm install     # 或 npm install
pnpm dev         # 浏览器打开 http://localhost:5173/
```

`pnpm install` 的 `postinstall` 会自动执行 `scripts/setup-vision.mjs`，做两件事：

1. 把 `node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_module_internal.{js,wasm}` 复制到 `public/wasm/`（约 13.2MB）
2. 若 `public/models/gesture_recognizer.task` 不存在，从 Google 官方地址下载（约 8MB）

断网时安装不会失败，只会警告；之后可手动补跑 `pnpm run setup`。

| 命令 | 说明 |
| --- | --- |
| `启动.bat` | 一键启动：装依赖（如缺）→ 下模型（如缺）→ 起服务器 → 开浏览器 |
| `pnpm dev` | 开发服务器 <http://localhost:5173/>，同时监听局域网 IP |
| `node scripts/launch.mjs` | 与 .bat 等价的 Node 启动器（自动选空闲端口、自动开浏览器） |
| `pnpm run setup` | 准备 wasm + 手势模型（可重复执行） |
| `pnpm build` | 构建到 `dist/` |
| `pnpm preview` | 预览构建产物 <http://localhost:4173/> |
| `node scripts/serve.mjs` | 零依赖静态服务器，托管 `dist/`（端口 4173、禁用缓存） |
| `pnpm run dev:https` | 临时 HTTPS（手机测试摄像头用） |

**摄像头需要安全上下文**：`https://` 或 `http://localhost`。
用局域网 IP + `http://` 打开时页面能跑，但浏览器拒绝摄像头（会自动切到鼠标 / 触屏并提示）。
手机要用手势，建议 `npx localtunnel --port 5173`，或自签证书放到 `certs/key.pem` + `certs/cert.pem`
（`vite.config.js` 检测到会自动启用 HTTPS）。

---

## 2. 项目结构

```
├── index.html
├── vite.config.js              # 局域网监听 / 可选 HTTPS / worker.format = 'es'
├── scripts/
│   ├── setup-vision.mjs        # 复制 wasm + 下载 gesture_recognizer.task
│   └── serve.mjs               # 零依赖静态服务器
├── public/                     # 由 setup 生成（已 gitignore）
│   ├── wasm/                   # vision_wasm_module_internal.js/.wasm
│   └── models/                 # gesture_recognizer.task（8MB）
└── src/
    ├── main.js                 # 环境检查 + 启动 + 自检入口（?vision / ?selftest）
    ├── app/App.js              # 总装：渲染循环、手势→状态机→特效、自检、上下文恢复
    ├── core/
    │   ├── config.js           # 画质档位、手势阈值、HAND_TRACKING（Tasks 参数）
    │   ├── quality.js          # 按真实 FPS 自动升降档
    │   └── math.js             # 缓动 / 斐波那契球 / 帧率统计
    ├── input/
    │   ├── gesture.worker.js   # ★ Worker：GestureRecognizer 加载与逐帧推理（GPU→CPU 回退）
    │   ├── HandTracker.js      # 抽帧 → Worker → 选主手 → 张力/手势/质量
    │   ├── tension.js          # ★ 张开度 tension：距离比 + 弯曲角 + One-Euro 滤波
    │   ├── GestureMachine.js   # ★ 状态机：握拳蓄能、张手边沿引爆、禁止重复引爆
    │   ├── GestureSource.js    # 三种输入源统一成手势帧（摄像头 / 鼠标 / 自动演示）
    │   └── AutoDemo.js         # 自动演示
    ├── effects/
    │   ├── Effects.js          # 特效总控（已移除蓄能光球）
    │   ├── FireworkPool.js     # 同屏数量与粒子预算
    │   ├── Firework.js         # 单朵圆环烟花：绽放/减速/下落/淡出
    │   ├── profiles.js         # 4 种圆环形态 + 配色
    │   └── StarField.js        # 背景星空
    ├── particles/SparkPool.js  # 粒子池（单几何体 + 槽位复用）
    ├── shaders/spark.js        # 粒子着色器（无 precision 声明！见第 8 节）
    ├── three/CameraBackground.js
    ├── ui/hud.js               # 按钮、状态栏、提示、摄像头预览、诊断面板
    └── ui/overlay.js           # 2D 叠加层：魔法阵细圆环 / 能量弧 / 关键点
```

---

## 3. 手势算法（v2）

### 3.1 用 GestureRecognizer 而不是 HandLandmarker

`GestureRecognizer` 一次推理同时返回：

- `landmarks`：21 个归一化关键点（与旧版格式一致）
- `gestures`：手势分类 `Closed_Fist` / `Open_Palm` / `Pointing_Up` / `Victory` / `Thumb_Up` / `Thumb_Down` / `ILoveYou` / `None`

「握拳蓄能 / 张手绽放」正好对应前两个分类，**直接用它做开关比从关键点猜稳得多**；
时序稳定性与指尖位置仍用 21 点自己算。

### 3.2 张力 tension（分类不可靠时的兜底）

每根手指两个证据融合：

```
证据 A（距离比）：
  meanJoint(f) = (|w→MCP| + |w→PIP| + |w→DIP|) / 3
  ratio(f)     = |w→TIP| / meanJoint(f)
  byRatio      = clamp((ratio - 0.72) / (1.18 - 0.72), 0, 1)
  拇指单独用 (0.82, 1.28)

证据 B（弯曲角）：
  angle        = ∠(MCP → PIP → TIP)
  byAngle      = clamp((angle - 95°) / (165° - 95°), 0, 1)

extension(f) = 0.65 × byRatio + 0.35 × byAngle
tension_raw  = Σ w(f)·extension(f) / Σ w(f)
w = 拇指 0.5 / 食指 1.0 / 中指 1.2 / 无名指 1.0 / 小指 0.8
```

- 用「腕点到关节距离均值」归一化 → 与手的绝对大小、远近无关；
- 加入弯曲角 → 「手掌摊平但侧对镜头」也能判对；
- 滤波用 **One-Euro**（`fcMin=1.6Hz, β=0.28`）：静止几乎不抖，动起来延迟约 40ms
  （原来中值 + EMA 约 100~150ms）。

### 3.3 状态机（`GestureMachine`）

```
signal = fist  ← Closed_Fist（或 tension < 0.32）
signal = open  ← Open_Palm（或 tension > 0.66）
其它           → neutral

连续 3 帧 fist  → 进入 CHARGING，armed = true
连续 3 帧 open 且 armed 且在 CHARGING → 引爆一次，armed = false
```

**不重复引爆**靠三件事：边沿触发（只在「刚张开」时放）、`armed` 必须重新握拳才复位、
引爆后 0.28s 冷却。另有兜底：一直攥拳时蓄能满（约 1.15s）自动放一朵。

### 3.4 识别与渲染解耦

- 渲染：`requestAnimationFrame` 独立跑；
- 识别：主线程按 12~20FPS 节流抽帧（`createImageBitmap(video)`）→ transfer 给 Worker，
  Worker 里 `recognizeForVideo(bitmap, timestamp)`；
- **背压**：上一帧没算完就丢弃新帧，延迟不累积；
- GPU delegate 初始化失败（Firefox / 关闭硬件加速）自动回退 CPU，并在界面提示。

---

## 4. 烟花（v2：只有圆环）

需求是「不要复杂、不要球状、圆的就好」，因此只保留 4 种圆环形态：

| 形态 | 说明 |
| --- | --- |
| 单环 `ring` | 一整圈向四周平铺扩散 |
| 同心双环 `rings` | 两个半径 / 颜色不同的圆环套在一起 |
| 旋涡环 `swirlRing` | 圆环 + 切向速度，扩散时带旋转 |
| 宽环 `thickRing` | 环带更厚，像圆盘状礼花 |

实现：先取球面均匀方向，再**投影到同一个随机平面**（去掉法向分量）→ 平面圆环；
`layers > 1` 时在同一平面内按半径分层 → 同心环。

其它保持不变：单个 `THREE.Points` + 槽位复用、重力 / 阻尼 / 淡出、加法混合光晕、
像素比上限 1.5、同屏朵数限制（轻量 3 / 标准 4 / 高画质 5）、按帧率自动降档。
三档粒子预算：轻量 3000 / 标准 6000 / 高画质 9000（桌面翻倍），池容量 16000 / 30000。

---

## 5. 中心白色光球：原因与修复

**原因**（诊断结论，三层叠加，且都不会在静止时自动消失）：

1. **3D 蓄能光球**（`OrbField`）：`wantVisible = this.visible || releaseBoost > 0.02`，
   而自动演示 / 摄像头模式下 `this.visible` 恒为 true → 光球永久可见；
2. **2D 魔法阵的实心光核**：`drawMagicCircle` 里画了一块径向渐变圆
   （内圈 `rgba(255,248,220,0.95)`），这是画面里最白最实的一层；
3. **爆炸余辉**：所有烟花都炸在同一位置，上一朵的粒子还没淡完下一朵又叠上。

**修复**：

- 删除 `OrbField.js` 及 `Effects` 里的全部接线（`setFocus / setCharge / release` 不再驱动 3D 物体）；
- 着色器删掉 `uOrbCenter / uOrbRadius / uOrbSpin / uOrbAlpha`，只保留星空自转 `uSpin / uStarRadius`；
- `drawMagicCircle` 里那块实心光核改成**空心细圆环 + 蓄能进度弧**，没有任何 `fill()` 光斑；
- 蓄能视觉只剩 2D 线框圆环。

**验证**：空闲态（`?selftest=1&frames=1&burst=9999`）截图测中心区（半径 90px），
亮度和平均值 **52/765**、峰值 **169/765**（来自背景渐变与星点），**没有纯白像素**。

---

## 6. 操作方式

| 输入 | 蓄能 | 绽放 |
| --- | --- | --- |
| 摄像头手势 | 握拳（`Closed_Fist`） | 张手（`Open_Palm`），且此前握过拳 |
| 鼠标 | 按住左键 | 松开；快速单击也可直接放一朵 |
| 触屏 | 按住屏幕 | 抬起；轻点直接放一朵 |
| 键盘 | 按住空格 | 松开；`B` 立即施放；`A/H/P` 切换模式；`D` 诊断面板 |
| 自动演示 | 自动 | 自动（约每 2.3 秒） |

摄像头画面默认 26% 不透明度作为背景，可在设置里拖动滑块调整，永远绘制在粒子之下。

---

## 7. 自检与验证

### `?vision=1` —— 不需要摄像头，验证 wasm + 模型

```bash
node scripts/serve.mjs    # 或 pnpm dev
# 打开 http://localhost:4173/?vision=1
```

诊断面板显示 `视觉模型自检 通过 ✓ · 推理后端 GPU/CPU`，
控制台打印 MediaPipe 的 `Graph successfully started running.` 与 `[视觉自检] 通过`。
**这是本次迁移最容易出问题的一环，建议先测这个。**

### `?selftest=1` —— 不需要摄像头，验证渲染与烟花

```
?selftest=1                       # 推进 90 帧、第 30 帧引爆
?selftest=1&frames=1&burst=9999   # 只渲染 1 帧且不引爆 → 确认画面中心是干净的
```

面板输出示例：

```
自检 通过 ✓ · 画布 1250×705 · 帧数 90 · 0.0 ms/帧 · drawCalls 3 · 提交顶点 31100
存活粒子 2470/30000 · 施放 1 次 · 档位 high · 设备 desktop · GL 错误码 0
```

---

## 8. 常见问题

**Q：模型加载失败（404 / 超时）**
先确认 `public/models/gesture_recognizer.task`（约 8MB）与
`public/wasm/vision_wasm_module_internal.wasm`（约 13MB）存在；缺就 `pnpm run setup`。
注意资源路径必须是**绝对 URL**：Worker 里的相对路径会相对 `/assets/` 解析，
本项目用 `new URL('models/...', location.href)` 处理；若你改 `base` 要一起检查。

**Q：Firefox 上很慢 / 提示 CPU 推理**
Firefox 的 WebGL2 环境常拿不到 GPU delegate，会自动回退 CPU。识别仍可用，频率会低一些。
想更快就关掉其它占显存的标签页。

**Q：握拳不识别 / 张手不触发**
按 `D` 打开诊断面板，看「手势」后面的分类名与分数：
- 一直显示 `None` → 手太小或贴边，把手放画面中间；
- 显示 `Closed_Fist` 但状态没进 `charging` → 检查是否只露出手背 / 手指；
- 分类正确但张力不动 → 属正常（分类优先），不影响蓄能与绽放。

**Q：换配色 / 加圆环形态**
改 `src/effects/profiles.js`：`PALETTES` 是色板，`SPARK_PROFILES` 每项就是一朵烟花的参数
（初速、寿命、重力、阻尼、拖尾、爆闪、`ring` 环带宽度、`layers` 同心层数、切向速度）。

**Q：为什么片元着色器里不能写 `precision`**
Three.js 会给顶点 / 片元注入同样的 precision。自己声明 `mediump` 会出现
「uniform 'uGlow' precisions differ」链接失败，表现是**粒子完全画不出来但控制台不报明显错误**。
`src/shaders/spark.js` 顶部有注释提醒，并用 `renderer.debug.onShaderError` 兜底显示。

---

## 9. 测试环境与限制（重要）

**已实际执行**：

- `pnpm install`（postinstall 成功复制 wasm + 下载模型）、`pnpm build`、`node scripts/serve.mjs`、`pnpm dev`；
- **无头 Edge（SwiftShader 软件渲染）+ CDP 真实等待**验证：
  - `?vision=1` → **模型链路通过**，`delegate = GPU`，MediaPipe 日志 `Graph successfully started running.`
    （build 与 dev 两种模式都测了）；
  - `?selftest=1` → `自检 通过 ✓ · drawCalls 3 · 提交顶点 31100 · GL 错误码 0`；
  - 空闲态截图中心区无白色像素；圆环烟花截图形态正确（见 `screenshots/`）。

**未实测（必须你来做）**：

- 真实摄像头下的识别效果与阈值手感（`Closed_Fist` / `Open_Palm` 的实际触发率）；
- 真机（尤其安卓）帧率、温升、GPU delegate 表现；
- Firefox 的 CPU 回退是否足够流畅（我只在 Edge / SwiftShader 下测过，那里 GPU delegate 反而可用）；
- HTTPS 证书流程与手机端访问。

**所以请不要把这个项目描述成「已通过真机验证」。**

---

## 10. 许可

- 本项目代码：自行编写，可自由修改使用；
- 依赖：`three`（MIT）、`@mediapipe/tasks-vision`（Apache-2.0）、`vite`（MIT）；
- 参考的官方示例仓库 [google-ai-edge/mediapipe-samples-web](https://github.com/google-ai-edge/mediapipe-samples-web)
  为 **Apache-2.0**，本项目仅参考其 API 组织方式（Worker + `createFromOptions` + GPU→CPU 回退），
  未拷贝其 UI 组件代码；
- 图形素材：无外部图片 / 字体 / 音频，光斑与魔法阵全部由着色器或 Canvas 绘制。
