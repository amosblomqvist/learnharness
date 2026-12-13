# Live2D Cubism Web SDK Model Slot (`.model3.json` / `.moc3`)

将你在 **Live2D Cubism Editor 5.3** 导出的运行时模型文件直接放入此目录，即可在 LearnHarness 伴学面板顶部一键切换为 **Cubism 原生引擎**：

```text
public/companion/cubism/
├── live2dcubismcore.min.js   # 从 Live2D Cubism SDK for Web 获取的 Core 运行时
├── model.model3.json         # 主模型入口（或在伴学面板中输入自定义 .model3.json 路径）
├── model.moc3                # 编译后的 Live2D 模型二进制
├── model.physics3.json       # （可选）头发与衣物物理配置
├── model.2048/               # 纹理图集目录
└── expressions/              # （可选）.exp3.json 表情文件（neutral / happy / thinking / encourage / confident / surprised / explain）
```

> 放好文件后，刷新页面并在伴学面板右上角点击引擎切换图标（`Cubism`）即可无缝接管全部答题反馈、流式口型同步与鼠标视线追踪；未放入 `.moc3` 时默认自动使用内置 36 层开源动态引擎。
