# Waven

by DlowAPI

本地优先的桌面 AI 工作台。启动直接进入工作台，支持对话、项目编程、文件处理和浏览器工具。v0.7.0 使用 Electron + TypeScript 宿主，复用 React 界面和独立 Node / Pi Agent Runtime。提醒由宿主独立调度，模型与工具浏览器按需运行。桌宠默认隐藏，Pi Web 独立入口已隔离，桌面客户端继续复用其成熟组件。

独立于 New API 仓库。DlowAPI / New API 通过兼容 API 接入，不随客户端运行或分发其服务端。

已完成内容、当前实现边界和后续待办的详细汇总见 [项目进展与后续计划](PROJECT_STATUS.md)。

## 分支说明

自 2026-12-01 起，`main` 为默认主分支，采用 Electron + TypeScript 宿主，包含原 `codex/ui-refresh` 的侧栏标签与完全访问浏览器权限修复。后续开发默认从 `main` 创建分支。

| 分支 | 技术栈与用途 |
| --- | --- |
| `main` | 当前产品主线：Electron、React、独立 Node / Pi Runtime；日常开发与构建以此为准。 |
| `codex/waven-sunlit`、`codex/waven-daylight` | 已整合到主线的界面迭代，保留晴日海湾和可选的日夜海浪背景。 |
| `codex/waven-launch`、`codex/waven-release-060` | 已整合到主线的浏览器工作流及 0.6.0 构建与发布工具。 |
| `codex/universal-account-key`、`codex/waven-keychain`、`codex/ssh-setup`、`codex/unified-titlebar` | 本地待提交的账号、凭据恢复、开发脚本与发布文档已通过快照纳入主线。 |
| `codex/ui-refresh` | 本轮 Electron 界面和权限修复分支，其成果已纳入 `main`，保留作阶段参考。 |
| `codex/electron-migration` | Electron 初次迁移完成时的基线，不含后续标签与浏览器授权修复。 |
| `codex/tauri-preserved-20261201` | 迁移前完整 Tauri 2 / Rust 版本的保留分支，用于旧版对照与维护。 |
| `codex/windows-macos` | 更早的 Tauri 跨平台开发分支，属于历史开发线，不代表当前产品版本。 |
| `archive/pi-web-before-model-management-20261201` | 模型管理改造前的 Pi Web 历史快照，仅供追溯。 |

历史分支不自动同步主线修复；不要将旧 Tauri 的构建、发布或更新配置直接用于 Electron 主线。

## v0.7.0 文档工作台

在新对话中选择「文档」，或从项目、附件和生成文件里打开文档。[文档工作台使用指南](docs/office-studio.md) 包含操作示例、权限范围和兼容性说明。

- **处理返稿**　将 Word 批注、回复、历史修订和 PDF 圈画对照原文。可在原批注下写回复，也可以让 Pi 按批注定位修改，在新副本中核对改动。
- **准备论文**　按章阅读，关联引用与图表，选择自己的段落作措辞参考。可对照样稿调整格式，检查交稿问题，导出带修订标记的副本。
- **做答辩**　从 Word 选图表，或用 Excel 选区制作可编辑的表格和图表。预览投影片，在备注里保留出处，再导出 PPTX。
- **保护原稿**　编辑默认使用工作副本。写回前会检查外部改动和可检测的占用状态。遇到冲突可以另存。对话中的文档工具输出新文件。

## v0.6.0 交互与接入

- 输入框下方并排放置工作空间和权限入口。默认使用晴日海湾背景，外观设置还可选择日光海浪、浮光、蔚蓝浅滩、浅海晨光、纯色和自定义图片。选择日光海浪后，深色主题自动使用月光版本。
- 模型菜单默认搜索所有可用连接，最近成功选择的三个模型排在前面。可按供应商筛选，手动配置了多组密钥时还能按组筛选。相同的模型名仍对应各自的连接与参数。
- 输入框只展示当前模型名。推理强度使用单独入口，拖动时连续预览，松开时保存最接近的有效档位。DLOWAPI 万能密钥由服务端按请求路由，实际使用的分组可在网站用量记录中查询。

## 历史功能记录

**统一窗口顶栏**：48px 共用窗口栏、原生按钮中线校准、窗口级侧栏开关与按需会话资源入口；外观、设置和引擎详情收进更多工具。见 [实现与原生验证](docs/unified-titlebar-20261203.md)。

**2026-12-03 侧栏与背景**：主导航收敛为对话/创作，最近会话支持按目录分组，项目文件与附件入口位于会话顶部。背景在对话中保持显示，外观设置提供可保存的 0–100% 背景不透明度。见 [行为与验证范围](docs/sidebar-backdrop-20261203.md)。

**2026-12-03 提示缓存更新**：当前 Mac 工作分支已合并远程 `main` 的 `f020efa`，保留本地账号与分组功能、macOS 兼容修复。类型检查、109 项功能/UI 测试、25 项宿主测试、原生 arm64 `.app` 构建与仓库外应用验证通过；生产缓存命中率尚未实测。详见 [本轮同步与验证](docs/remote-sync-verification-20261203.md)。

**供应商与分组**：模型服务按“供应商 → 分组 → 模型”管理，同一供应商的多个密钥或账号分组集中显示，各组保留独立权限、密钥和模型参数；聊天中可按供应商、分组筛选后选择具体模型。旧配置保留路由与凭据，详见 [实现与验证](docs/provider-groups-20261202.md)。Token 统计当前仅 [调研与规划](docs/token-statistics-plan-20261202.md)。

**2026-12-02 Mac 同步验证**：`origin/main` 的 `93cb1fc` 加本地兼容修复已通过 96 项功能/UI 测试、19 项宿主测试，以及原生 arm64 `.app` 构建、签名校验和仓库外完整应用/Runtime 验证。环境、实际产物与未验证范围见 [远程同步与 macOS 验证](docs/remote-sync-verification-20261202.md)。下文 M4/M5 的 Windows 验收记录保留其原始轮次范围。

**2026-12-02 M5 更新**：新增 `/council`（别名 `/contemplate`）三阶段专家团，支持多模型或单模型多角色、只读实证、交叉辩论、首席裁决及实时进度。多供应商只在实际调用时加载凭据，真实模型密钥留在 Host。

“提醒 → 定时自动任务”提供每日/单次任务、夜间复盘与立即试跑。前台忙时排队，休眠错过的每日执行最多合并补偿一次；应用需保持运行。夜间复盘只接收 Host 提供的脱敏摘要，生成技能默认关闭、待审阅签收；`/learn` 支持审阅并编辑当前对话经验。

广场新增“AI 现场造插件”：`/forge-plugin` 使用正常工具生成零依赖 Pi Package，安装前始终逐次人工审批（含 full 模式），校验后安装并在回合结束自动热加载。离线精选现有 `dlow-plan-mode`、`dlow-git-checkpoint`、`dlow-expert-panel`、`dlow-skill-learner`、`dlow-plugin-forge` 共 5 包；3 个社区推荐需联网安装。

M5 的本机 Windows x64 类型检查、行为测试、原生窗口烟测、NSIS 构建及仓库外成品验证见 [M5 超级进化联合交付报告](docs/milestones/m5-final-report.md)。测试使用本地 HTTP/SSE 模拟模型响应，实际运行 Pi、文件/命令、SQLite、安装/重载和 stdio MCP；不等同生产付费模型的输出质量验收。macOS/Linux、其他架构、系统级安装/升级及正式签名未在本轮验证。

**2026-12-02 Pi SDK 平台更新（M4）**：`feat/pi-sdk-platform` 使用完整 Pi SDK **1.6.1**，支持通用扩展弹窗/Widget/状态栏/通知、Slash Commands、Steer/FollowUp、原生 MCP / Tool Search / Codemode。插件广场可离线安装随包的 `dlow-plan-mode` 和 `dlow-git-checkpoint`，也可在线检索 npm `pi-package`；安装校验 Tarball SHA，禁止生命周期脚本。没有 npm/git 也能安装自包含包；Git 快照的实际使用需要 Git，非 Git 目录仍可正常编辑和执行命令。外部依赖包需要本机 Bun/npm 或预打包版本。

历史消息提供“从此处分叉”，工具卡片显示编码、Office/浏览器/Canvas、MCP 服务来源、Codemode 脚本、协作助手和扩展来源。顶部“引擎与安全”展示实际 SDK 版本、已加载扩展、MCP 连接和工具数量；Host Model Proxy 在宿主注入模型密钥，Runtime 仅持临时代理令牌。没有加载时显示“尚未加载”，可主动刷新。

M4 的本机 Windows x64 验证、审计修复、最终安装包摘要和未验证边界见 [M4 终验与竞赛准备总报告](docs/milestones/m4-final-report.md)。本轮未在 macOS/Linux、其他架构或干净 Windows 虚拟机上复验；未做正式签名、公证、生产发布或自动升级。

Tauri 版本保存在 `codex/tauri-preserved-20261201`，迁移在 `codex/electron-migration` 分支完成。Windows x64 已构建并验证 NSIS 安装包；macOS Apple Silicon 已在本机完成 DMG / ZIP 构建、签名完整性检查、仓库外及实际安装目录的原生测试，覆盖真实窗口、Pi 工具链、Word 生成与预览、取消、PTY 终端、提醒、网页隔离和重启持久化。见 [Electron 迁移与验收](docs/electron-migration.md) 和 [Mac 本机验证](docs/macos-electron-verification.md)。

预览版使用独立数据目录，不自动导入旧数据或密钥。当前通过重新下载安装包升级；旧 Tauri 更新清单不能用于 Electron。下面列出继承的产品功能，历史平台验证不能替代本轮验证。

- **编程与工作空间**：系统文件夹选择器添加项目，左栏按工作空间折叠展示多个对话；新建时可选项目，对话顶部显示并可切换归属。复用 Pi Coding Agent 的 `read / write / edit / ls / grep / find`，无需安装 Pi CLI、rg 或 fd。可浏览目录、编辑文本文件、检查外部修改冲突、查看 Git 变更及差异。独立开启本机命令后可运行测试、构建与 Git，显示实时输出并支持取消。
- **模型与长任务**：管理多个供应商与模型，DLOWAPI 快捷预填，支持自定义地址、独立密钥和 OpenAI Chat Completions / Responses / Anthropic Messages。每个模型可配置支持的推理档位、上下文、输出长度、温度与视觉能力；渐变滑块自动适应档位数量。编码任务预算为 100 轮 / 200 次工具 / 30 分钟；复用 Pi 摘要能力自动或手动压缩请求上下文，完整对话仍保存在本地。
- **侧边工作区**：真实 PTY 终端（Windows ConPTY / macOS PTY）、当前对话侧栏和受控浏览器实时预览。终端由用户输入命令，切换对话不会改变其最初项目目录；关闭侧栏结束终端。网页预览使用 Electron 的隔离 WebContentsView；自动化工具继续使用固定 Playwright / Chrome for Testing，因此安装包包含两套浏览器运行组件。
- **协作助手**：复用 Pi Agent，可并行委派最多 3 个独立只读分析任务，父任务停止会一并取消。子代理不继承整段对话、写入或命令权限；结果由主代理核验，使用额外模型额度。设置中可关闭。
- **技能工作流**：所有对话统一由 Pi Agent 执行。直接发送技能链接或名称，Pi 可通过现有文件与命令工具查找、下载、准备依赖，并在当前任务中重新发现和使用技能。设置 → 技能统一管理内置、自动发现和手动导入的技能，支持自动匹配、仅手动、停用、查看指令、刷新和移除恢复；仍可用 `/skill:名称 具体任务` 手动调用。脚本由现有命令工具执行，实际依赖与安装结果以执行反馈为准。见 [技能验证与范围](docs/skills-verification.md)。

- **[文档工作台](docs/office-studio.md)** 支持在项目文件、会话附件和产物中打开 DOCX、XLSX、PPTX 和 PDF。可查看 Word 批注、回复和修订，核对 PDF 圈画，将老师的返稿与论文初稿关联，逐条审阅并导出 Word 修订稿。还可核对编号引文、检索项目资料、保存研究笔记，选取文风样本，按选段制作可编辑答辩 PPT。制作时可预览版式、选用论文原图和表格、从 Excel 选区或粘贴的数据制作原生图表，逐页核对来源和讲稿。对话可按需读取论文大纲、生成带目录的 Word 和多工作表 Excel、复算公式、把原生图表和备注写入演示稿。修改后的新文件可以和原件逐处对比。自动保存写入本机副本，项目文件经确认后才可写回。
- **专用浏览器**：随包内置固定 Playwright / Chrome for Testing 运行包，支持访问网页、读取内容、填写输入框、点击和滚动。使用独立浏览会话，不接管用户的日常浏览器。默认权限下，站点访问与写入按任务授权，提交、保存、删除等操作单独确认；完全访问下，已启用的浏览器工具无需重复授权，仍遵循用户任务范围和能力开关。密码由用户在浏览器中输入。
- **Codex 电脑控制（实验性、Windows / macOS）**：Pi 按需连接已安装的官方 Computer Use 运行时，操作真实应用并向视觉模型返回截图。设置 → 内置工具中检测安装、开启并保存，每个任务另行授权；默认关闭。Windows 使用官方运行时的 MCP 接口，macOS 保留固定 0.7.1 社区适配器；不额外调用 Codex 模型、不分发官方运行时。安装要求与验证范围见 [接入与验证](docs/codex-computer-use.md)。
- **桌面聊天升级**：复用固定上游版本的 ChatInput 与 MarkdownBody，提供模型选择、`@文件`、附件、输入历史与 `/compact`。新建时先打开草稿，首次发送才落成真实对话；支持归档、恢复和删除对话、移除工作空间。下拉菜单、弹窗和推理选择使用轻量动效，尊重系统和应用的减少动画设置。见 [本轮功能与验证](docs/workbench-enhancements.md)。
- **可选账户**：登录 DLOWAPI / New API 后，只创建或复用一个桌面端万能密钥，接入服务端万能路由实际可用的文本模型；服务端按经济优先策略自动选择可用分组。保留当前模型，首次连接优先使用平台推荐，再回退到 `gpt-6.1-sol` 或其他可用模型。同时读取本人钱包及订阅信息；不登录仍可使用本地功能和自己的模型 API。模型 Key 未设上限不会被显示成无限钱包余额。
- **工作台与提醒**：默认启动、重复打开和 macOS Dock 重开均进入工作台；托盘仅提供打开与退出。提醒继续独立调度、系统通知、完成、延后、取消和重启补偿，不自动唤出桌宠。旧桌宠代码与素材保留为历史模块。
- **蓝色品牌**：浅蓝、青蓝、深海蓝；中文与英文界面；支持跟随系统、浅色、深色与减少动画。
- **品牌与形象分离**：应用图标、托盘、侧栏与网页标志使用现有 DLOWAPI 蓝绿标志；产品界面、窗口、Dock 和安装包名称统一为 Waven，保留 `by DlowAPI` 署名，不再展示白熊。仓库名、应用标识、数据路径和凭据槽保留，避免影响历史数据；DLOWAPI 仍是账户与模型网关名称。
- **图片粘贴**：复制图片后在聊天输入框直接 `⌘V / Ctrl+V`，支持 PNG、JPEG、WebP，显示缩略图并可预览，也可只发图片。使用视觉模型并开启图片输入时，图片会随消息发送。开启 Office 后，可将 PNG 或 JPEG 切换为「仅排版」，本轮只把文件名、编号和类型交给模型，原图可在本机嵌入 Word 和 PPT。附件仍限制最多 4 个、每个 8 MiB。

- **应用更新**：Electron 预览版使用安装包手动升级，自动更新暂未启用。宿主已提供 electron-updater 接口；启用前需要新的 Electron 发布源、平台签名与真实升级验收。历史 Tauri 更新验证仅适用于保留分支。

本版本是开发预览。完整 Pi CLI / AppShell、复杂会话树图形界面、通用自动撤销、截图快捷入口与翻译、定时唤醒 AI、`dlow-goal-loop`、皮肤导入、更新回退与正式发行签名尚未交付。社区扩展中的终端专属组件会安全降级；兼容标识和权限摘要不代表操作系统沙箱。

本次布局与一键接入的实现、真实联调及平台范围见 [2026-12-02 验收记录](docs/workbench-newapi-20261202.md)。

## 普通用户使用

macOS 构建配置提供 DMG / ZIP，Windows 提供 NSIS 安装程序。Node、浏览器与文件处理组件由构建流程装入应用；用户不运行终端、不安装开发工具、Chrome 或 WebView2。

Windows 和 macOS 仍分别构建、签名和验收。Electron 统一 Chromium 渲染环境，不统一操作系统的权限、凭据、终端和签名规则。M4 在本机 Windows x64 重测了原生窗口、最终 NSIS 构建及打包目录运行；此前 Apple Silicon macOS 的验证属于历史基线，不能替代本次平台升舱验收。macOS 最低配置为 13；Linux、Intel Mac、Windows ARM64、干净机器与全部系统版本尚未在 M4 验收。

电脑控制是额外可选能力，要求已安装且已设置统一版 Computer Use 的官方 Codex 或 ChatGPT 应用，以及支持图片的模型；仅安装 Codex CLI 不够。截图会发送给当前模型服务并保存在对话中。该授权具有当前系统用户的广泛文件/网络权限，不是按应用隔离的沙箱。

1. 启动直接打开 Waven 工作台。
2. 点击“登录并接入模型”，使用 DLOWAPI 账户登录。客户端自动创建或复用一个万能密钥并接入聊天模型，完成后点击“开始对话”。旧版分组配置会在恢复账号或同步时迁移，保留模型参数和自定义供应商；服务端历史分组密钥保留供账号所有者检查。具体行为与验证范围见 [万能密钥接入](docs/universal-account-key.md)。
3. 添加文件，说明要修改或生成的内容。结果以真实文件卡片展示，可预览、导出或用默认应用打开。
4. 生图、视频等进入侧栏“创作”：平台启用后自动登录并配置 Canvas，Agent 可提交生图任务并把成功保存的图片回传对话。平台接入说明与验证边界见 [本轮记录](docs/platform-onboarding-20261202.md)。
5. 自备 API Key 时可直接在设置 → 模型服务添加供应商，无需账户登录。账户同步保留这些手动配置。

编程时点击左栏“工作空间”旁的添加按钮，选择项目目录，进入该项目的草稿。项目右侧 `+`、顶端“新建对话”或 `⌘/Ctrl N` 也只打开草稿，首次发送后才出现在对话列表。输入框上方可切换项目归属；“项目文件”进入真实文件与 Git 差异。需要模型运行测试时打开项目的“允许执行本机命令”。桌面输入框支持 `@` 引用文件、切换模型和推理强度。

整理侧栏时可归档或删除对话；已归档对话可恢复或删除。删除需确认，会移除本应用保存的对话和附件副本，保留已导出文件与项目源码。移除工作空间只解除关联，保留项目目录和对话。归档最后一个可见会话会进入新草稿。

所有对话使用同一 Pi Agent。未选择项目时，设置 → 内置工具中的“本地文件与命令”默认开启，允许读写本地文件和执行命令；默认工作目录是应用的 `agent-workspace`。选择项目后，文件工具限制在所选目录内，命令权限由项目设置控制。**本机工具具有当前用户的系统权限；命令的工作目录不是系统沙箱**。包内提供 Node 和搜索工具；Python、Git 等外部依赖可由 Pi 按任务需要检测和尝试准备，不能保证每种依赖都安装成功。

要避免模型密钥的钥匙串弹窗：设置 → API 密钥保存方式 → 本机配置文件 → 重新输入 API Key → 保存。此方式不加密，同一系统用户运行的软件可读取；需要系统级凭据保护时保留系统钥匙串。临时签名的开发包更新后，系统授权可能失效；正式签名发行仍待完成。

网页密码登录若被站点的人机验证策略拦截，可先在其官网完成登录，再用本人账户访问令牌连接。账户访问令牌与模型 `sk-` 密钥不同。

## 开发与构建

独立的服务器 SSH 初始化命令见 [SSH 一键初始化](docs/ssh-setup.md)：`bun run ssh:setup --init` 创建仓库外配置，填写后运行 `bun run ssh:setup`，自动安装公钥并验证免密连接。

开发机需要 Bun **1.3.14**、Node **22.22.0**。生产宿主使用 Electron **44.7.0**，内置其自带的 Node；Agent 和终端使用独立打包的 Node 22.22.0。常规构建使用原生模块预编译包；需要从源码重编原生模块时，macOS 使用 Xcode Command Line Tools，Windows 使用 Visual Studio C++ Build Tools 与 Windows SDK。Electron 构建不需要 Rust。

```sh
bun install --frozen-lockfile
bun run typecheck
bun run build       # 准备浏览器与 rg/fd，构建 Runtime、Electron 宿主和生产 UI
bun run test
bun run test:electron        # 真实 SQLite / Worker / 宿主行为测试
bun run test:electron:smoke  # 启动真实 Electron 窗口与隔离测试数据
bun run desktop     # 原生开发
bun run dev         # 离线 UI 预览，不连接账户或模型
```

构建可与旧版并存的预览安装包：

```sh
bun run desktop:preview
```

默认产物在 `apps/desktop/release/`。Windows x64 的预览安装包为 `Waven Preview-<版本>-win-x64.exe`，macOS 生成 DMG 和 ZIP。预览版使用独立的 `com.dlow.pet-agent.electron-preview` 数据目录。Windows 预览包无 Authenticode 签名，Mac 预览包使用 ad-hoc 临时签名。

### 将安装包放到外盘

指定已存在的绝对目录即可将预览包、正式包、临时依赖、构建进程临时文件和浏览器构建缓存分开保存在同一个卷上。各平台与架构各有独立子目录。

```sh
mkdir -p /Volumes/Mac/WavenBuild
WAVEN_BUILD_ROOT=/Volumes/Mac/WavenBuild bun run desktop:preview
```

如果希望本工作树记住位置，可在 `.local/waven-package-root` 文件中保存单行绝对路径。这个文件不提交到 Git。原生打包时如果指定的外盘不在，会停止打包。普通开发构建也会优先复用已挂载盘上的浏览器缓存。拔盘后可直接使用项目内已准备好的配套浏览器，首次开发若没有可用副本才按默认路径下载。显式设置 `WAVEN_BUILD_ROOT` 优先，设为空字符串可临时使用本机默认路径。可用 `--output-dir` 和 `--staging-dir` 单独覆盖输出目录和依赖目录。在线安装器、更新清单、独立运行时验收的临时副本也会优先使用配置的打包目录，指定的输入或输出参数优先。配置外盘或指定 `--staging-dir` 时，原生打包的前端、Electron 主进程、Pi 运行时和生产依赖都直接在独立临时目录生成，成功或失败退出时清理本次目录。日常 `bun run build` 仍然写入项目目录，供本机开发和测试使用。用户数据目录不变。

### Windows 打包与安装包分发

- 推送到 `main` 和提交 PR 时，[桌面自动检查](https://github.com/Dlow71/dlow-pet-agent/actions/workflows/macos-verify.yml) 只运行 macOS 任务。Windows 安装、升级和聊天记录保留由独立的 Windows 测试机验证。
- 在 [Package Windows desktop](https://github.com/Dlow71/dlow-pet-agent/actions/workflows/windows-package.yml) 中选择 **Run workflow**，默认从所选分支构建 Windows x64 正式包。推送到 `codex/release-build/**` 也会生成正式包。下载 `waven-offline-win-x64` 可取得未签名的安装包和对应的 `.blockmap`。
- 若只需要隔离预览包，手动运行时勾选 **Build a preview instead of the release installer**，下载 `electron-preview-windows-x64`。两种产物均保留 14 天。打包流程不会运行 Windows 自动测试，也不会自动上传到 CNB。
- **CNB 发版先测上传速度**。先用本次要发的小附件走 IPv4 直连，再决定大包走哪条线路。预签名 PUT 使用 `curl -q -4 --noproxy '*'`，只作用于当前请求。单用 `-4` 仍会继承代理。见[测速、切换与断点说明](docs/waven-release-runbook.md#cnb-route)。
- 源码仓库保留安装器源码和构建脚本。正式离线包、ZIP 和对应的 `.blockmap` 作为 [CNB Release](https://cnb.cool/dlowapi/waven/-/releases) 附件分发。验证公开下载及摘要后再更新服务器上的 `electron.yml`（Windows）或 `electron-mac.yml`（macOS）。推送源码不会更新线上安装包或清单。
- [在线安装器](docs/waven-browser-pilot.md#生成在线安装器) 是可选的小型下载程序。用 `bun run setup:build <最终离线包> <HTTPS版本目录>` 生成到打包目录下的 `setup`（未配置时用 `.local/setup/`），单独分发。它固定下载地址、字节数及 SHA-256。完整包有任何变化都要重新生成安装器。保留完整离线包作为备用下载和更新载荷。

`bun run desktop:build` 默认构建隔离预览版。使用 `--release` 时会使用正式名称和数据目录，包括 `desktop:release:unsigned`。签名、公证、清单准备和线上验收见 [发布手册](docs/waven-release-runbook.md) 与 [0.6.0 本地发布检查](docs/waven-release-060.md)。

## 数据与权限

- Electron 主进程独占写入 `companion.sqlite`：提醒、设置、任务、会话索引和文件记录；沙箱渲染器通过受限 preload / IPC 访问。
- Node Runtime 独占写入 Pi 原生 `sessions/<id>.jsonl`：消息、树节点、工具记录、请求去重与能力状态；Host 只读投影，会话索引归 SQLite。旧 `.json` 保持只读回退，继续旧会话时保留原文件；中断任务可在原会话继续或分叉，不会自动重跑。
- 工作空间由宿主独立保存，同一目录复用同一工作空间，一个工作空间可有多个对话；旧版会话目录自动迁移，对话与历史保留。命令权限由工作空间共享；旧绑定权限不一致时按关闭迁移。解绑对话不删除项目或其他对话。运行中不能切换目录或更改命令权限。文件编辑直接作用于项目，Office 导入与产物副本仍走独立文件库。源码编辑器支持 1 MiB 内的文本与保存冲突检查，未提供自动撤销。
- 导入文件复制为应用内不可变快照，按会话隔离；产物位于应用私有文件库，只有真实写入并登记后才显示文件卡片。
- 模型密钥默认保存到系统凭据库；可在设置中选择本机配置文件模式，以明文写入应用数据目录的 `credentials/model-keys.json`，macOS/Linux 使用目录 0700、文件 0600 权限。切换时重新输入 Key，不自动导出旧凭据。两种方式都按供应商身份和接口地址绑定，旧单配置保留原凭据槽；不进入浏览器存储或对话。
- 启动、刷新界面和不含新 Key 的设置保存不主动读取钥匙串。首次实际调用按需读取，当前进程缓存成功、缺失及拒绝结果，避免每条消息反复弹窗。账户登录及自动接入的模型令牌使用系统凭据库；曾登录的当前数据目录会在重启后验证并恢复账户会话。退出登录会停用自动供应商并清除本机对应凭据，手动供应商不受影响。
- Host / Runtime 使用私有 stdin/stdout。Pi Web 本地 HTTP 入口已退出生产运行包，相关服务仅作为测试夹具保留。工作空间根目录来自原生选择器；模型命令工具遵守项目权限。
- 工具按需加载。空闲五分钟后关闭 Runtime；自动化浏览器跟随 Runtime 关闭，只清理自有进程。WebContentsView 网页预览由宿主管理，单独打开预览不会启动 Pi Runtime。
- 应用运行时，模型断网或 Runtime 关闭不影响保存好的提醒。退出、关机、休眠期间错过的提醒在恢复后显示。

会话附件每个最多 8 MiB，一次最多四个。文档工作台可打开 24 MiB 以内的项目文件。字体、复杂版式、部分公式和特殊对象可能无法完整还原。PDF 为只读，支持提取文字和结构化标注。手写或扫描内容可框选预览后交给支持图片的模型，需人工核对。尚不支持整本扫描件自动识别或旧版 DOC/XLS/PPT 转换。浏览器新窗口、下载和复杂网站流程仍需继续完善。

联调可用 `DLOW_PET_DATA_DIR` 指向隔离数据目录。生成资源、浏览器构建缓存和验证数据被 Git 忽略；不要在其中保存真实凭据文件。

## 依据

- [产品规划](docs/product-plan.md)
- [受控 Runtime 决策](docs/adr-0001-controlled-runtime.md)
- [网页、能力与账户接入决策](docs/adr-0002-web-and-capabilities.md)
- [工作空间、编程与高级模型设置](docs/adr-0003-workspace-and-coding.md)
- [M0 历史验收](docs/m0-verification.md)
- [v0.2 验证记录](docs/v0.2-verification.md)
- [v0.3 验证记录](docs/v0.3-verification.md)
- [皮肤来源](assets/skins/white-bear/ATTRIBUTION.md)
- [第三方说明](THIRD_PARTY_NOTICES.md)
