# LearnHarness 伴学老师 — Live2D Cubism 分层工程

本目录包含可直接导入 **Live2D Cubism Editor 5.x** 的标准多图层 `.psd` 工程、36 张全画布坐标对齐（`2048×2048`）的透明分层 PNG、7 种情绪/手势预设规范与合成验收图。

## 目录结构

| 路径 | 说明 |
| :--- | :--- |
| `teacher_companion.psd` | 标准 `2048×2048` RGB 8-bit 多图层 PSD（7 大文件夹组 / 36 图层，带精准边界框与初始显隐状态） |
| `master/master_bust.png` | 锁定的 `2048×2048` 透明底高清半身母版 |
| `master/preview_composite.png` | 从 36 层 PSD 默认可见图层直接叠合的验证图 |
| `layers/01_Gesture_Overlays/` ~ `07_Hair_Back/` | 按组导出的全部 36 张 `2048×2048` 全画布对齐透明 PNG（可直接供 Web 2D 动态引擎复用） |
| `expressions/expressions.json` | 7 种伴学情绪对应的图层开关与 Live2D Cubism 参数映射表 |
| `expressions/preview_grid.png` | 7 种情绪 + 4 组手势的实际图层叠合九宫格验收图 |
| `cubism-spec.json` | Cubism 剪贴蒙版（Clipping）、变形器层级（Deformer）、物理摆动与姿态切换规范 |
| `scripts/build_psd.py` | 可复现的抠图去溢色、分层切分与原生 PSD 打包脚本 |

---

## 导入 Live2D Cubism Editor 导出 `.moc3` 步骤

1. **导入 PSD**
   - 打开 **Live2D Cubism Editor**（Free 版即可满足基础绑定，Pro 版支持更复杂物理与表情导出）。
   - 直接将 `teacher_companion.psd` 拖入 Cubism Editor 画布窗口，会自动识别全部 **7 个图层分组与 36 个 ArtMesh**。
2. **一键自动生成网格**
   - `Cmd+A` 全选所有 ArtMesh → 点击工具栏 **自动生成网格（Auto-Generate Mesh）**，选择「标准（Standard）」；对 `Hair_Bangs`、`Hair_Side_L/R`、`Hair_Back`、`Eye_Lash_L/R`、`Mouth_*` 建议单独选「高密度（Heavy）」。
3. **设置 3 组关键剪贴蒙版（Clipping ID）**（详见 `cubism-spec.json`）
   - 选中 `Eye_Iris_L` → 在「检查器 → 剪贴 ID」填入 `Eye_White_L` 的 ArtMesh ID；
   - 选中 `Eye_Iris_R` → 剪贴 ID 填入 `Eye_White_R` 的 ArtMesh ID；
   - 选中 `Blush` → 剪贴 ID 填入 `Face_Base` 的 ArtMesh ID。
4. **快速套用模板绑定（最快 5 分钟出可动模型）**
   - 菜单栏 **建模 → 模板 → 应用模板（Apply Template）**，选择官方内置的半身女性立绘模板，将头部、眼睛、眉毛、嘴巴、前发/侧发/后发、身体与双臂对应映射；
   - 也可按 `cubism-spec.json` 中的 `deformerHierarchy` 手动建立 `Deformer_Head_XYZ` / `Deformer_Glasses` / `Deformer_Hair_*` / `Deformer_Arm_R`。
5. **配置 4 组手臂手势切换（Pose Switching）**
   - 在 `01_Gesture_Overlays` 与 `06_Body/Arm_R` 之间设置互斥姿态组（`ParamArmPose` 0~4 分别对应：`Arm_R` 自然垂放、`Hand_Chin` 托腮、`Hand_Cheek` 抚脸、`Hand_Glasses` 推眼镜、`Hand_Point` 指点讲解），或导出为 7 个 `.exp3.json` 表情文件（参数见 `expressions/expressions.json`）。
6. **配置头发物理与呼吸**
   - 打开 **物理运算与场景混合设定（Physics Settings）**，按 `cubism-spec.json` 中 `physicsGroups` 挂接前发/侧发/后发三级钟摆。
7. **导出 Web SDK 模型包**
   - 菜单栏 **文件 → 导出嵌入式文件 → 导出为 moc3 文件（Export for Runtime）**，勾选导出 `model3.json`、`physics3.json`、`pose3.json`、`exp3.json` 与 `2048×2048` 纹理图集，即可无缝接入 Web 端 `pixi-live2d-display` / Live2D Cubism SDK！
