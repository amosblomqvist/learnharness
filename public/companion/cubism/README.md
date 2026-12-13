# Live2D Cubism Web SDK Model Slot (`.model3.json` / `.moc3`)

LearnHarness 已内置完整的 **PixiJS v7 + `pixi-live2d-display-lipsyncpatch` (Cubism 4/5)** 真 WebGL 渲染引擎。

将你在 **Live2D Cubism Editor 4/5** 导出的运行时模型包以及官方 `live2dcubismcore.min.js` 放入此目录，即可在伴学面板或「特写互动模式」中一键切换为 **Cubism 原生 `.moc3` 引擎**：

```text
public/companion/cubism/
├── live2dcubismcore.min.js   # 从 Live2D Cubism SDK for Web 获取的 Core 运行时（受官方协议限制不随开源仓库分发）
├── model.model3.json         # 主模型入口（或在伴学面板中输入自定义 .model3.json 路径）
├── model.moc3                # 编译后的 Live2D 模型二进制
├── model.physics3.json       # （可选）头发与衣物物理配置
├── model.2048/               # 纹理图集目录
└── expressions/              # （可选）.exp3.json 表情文件（neutral / happy / thinking / encourage / confident / surprised / explain / shy / bliss / pout）
```

> 启用后会自动接管全部视线追踪、Web Audio 实时 `ParamMouthOpenY` 口型同步、表情切换与 HitArea 分区摸头/互动（与内置 WebGL 2.5D 柔体引擎共享同一套学习羁绊与预渲染语音系统）。未放入 `.moc3` 或 Core 时默认使用内置 **44 层 WebGL 2.5D 网格变形与柔体物理引擎**。
