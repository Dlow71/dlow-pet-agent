# 设置页可读性与外观偏好

日期：2026-11-29（北京时间）。本机平台：Apple Silicon macOS。

## 已实现

- 参考用户提供的 Codex 设置页截图，使用居中内容列、分区标题、分隔行与统一控件，替换设置页原先的大卡片。保留原有模型连接、凭据、语言、工具与运行时操作。
- 修复模型参数下拉框写死白色背景的问题；统一输入框、下拉框、占位文字、焦点与开关样式。默认界面文字与聊天字号为 15 px，常规辅助文字为 13 px，并随界面字号缩放。
- 默认使用黑白配色，保留蓝色选择。两种配色均支持浅色、深色与跟随系统；代码高亮同步主题。
- 外观页新增系统／衬线／等宽字体、界面字号 13–18 px、聊天字号 13–24 px、实时预览与重置。聊天正文和输入框共享聊天字号，代码保留等宽字体。
- 配色与字体作为纯显示偏好保存在 `dlow-appearance-v1`，跨工作台窗口同步。模型、凭据、权限和提醒仍通过原有宿主接口；显示偏好不包含密钥或模型配置。无效显示配置回退到默认值；存储失败显示“临时应用”而不是报告保存成功。
- Pi 组件新增 `syncChatFontSize` 入口，避免聊天输入框初始化覆盖桌面字号，并在字号改变时重算草稿高度。减少动画设置同时作用于桌面样式与主题切换。
- 新增控件与说明均提供中文和英文。

## 本地验证

- `bun run typecheck`：桌面、运行时适配层与能力包通过。
- `bun test packages tests`：20 项行为测试通过。UI 使用实际生产构建、内置 Node 与 Chromium；宿主交互使用明确的协议夹具，未读取用户密钥或调用真实模型。
- UI 验证黑白／蓝色 × 浅色／深色四种组合：标签、说明、输入内容和主按钮的文字对比度至少 4.5:1，输入控件边框至少 3:1。下拉框高度至少 42 px。
- UI 验证实际字号与字体、代码字体隔离、重载恢复、跨窗口同步、重置、无效配置回退、存储失败提示，以及 390 px 窗口下最大字号的设置／外观页无内部横向溢出。既有会话、文件、模型设置、发送取消、归档和附件回归继续通过。
- 中文设置页、模型参数区与外观页截图已生成。截图和日志保存在忽略的 `.local/` 目录。

`cargo test --release --lib --manifest-path apps/desktop/src-tauri/Cargo.toml` 单独执行通过，14 项测试覆盖原生 SQLite、归档、提醒、凭据和文件边界。额外执行完整 `cargo test --release` 时，单元测试通过，但文档测试阶段出现 `rustdoc E0463`，找不到 `tauri` 及部分插件 crate；该文档测试不计为通过，原始错误保留在日志中。

`bun run desktop:preview` 原生 release 构建成功，输出 `apps/desktop/src-tauri/target/release/bundle/macos/DLOWAPI Preview.app`（780.02 MiB 磁盘体积）。包内 199 个 Web 文件与本轮验证资源逐字节一致，Runtime 文件也一致，结果记录在 `.local/readability-package-check.json`。

已确认旧预览处于休眠状态后正常退出，再启动最终预览包。在原生 WebKit 窗口实际检查了中文设置页的分隔行、输入框和深色下拉框，以及外观页的黑白配色、字体选择、预览、开关和字号滑块。实际操作使界面字号从 15 变为 16 px，再通过重置恢复 15 px；最终应用停留在外观页，黑白配色、系统字体和跟随系统主题。原有侧栏 4 个会话和 1 个项目仍可见，没有修改模型配置、读取密钥或发送模型请求。

原生窗口检查只覆盖本机布局、显示和上述交互；四种配色的量化对比度、最大字号窄屏、跨窗口和重载持久化由生产 Chromium UI 测试覆盖，不能将二者混作所有原生平台的端到端验收。

## 未验证范围

- Windows、Intel macOS、Linux 与无开发环境机器尚未进行本轮验证。
- 未进行真实模型调用、系统剪贴板和签名发行验收。沿用现有 Vite 大 chunk 提示。

## 验证产物

- `.local/typecheck-readability.log`
- `.local/tests-readability-all.log`
- `.local/rust-readability.log`
- `.local/rust-readability-lib.log`
- `.local/build-readability-native.log`
- `.local/readability-package-check.json`
- `.local/screenshots/readability-*.png`
