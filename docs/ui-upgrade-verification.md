# 桌面 UI 升级与会话归档验证记录

日期：2026-11-29（北京时间）。平台：本机 Apple Silicon Mac。

## 实现范围

- 桌面 `app.tsx` 使用完整 Pi `ChatInput`，接通实际宿主的发送、取消、模型和推理设置、附件、输入历史、压缩以及按会话保存的草稿。项目补全调用已实现的 `workspace_action/workspace_index`，没有用空列表替代真实文件索引。
- 支持 `/settings`、`/model`、`/workspace`、`/new`、`/compact`。新建继承当前工作空间；失败重试保留草稿和同一提交的 request ID。附件改变后生成新的提交 ID，上传和模型切换期间禁止并发提交。
- 统一桌面与 Pi 组件的蓝色亮暗 tokens；正文和输入 14px，侧栏会话 13px，辅助文字至少 11px。外观页复用 Pi `useTheme`，可跟随系统或固定浅色、深色，代码高亮同步。
- 导航分为常用页面、按项目分组的会话、底部辅助工具；压缩重复标题和路径展示，用户气泡靠右，助手回复透明背景。修正上游暗色 `--assistant-bg` 造成的黑色底块。
- 新增会话归档与恢复。归档信息由 Rust 写入 SQLite 的独立目录表，消息、文件与项目绑定保留；归档当前会话自动切换，全部归档时创建同项目新会话。运行中的目标会话禁止归档。归档列表只读取摘要信息，不加载全部归档对话内容。
- 独立 Pi Web 应用冻结、代码保留；桌面继续复用固定 commit 的组件。桌宠及小聊天的展开按钮打开原生工作台，旧网页入口收进桌面右上角更多选项。
- 应用图标、托盘和品牌位置复用已有 DLOWAPI 蓝绿标志，白熊保留为桌宠和角色头像。原图为相邻 New API 项目的 `web/default/public/logo.png`；已生成 macOS/Windows 桌面所需图标。
- 直接粘贴 PNG/JPEG/WebP 图片，展示缩略图和原图预览；允许无文字提交。宿主验证文件格式、大小、会话归属和导入后完整性；Runtime 以真实 `ImageContent` 传给视觉模型，独立于 Office 开关。视觉输入关闭时拒绝发送，不假装识图。

## 验证证据

| 检查                | 结果与范围                                                                                                                                                                         |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun run typecheck` | 桌面、Agent 适配层和能力包通过                                                                                                                                                     |
| 图片剪贴板与附件    | 浏览器真实 `paste` 处理链使用明确的 `ClipboardEvent/DataTransfer` 夹具，验证图片命名、字节、缩略图、可解码原图预览、图片随消息提交和仅图片发送；未覆盖系统剪贴板组合键             |
| 视觉请求协议        | 编译 Runtime 实际读取宿主协议夹具的图片，Chat Completions `image_url` 与 Responses `input_image` 包含预期 PNG 数据；关闭 Office 仍可使用，后续上下文保留；关闭视觉时不发起模型请求 |
| Rust 文件库         | PNG/JPEG/WebP 格式检查、图片读取及跨会话拒绝通过                                                                                                                                   |
| 生产 UI 行为回归    | 模型/推理保存，真实项目 `@文件`，附件解码与会话绑定，发送、取消、输入历史、失败恢复和幂等重试，命令压缩，分会话草稿通过                                                            |
| 工作空间与文档      | 临时真实项目上的文件保存、外部冲突、延迟旧响应隔离、Git 差异；桌面 Markdown 标题、列表、粗体、代码、表格、链接通过                                                                 |
| 会话归档 UI         | 归档后移出侧栏，列表显示原名和项目；恢复原会话、项目及未发送草稿通过；运行态归档按钮禁用                                                                                           |
| 原生持久化          | Rust 测试实际重开 SQLite，验证归档保留、幂等、未知 ID 回滚、最后一个会话自动补位、恢复项目绑定、后台归档不改变当前会话                                                             |
| 视觉与布局          | 亮暗主题正文/输入字号、侧栏字号、主要 tokens、透明助手背景；420×720 小聊天与 390×844 窄屏没有页面横向溢出；中文代码复制控件通过                                                    |

UI 使用真实生产资源和编译 Runtime；模型设置、文件选择、发送/取消回执及归档目录使用明确的宿主协议夹具。项目读写、搜索和 Git 使用临时真实文件。SQLite 归档持久化由独立 Rust 测试覆盖，不能把浏览器夹具当作原生宿主全流程验收。本轮未使用真实模型密钥或调用真实模型。

本地检查日志：`.local/typecheck-ui-upgrade.log`、`tests-ui-upgrade.log`、`tests-ui-upgrade-all.log`、`rust-ui-upgrade.log`、`build-ui-upgrade.log`。截图位于 `.local/screenshots/`：`workspace-groups-desktop.png`、`ui-upgrade-dark.png`、`ui-upgrade-archives.png`、`ui-upgrade-panel.png`、`ui-upgrade-mobile.png`、`ui-upgrade-mobile-chat.png`、`ui-upgrade-welcome.png`、`ui-upgrade-image-paste.png`。日志与截图位于忽略目录，不随源码提交。

## 构建与运行

最终 `bun run typecheck`、20 项 Bun 行为测试、14 项 Rust 测试和 `bun run desktop:preview` 均通过。macOS Preview 包约 780.22 MiB，属于包体大小，不是运行内存。本机应用标识为 `com.dlow.pet-agent.preview`，包路径为 `apps/desktop/src-tauri/target/release/bundle/macos/Dlow Pet Preview.app`。

已通过 `open ... --args --workbench` 启动最终 Preview，并核对运行进程。启动前后只读核对用户数据库：4 段对话、1 个工作空间保留，没有运行中任务；没有修改模型密钥或调用钥匙串读取。包内 Runtime 哈希与测试版本一致，包内品牌图与已有 DLOWAPI 源图一致，结果记录在 `.local/ui-upgrade-package-check.json`。这属于打包与启动检查，不能替代用户实机剪贴板、真实视觉模型和完整原生 GUI 验收。

Vite 仍有大 chunk 提示；尚未完成 Windows/Intel、无开发环境机器或签名发行验收。本轮不新增永久删除、会话搜索、分支恢复、插件/MCP 管理或原生 Computer Use。

## DLOWAPI 品牌与工作台默认入口（2026-11-29）

- 展示名暂用 DLOWAPI；应用图标、聊天欢迎区、助手头像、概览和系统提示词统一品牌，不再使用小熊角色。外观页移除皮肤与宠物大小，保留明暗主题、跟随系统和减少动画。
- 原生启动、重复启动与 macOS Dock 重开进入工作台；托盘只保留打开与退出。到期提醒继续发系统通知和状态事件，不显示宠物窗口。旧宠物代码及素材保留，正常入口关闭。
- 应用标识、SQLite、会话路径及凭据服务名保持兼容。预览包展示名为 `DLOWAPI Preview.app`，继续使用 `com.dlow.pet-agent.preview` 数据目录。
- `bun run typecheck` 通过；全套 Bun 行为测试 20 通过；Rust release 单元测试 14 通过。品牌更新后额外回归界面与 Office 现有行为。模型协议使用隔离夹具，未调用用户真实模型或读取密钥。
- 内置 UI 回归检查欢迎页、输入提示、主题页不出现宠物元素，并截取概览、欢迎页与外观页。截图在忽略的 `.local/screenshots/` 中。
- macOS 原生预览包构建成功（780.22 MiB 磁盘体积）；包内 `runtime.mjs` 与本轮验证资源逐字节一致，模型身份为 DLOWAPI。已退出旧预览并在不传 `--workbench` 的情况下启动新版；CoreGraphics 实际可见窗口只有 `DLOWAPI · 工作台`，无 260×420 桌宠窗口。重复启动后仍只有工作台可见。
- 同一应用标识下只读核对原有 4 个会话、1 个工作空间仍保留，无运行中任务。未读取对话正文或凭据。额外界面/Office 回归 5 项通过；系统通知到期及 Dock 重开尚未单独触发端到端验收。

## 白底应用图标（2026-11-29）

- 新增 `assets/app-icon.svg`，嵌入现有蓝绿品牌图，增加纯白圆角底板和透明外角；通过 Tauri icon 生成桌面 PNG、ICNS、ICO。网页品牌图保持原素材。
- 本机验证：类型检查通过；15 个 PNG、10 个 ICNS 表示及 ICO 各尺寸的白底像素检查通过；`bun run desktop:preview` 原生 release 构建成功，包内 ICNS 与生成资源逐字节一致。
- 全套 Bun 行为测试 19 通过、1 失败：`tests/workspace-ui-check.ts:599` 仍要求正文 15px，当前实际为 14px；本次未修改字号或该断言。日志在 `/tmp/dlow-icon-{typecheck,tests,build}.log`。
- 未重启用户当前运行的应用，未验收更新后的实际 Dock 显示；Windows/Intel Mac 仍未实机构建验收。
