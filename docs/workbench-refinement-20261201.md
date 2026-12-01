# 工作台布局与工具轨迹改造

日期：2026-12-01（北京时间）。从 `main` 的 `4e4815a` 建立 `codex/workbench-refinement`，使用独立 worktree `dlow-pet-agent-ui`。原 `codex/macos-electron-validation` 工作区及其未提交改动保留。

## 实现

- 将 60px 图标轨道与会话栏合并为 252px 导航。品牌、三个主导航入口、搜索与项目会话、底部工具按视觉顺序排列，Tab 顺序一致。搜索支持中英文、项目名、空结果与 Cmd/Ctrl+K；删除与归档操作在悬停、键盘聚焦或触屏时出现。
- 60px 标题栏与 44px 工作空间栏合并为 52px 顶栏。项目选择器保留完整键盘操作；项目文件入口进入选择器浮层。个人会话使用短标签。
- 工作画布增加轻微内缩与表面层次。欢迎标题、同一个真实输入组件、建议操作构成一个区域；开始对话后输入组件回到底部，草稿保持。正文、工具轨迹和输入框共用阅读轴。
- 输入框采用圆形发送／停止操作、静态上下文环与百分比。刷新模型和模型设置收进输入框选项；压缩仍由上下文面板及 `/compact` 执行。权限和上传状态继续来自宿主。
- 工具组默认折叠为一行，展开组后每一步的输出仍各自折叠。显示运行／完成／失败数量，已知时显示累计工具耗时。真实输出限制可见高度并允许滚动。旧消息没有工具字段时只呈现原输出，不补造成功状态或耗时。
- 用户消息支持复制及填回输入框编辑，后者不会自动发送。助手支持复制与时间。没有添加宿主不支持的重新生成或分支操作。
- 打开侧面板时，1280px 以下窗口暂时收起会话导航，常规桌面分栏给正文留出至少 400px；窄屏侧面板覆盖内容。关闭后恢复导航并保留草稿。
- 设置页沿用同一画布、控件及字号层级。现有黑白／蓝色、浅色／深色、字体和字号偏好均保留，不增加主题或重置偏好。中文和英文同步；系统减少动态效果设置继续生效。

## 数据与边界

`ChatMessage.tool` 是可选字段，包含调用 ID、所属运行、工具名、开始／结束时间、Pi 报告的耗时及状态。Runtime 在工具开始时建立一条记录，结果到达后更新同一条，持久化到原有 transcript；host 继续只提供投影，UI 不接管 SQLite、凭据或执行。

耗时优先使用 Pi 的单调时钟报告，缺失时使用真实起止时间。组级时间标注为累计工具执行时间，不能理解为并行任务的墙钟耗时。调用 ID 在运行内查找最新记录，防止提供方复用 ID 时覆盖历史；未结束记录在中断时保留输出并标记中断，不补结束时间。UI 同时依据宿主运行状态，避免崩溃后的记录一直显示运行中。

大部分改造位于产品样式及 React 组件。移除了旧的工作台覆盖块，主题集中到 `theme.css`，导航和工作台分别使用组件样式。Vendor 只增加发送／停止／编辑区的语义 class、宿主管理附件图标、发送标签包装，以及状态槽的位置，未更换编辑器、草稿和发送逻辑。

## 验证

- `bun run typecheck`：UI、Electron、runtime、capabilities 通过。
- 完整行为测试：51 项通过、0 失败、519 assertions；包括工具 ID 复用、运行中断、侧栏、模型管理、浏览器、临时聊天及完整工作空间 UI。日志为 `.local/tests-final.log`。
- Electron host 测试：14 项通过，包含真实 Pi 工具调用只生成一条历史记录，以及宿主重启后元数据保持。
- 原生开发版 smoke：通过实际 Electron 窗口、沙箱 preload、IPC 边界、SQLite 提醒、Pi → Office 真实产物、流取消、真实 PTY、浏览器权限、隔离网页及侧栏标签保留。
- 新增 UI 回归覆盖四个配色／明暗组合、双层工具折叠、运行／失败／中断／旧记录、复制／编辑、搜索、项目切换、草稿、1180px 侧栏联动和 390px 窄窗口。所有界面测试使用明确隔离夹具，未调用真实付费模型或读取用户凭据。
- 现有完整工作空间回归继续验证 Markdown、文件编辑、模型切换、附件、归档、字号和字体偏好、四种主题的文字及表单对比度、多窗口偏好同步与键盘操作。

原布局断言随设计更新为 252px 导航、项目起点 `<220px`、项目列表高度 `>640px`、3 个主导航与 4 个工具按钮。上下文由空白图标改为明确的 `—`，模型刷新从选项菜单触发，取消后通过停止按钮消失检查空闲状态。行为断言继续保留。

本机原生构建沿用原验证工作区的两项修复：包内 PTY helper 的可执行权限，以及修改 Electron fuses 后重新做 macOS ad-hoc 签名并校验；打包 staging 在结束后清理。这些文件复制进新 worktree，没有改写原验证工作区。

截图位于 `.local/screenshots/refined-*.png`，包括欢迎、对话折叠／展开、侧面板、设置、运行及失败状态、移动布局。它们是实际产品组件的隔离夹具截图，不能当作真实模型任务执行凭证。

## 原生构建产物

以下为首版历史构建记录。同名安装包已在后续控件优化中重新构建，当前产物与校验值见 [控件优化记录](controls-refinement-20261201.md)。

`bun run desktop:preview` 已完成 macOS arm64 DMG／ZIP 生产构建；构建末尾的 `codesign --verify --deep --strict` 通过。`hdiutil verify` 验证 DMG 完整性通过。

已把完整 `.app` 复制到仓库外，运行 `bun scripts/smoke-electron.ts --packaged ...`，所有原生 smoke 检查通过，未依赖仓库的 node_modules。日志为 `.local/release-build.log`、`.local/packaged-smoke.log`、`.local/dmg-verify.log`。

- 本机环境：macOS 26.5.1、arm64、Bun 1.3.13、Node 22.22.0、Electron 44.7.0。
- 应用：`apps/desktop/release/mac-arm64/DLOWAPI Electron Preview.app`。
- DMG：`apps/desktop/release/DLOWAPI Electron Preview-0.4.0-mac-arm64.dmg`，约 365 MiB。
- DMG SHA-256：`121d22866d2c3b3eedf9bf057dadeec4c3bfac68edbecf97d8c9b3b4f1fb0726`。
- ZIP：`apps/desktop/release/DLOWAPI Electron Preview-0.4.0-mac-arm64.zip`，约 355 MiB。
- ZIP SHA-256：`3d99086620bc2d7294bca72ca5d78047ac03b89af4d2c4771f8af8f88d36a19f`。

首次交付时没有替换 `/Applications` 中的旧包。随后已按用户要求从本 worktree 启动预览；后续控件优化继续重建并重启此预览。包沿用现有 Electron 预览数据目录，未读取或迁移用户模型密钥。

## 平台范围

本轮在 macOS / Apple Silicon 本机验证。Windows 和 Intel Mac 未在本轮重测；没有将共享 UI 实现视为这些平台已验证。预览包使用 ad-hoc 签名，不代表 Developer ID、公证或正式发布。没有发布 GitHub Release，也没有替换正在运行的已安装预览应用。
