# LearnHarness 本地离线 TTS 语音播报与伴学老师口型同步 — 实现计划文档

> **用途**：本文档面向新开发窗口的 AI 工程师，提供完整的本地离线 TTS（零云端 API、实时流式朗读 + 真实音频口型同步）架构设计、文件落点、数据契约、边界约束与验收标准。  
> **前置规范**：动手编码前请先阅读仓库根目录 `AGENTS.md`（确认 Next.js 16 文档与「先对齐歧义、获批后再写代码」原则）及 `eslint.config.mjs` 的模块导入边界规则。

---

## 1. 背景与目标

当前分支（`feat/live2d-and-base-url`）已经完成了 36 层 Live2D 伴学老师的集成（`src/core/companion.ts`、`components/companion/`、`components/chat.tsx`），但目前只有视觉动作与基于文本增量的模拟口型。

**本阶段目标**：
1. **纯本地、零云端 API 费用**：在用户本机（Apple Silicon Mac，已安装 `uv`、`python3`、`ffmpeg`、macOS `/usr/bin/say`）即时离线合成自然流畅的中/英老师人声；
2. **边生成边说（低延迟流式朗读）**：AI 对话框流式输出文字时，按标点/子句即时切分并预取合成，首句延迟控制在 ~200–400ms，后续句子无缝衔接；
3. **真实音频驱动口型同步**：通过浏览器 Web Audio `AnalyserNode` 实时提取当前播放音频的音量包络（RMS），直接驱动 `LayeredCompanionCanvas`（及 Cubism 扩展槽 `ParamMouthOpenY`），让老师张嘴闭嘴与真实发音逐音节对齐；
4. **随时打断、无干扰体验**：支持一键开启/关闭自动朗读、单条消息点击朗读/停止、发送新消息/提交答题/切换会话/点击 Stop 时瞬间打断当前播报，且绝不朗读原始 Markdown 符号、大段代码或 LaTeX 源码。

---

## 2. 本地引擎选型（三级分层、开箱即用）

无需任何云端 API Key，采用**服务端统一抽象 + 三级本地引擎**架构：

| 优先级 | 引擎 | 运行方式 | 音质与延迟（Apple M4 实测预期） | 体积 / 依赖 | 适用场景 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **主力（推荐）** | **Kokoro-82M (`kokoro-onnx` / `mlx-audio`)** | 本地常驻 Python Worker（通过 `uv` 运行，模型常驻内存避免冷启动） | **极高自然度**（Apache-2.0 开源，支持中英混读与温柔女老师音色如 `zf_xiaoxiao` / `zf_xiaobei`），合成速度 10×–30× 实时，单句 **~80–180ms** | ~300 MB 权重（首次按需下载到本地缓存目录） | 日常伴学主力语音，最自然不机械 |
| **备选神经引擎** | **Sherpa-ONNX（VITS-MeloTTS-zh-en / Matcha-zh-en）** | 本地常驻 Worker / ONNX Runtime CPU | 高自然度中英混读，纯 ONNX 无 PyTorch 依赖，单句 **~100–200ms** | ~150–200 MB | 需要纯 ONNX 极简依赖或备用音色时 |
| **零下载保底** | **macOS 原生 `say`（`Tingting` / 系统增强语音）** | Node 服务端调用 `/usr/bin/say -o <tmp.aiff>` + `afconvert`/WAV 输出字节流 | 零下载立即可用，中英文清晰；返回真实 WAV 音频，同样支持 `AnalyserNode` 真实口型同步 | **0 MB**（macOS 内置） | 未下载神经网络权重时的零配置保底方案 |
| **纯前端兜底** | **Web Speech API (`window.speechSynthesis`)** | 浏览器本地调用 | 零服务端负载，但无法获取音频波形（只能靠 `onboundary` 事件模拟口型） | **0 MB** | 非 macOS 且未启本地 Worker 时的兜底 |

> **启动前需与用户确认的 3 个决策（按 `AGENTS.md` 一问一答）**：
> 1. **默认主力引擎**：直接内置「自动下载 Kokoro-82M 神经女声 + macOS `say` 保底」，还是先只做 macOS `say` / 浏览器零下载版？
> 2. **默认朗读范围**：AI 流式讲解自动朗读 + 伴学鼓励气泡也朗读，还是默认仅点击消息「朗读」按钮触发（手动开启自动朗读）？
> 3. **遇到代码块与数学公式时的播报策略**：直接跳过只读周围自然语言、还是用简短提示语替代（如「请看屏幕上的代码 / 公式」）？

---

## 3. 系统数据流与架构设计

```mermaid
flowchart LR
    STREAM[ChatView 流式 LhViewMessage] --> CHUNK[src/core/tts.ts<br/>Markdown/LaTeX 清洗 + 流式分句器]
    CHUNK --> QUEUE[useLocalTts FIFO 预取队列<br/>最多预取下 2 句]
    QUEUE -->|POST /api/tts| API[app/api/tts/route.ts]
    API --> SRV[src/server/tts.ts]
    SRV -->|常驻进程 IPC/HTTP| WORKER[scripts/local-tts-worker.py<br/>Kokoro-82M / Sherpa-ONNX]
    SRV -->|Fallback| SAY[macOS /usr/bin/say → WAV]
    API -->|audio/wav| AUDIO[Web Audio AudioBufferSourceNode]
    AUDIO --> ANALYSER[AnalyserNode 60fps RMS]
    ANALYSER -->|audioLevelRef 0..1| CANVAS[LayeredCompanionCanvas / Cubism<br/>真实音频驱动口型]
    AUDIO --> SPEAKER[扬声器输出]
```

### 严格遵循的仓库架构约束（见 `eslint.config.mjs`）
- `src/core/tts.ts`：纯 TypeScript、浏览器安全、**禁止任何 Node IO**，统一通过 `src/core/index.ts` 重导出；
- `src/server/tts.ts`：服务端实现，统一通过 `src/server/index.ts` 重导出；
- `app/api/tts/**/route.ts`：只从 `@/src/core` 与 `@/src/server` 两个 barrel 导入；
- `components/**`：只从 `@/src/core` 导入类型与纯函数。

---

## 4. 文件变更清单与详细模块设计

### 4.1 纯核心层：`src/core/tts.ts`（并从 `src/core/index.ts` 导出）
1. **文本清洗器 `sanitizeTextForSpeech(markdown: string, options)`**：
   - 移除或替换 fenced code blocks（` ```...``` ` → 空或「请看屏幕上的代码」）；
   - 移除 inline code 反引号（保留简短标识符如 `useState` 以便可读）；
   - 处理显示数学公式（`$$...$$` / `\[...\]` → 空或「请看这个公式」），行内 `$x + y$` 剥离 `$` 并将常见符号（`+`, `-`, `=`, `\times`, `\rightarrow`）轻量化处理，避免念出 `backslash frac`；
   - 将 Markdown 链接 `[文字](url)` 保留为 `文字`，去除 `#`、`*`、`>`、列表符号、裸 URL 与 Emoji 干扰字符；
   - 合并多余空白。
2. **流式增量分句器 `StreamingSpeechChunker`**：
   - 输入：持续增长的完整 assistant 文本（`push(fullText: string): string[]`）与结束冲刷（`flush(): string[]`）；
   - 切分规则：
     - 遇到强句末标点（`。！？!?；;\n`）且缓冲区有效字符 ≥ 4 时立即吐出完整句子；
     - 遇到弱停顿标点（`，,、：`）且缓冲区 ≥ 32 字符时提前吐出（显著降低长句首包延迟）；
     - 超过 120 字符强制在最近空格/标点切分，保证单次 TTS 合成稳定可控；
   - 内部记录已消费游标（`consumedOffset`），对流式部分替换保持幂等，不重复朗读已播报前缀。
3. **偏好与类型定义**：
   - `LocalTtsEngine = "kokoro" | "macos-say" | "browser"`
   - `LocalTtsPrefs = { enabled: boolean; autoReadStream: boolean; readBubbles: boolean; engine: LocalTtsEngine; voice: string; rate: number; skipCodeAndMath: boolean }`

### 4.2 服务端本地合成层：`src/server/tts.ts` & `scripts/local-tts-worker.py`
1. **本地常驻 Worker（`scripts/local-tts-worker.py`）**：
   - 通过 `uv run --with kokoro-onnx --with soundfile --with numpy` 启动轻量本机 HTTP/stdio 子进程（仅绑定 `127.0.0.1` 随机空闲端口，不对外暴露）；
   - 启动时懒加载模型到内存（模型权重存放于 `LH_DATA_DIR/tts-models/`，即 `data/tts-models/`，已天然被 `.gitignore` 忽略，不污染仓库）；
   - 提供 `/health`、`/voices`、`/synthesize`（接收 `{ text, voice, rate }` 返回标准 24kHz PCM WAV）；
   - 空闲 15 分钟自动休眠释放内存，下次请求自动毫秒唤醒；Node 进程退出时确保清理子进程（无僵尸进程）。
2. **macOS `say` 零依赖引擎（`src/server/tts.ts` 内置）**：
   - 检测 `process.platform === "darwin"`；
   - 使用 `execFile("/usr/bin/say", ["-v", voice, "-r", String(wpm), "-o", tmpPath, "--data-format=LEI16@22050", text])`（直接用 `--file-format=WAVE` 输出标准 WAV，零 `ffmpeg` 转码开销！），读取后立即删除临时文件；
   - 严格校验 `text.length <= 600`、`voice` 白名单（来自 `say -v "?"` 缓存）防止命令注入。
3. **API 路由**：
   - `app/api/tts/status/route.ts`：`GET` 返回各引擎可用状态、已下载模型与可用音色列表；
   - `app/api/tts/route.ts`：`POST` 接收 `{ text, engine, voice, rate }`，按可用性调用对应本地引擎（若选 `kokoro` 但尚未安装/下载，支持优雅回退到 `macos-say` 并通过响应头 `X-TTS-Engine` 告知前端），返回 `Content-Type: audio/wav`。
   - **可选**：`POST /api/tts/setup` 用于一键在后台下载 Kokoro-82M 权重并汇报进度。

### 4.3 前端播放队列与实时音频口型 Hook：`components/companion/use-local-tts.ts`
1. **预取与串行播放队列**：
   - 维护待播句子列表；当前播放句子 `i` 时，后台并行 `fetch('/api/tts')` 预取句子 `i + 1`（并发上限 1–2），并缓存解码后的 `AudioBuffer`；
   - 队列长度与状态暴露：`isSpeakingAudio`, `queuedCount`, `activeEngine`, `speakText(text)`, `enqueueStreamText(fullText)`, `flushStream()`, `stopAll()`。
2. **60fps 零重渲染口型包络（`audioLevelRef`）**：
   - 播放 `AudioBufferSourceNode` 时串联 `AnalyserNode`（`fftSize = 256`, `smoothingTimeConstant = 0.65`）；
   - 在 RAF 循环中读取 `getFloatTimeDomainData`，计算归一化 RMS 音量 `level ∈ [0, 1]`，直接写入 `audioLevelRef.current`（**绝不调用 `setState`**，保证 60fps 零 React 重渲染！）。
3. **打断与生命周期管理**：
   - 切换会话 `chatId`、用户点击 Stop、提交新问题/答题、或关闭语音开关时，立即 `abort()` 所有在途 `fetch` 请求并 `source.stop()`；
   - 页面不可见或组件卸载时完整释放 `AudioBufferSourceNode`。

### 4.4 伴学老师与会话 UI 集成
1. **`components/companion/layered-canvas.tsx` & `cubism-canvas.tsx`**：
   - 新增可选属性 `audioLevelRef?: React.RefObject<number>`；
   - 当 `audioLevelRef.current > 0.02` 时，**优先使用真实音频音量包络**驱动 `Mouth_Smile` ↔ `Mouth_Open_O` ↔ `Mouth_Open_Happy`（及 Cubism `ParamMouthOpenY`）；未开启 TTS 时无缝回落到现有的流式文字模拟口型，互不影响。
2. **`components/companion/companion-panel.tsx`**：
   - 顶部工具栏新增「语音朗读」按钮（区分：开启自动朗读 / 暂停中 / 正在播报声波动画）；
   - 点击设置小齿轮弹出紧凑菜单：切换引擎（`Kokoro 本地神经女声` / `macOS 系统语音` / `浏览器语音`）、选择音色、调节语速（`0.8x ~ 1.4x`）、勾选「朗读鼓励气泡」以及「一键试听」按钮。
3. **`components/chat.tsx`**：
   - 将流式 `messages` 增量与 `status` 喂给 `useLocalTts`（仅当 `tts.enabled && tts.autoReadStream` 时自动入队）；
   - 在每条 assistant 回复底部操作区新增轻量「朗读 / 停止」图标按钮，方便随时重听任意一段讲解；
   - 用户发送新消息或提交新答案时调用 `tts.stopAll()` 防止声音重叠。

---

## 5. 分步执行顺序（供新窗口机械执行）

1. **步骤 1 — 核心文本清洗与流式分句器**：实现 `src/core/tts.ts`，经 `src/core/index.ts` 导出，编写并跑通 `tests/tts.test.ts`（覆盖 Markdown/代码/LaTeX 清洗、中英文标点流式分句、长句逗号切分、幂等游标）。
2. **步骤 2 — 本地 TTS 服务端与 API**：实现 `src/server/tts.ts`（先打通 macOS `say` 零依赖 WAV 输出 + `scripts/local-tts-worker.py` Kokoro-82M 常驻 Worker）、`app/api/tts/route.ts`、`app/api/tts/status/route.ts`；用 `curl` 实测返回有效 `audio/wav` 且耗时 < 250ms。
3. **步骤 3 — Web Audio 播放队列与 60fps 口型联动**：实现 `components/companion/use-local-tts.ts`，接入 `layered-canvas.tsx` 的 `audioLevelRef` 真实口型驱动。
4. **步骤 4 — CompanionPanel 语音控制与 ChatView 接入**：增加语音开关、音色/语速设置弹窗、单条消息朗读按钮与打断逻辑。
5. **步骤 5 — 全量验收**：
   - `npm run typecheck`、`npm run lint`、`NODE_ENV=test npx tsx --test tests/tts.test.ts tests/companion.test.ts` 全绿；
   - 浏览器实机验证：点击试听 / 朗读历史消息 / 流式对话自动分句播报，确认老师口型随真实人声音量精准开合、点击停止立刻静音、无控制台错误与僵尸子进程。
