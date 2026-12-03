# Electron 迁移与验收

更新：2026-12-01。当前版本：0.4.0 Electron 开发预览。

## 分支与恢复点

| 用途 | 分支 / 提交 |
| --- | --- |
| 原 Tauri 版本 | `codex/tauri-preserved-20261201`，提交 `545f837` |
| 当前产品主线 | `main`，已纳入 Electron 迁移与后续 UI 修复 |
| Electron 迁移基线 | `codex/electron-migration` |

开始迁移时工作区干净。另有完整源码归档 `F:/dlow-build-tools/electron-migration-backup/source-545f837.tar`，已逐项核对 352 个文件；SHA-256：`a1f763951cf18fdcbffe3f3de8ac654b5061fb553bb72ddb24c5362fa3746ad5`。归档只用于这台开发机，不是构建依赖。

## 架构与职责

| 层 | 当前实现 | 责任 |
| --- | --- | --- |
| 桌面宿主 | Electron 44.7.0 / TypeScript 主进程 | SQLite、凭据、提醒、文件库、权限、窗口、托盘、系统对话框、进程生命周期 |
| 界面 | React 19 / Vite / 原 Pi 聊天组件 | 保留工作台、中英文界面、模型配置、项目、文件与侧栏交互 |
| preload | sandbox + contextBridge | 仅暴露 `invoke` / 白名单事件订阅；不向页面暴露 Node 或任意 IPC |
| Agent | 独立 Node 22.22.0 / Pi 1.6.1 | 模型执行、工具、摘要、会话 JSON；通过私有 JSON-lines 协议调用宿主 |
| 终端 | 独立 Node / node-pty 1.1.0 | 真实 ConPTY / PTY；按窗口所有权管理终端 |
| 页面预览 | Electron WebContentsView | 隔离会话，无产品 preload，拒绝下载、额外权限和特权协议导航 |
| 自动化浏览器 | Playwright 1.65.1 / 固定 Chrome for Testing | 沿用现有网页工具与授权模型；按需启动 |

Windows Worker 使用宿主持有的 Job Object，宿主退出或异常终止时清理私有进程树。Unix 配置进程组，并对单独登记的子进程组校验身份；macOS 本机已通过 Worker 停止/重启、命令取消和原生正常退出检查，完整范围见 [Mac 本机验证](macos-electron-verification.md)。

生产页面使用 `dlow://app` 与 CSP；IPC 校验来源窗口、顶层 frame、命令白名单和参数体积。模型凭据不进入页面存储、命令行或对话。应用包关闭 Electron `RunAsNode`、`NODE_OPTIONS` 和 Node inspect 入口，并启用 ASAR 完整性与仅从 ASAR 加载应用代码。独立 Node 仍按任务权限运行本机工具；该权限不构成操作系统沙箱。

`apps/desktop/src-tauri` 保留迁移参考实现与共用图标，新的构建链不编译 Rust 或分发 Tauri 主程序。正式源代码入口是 `apps/desktop/electron/main.ts`。

## 数据兼容

- 预览标识及凭据 service：`com.dlow.pet-agent.electron-preview`。Windows 数据在 `%APPDATA%/com.dlow.pet-agent.electron-preview`。不自动导入旧版数据或密钥。
- 正式构建沿用 `com.dlow.pet-agent`、`companion.sqlite` schema 2、`sessions/*.json`、原模型凭据绑定算法及账户凭据名称。
- 首次打开已有数据库时，在修改表或任务状态前生成 `before-electron-*.sqlite` 备份。备份包含已提交 WAL 内容；拒绝打开未来 schema，避免降级覆盖。
- 旧的逐会话工作目录合并为工作空间；同目录命令权限冲突时按关闭迁移。工作空间解绑或移除不会删除项目文件。
- 重启保留提醒、消息、文件及请求去重记录。运行中任务标记为 interrupted，避免自动重跑写操作；不承诺从任意中断点继续执行。
- 凭据继续按供应商和 endpoint 绑定、按需读取并缓存。系统凭据拒绝结果也缓存，避免重复弹窗；本机配置模式保持独立文件保存。

上述兼容行为以隔离数据库和凭据夹具验证；本轮没有读取真实旧版用户数据、真实账户或真实密钥。正式替换前仍需做一次用户数据副本验收。

## 验证证据

| 检查 | 本轮结果 | 覆盖范围 |
| --- | --- | --- |
| `bun install --frozen-lockfile` | 通过 | 固定依赖安装 |
| `bun run typecheck` | 通过 | UI、Electron 主进程、Agent、能力包 |
| `bun run test` | 47 通过 / 0 失败，496 assertions | 原有 Office、网页、Pi 协议、编程、取消、侧栏、技能与 UI 回归 |
| `bun run test:electron` | 13 通过 / 0 失败 | 真实 SQLite、WAL 备份、旧权限迁移、草稿/删除、提醒重启幂等、凭据绑定、文件完整性、授权撤销、真实 Worker、技能快照、Pi 创建持久提醒与重启去重 |
| 开发态原生 smoke | 通过 | 实际 Electron 窗口、沙箱 preload、IPC 白名单、提醒、Word 产物与预览、重试去重、流取消、浏览器授权及包内 Chromium 访问、运行中设置/退出保护、PowerShell PTY、网页隔离、手动升级提示、正常退出 |
| 打包后原生 smoke | 通过 | 将整个 win-unpacked 复制到仓库外，重复执行完整原生 smoke，避免借用开发目录依赖 |
| Windows NSIS 构建 | 通过 | 自包含安装包；不依赖本机 Node、Office、Chrome 或 WebView2 |
| NSIS 安装 / 卸载 | 通过 | 静默安装到独立目录，在实际安装目录内再次执行完整原生 smoke，随后使用卸载器移除验证应用 |

原生 smoke 使用隔离临时数据与本地 HTTP 模型协议夹具。它真正执行 Pi、Office 文件生成与宿主文件库写入，验证的是完整执行链路；没有消耗真实付费模型额度，也不等同于真实模型回答质量或真实账户验收。Computer Use 验证覆盖可用性检测与类型结构，本轮没有声称完成真实模型自主操作桌面。

Mac 补充验证：47 项功能/UI 测试与 14 项宿主测试通过，Apple Silicon DMG / ZIP 构建、包签名校验、仓库外及 DMG 安装后的完整原生测试通过；新增实际退出再启动后的数据持久化验证。修复了 macOS 包内 `spawn-helper` 的执行权限和修改 Electron fuses 后失效的应用签名。Mac 的结果和本机安装位置见 [Mac Electron 本机验证](macos-electron-verification.md)。上表 Windows 结果仍保留其原始轮次范围。

## 构建与复现

```sh
bun install --frozen-lockfile
bun run typecheck
bun run build
bun run test
bun run test:electron
bun run test:electron:smoke
bun run desktop:preview
bun scripts/smoke-electron.ts --packaged 'apps/desktop/release/win-unpacked/DLOWAPI Electron Preview.exe'
```

开发工具固定 Bun 1.3.14、Node 22.22.0。`bun run desktop` 打开原生开发环境；`bun run dev` 只预览离线界面。构建每次使用独立 staging 目录，避免把已移除依赖或旧 UI 文件带入安装包；成功或失败后自动删除该临时目录。Mac 预览使用 ad-hoc 临时签名，并运行 `codesign --verify --deep --strict`。

打包时显式复制独立 Worker 的 `node-pty` 和 `playwright-core`，并检查资源清单。验证曾在实际安装目录发现它们被默认依赖收集流程排除；已修复，并将仓库外运行纳入 smoke 脚本，避免仓库中的 `node_modules` 掩盖漏包。

Windows 产物：`apps/desktop/release/DLOWAPI Electron Preview-0.4.0-win-x64.exe`。直接运行的目录是 `apps/desktop/release/win-unpacked/`。macOS 配置输出 DMG / ZIP；必须在 macOS 上分别构建、签名和验证，不存在一个同时安装到 Windows 与 macOS 的二进制包。

## Windows 包体实测

| 项目 | 原 Tauri 0.3.0 | Electron 0.4.0 |
| --- | ---: | ---: |
| NSIS 安装包 | 470.0 MiB（492,835,464 字节） | 321.5 MiB（337,145,805 字节） |
| 程序文件合计 | 585.7 MiB | 1,038.2 MiB |
| WebView2 离线安装器 | 280.7 MiB，随旧安装包提供 | 无，使用 Electron 自带 Chromium |

本机新版下载包减少约 148.5 MiB（31.6%），程序文件增加约 452.5 MiB。旧版程序文件按旧主程序加资源计算，不包含共享系统 WebView2；新版按 `win-unpacked` 文件逐项累计。两个 NSIS 构建流程的压缩设置不同，这些数字用于描述本次实际产物，不能推导所有 Electron 项目的体积变化。内存、耗电及长期性能尚未测量。

最终安装包 SHA-256：`44eda3a8edbf308629fb53c997492e300be99af7c1064b50ec44b81ae010e4ea`。

## 当前边界

| 项目 | 状态 |
| --- | --- |
| Windows x64 | 本机构建及原生核心链路已验证；界面、全部原生对话框、多屏、干净机器待人工验收 |
| macOS Apple Silicon | macOS 26.5.1 本机构建 DMG/ZIP、仓库外及安装后完整原生链路已验证；远程 Electron CI 尚未验证 |
| Intel Mac / Windows ARM64 / Linux | 不在本轮验收范围 |
| 自动更新 | electron-updater 接口已适配，构建信息强制关闭；当前使用新安装包手动升级 |
| 正式签名 | Windows 预览未签名，Mac 预览使用 ad-hoc 临时签名；正式构建要求证书，Mac 还需公证；未发布 |
| 发布流水线 | 新矩阵 CI 构建与测试预览包；旧 Tauri 发布工作流已移出本分支，尚未配置新的正式自动发布 |
| 性能与资源 | 已确认功能行为；未做长期内存、耗电或启动时间基准，不宣称迁移后更快 |

正式自动更新需要另行配置 Electron 发布源、平台更新文件、签名和真实升级测试。旧 Tauri 的 `latest.json`、minisign 签名以及历史 Mac 升级记录不能用于证明 Electron 自动升级可用。

Electron 统一 UI 使用的 Chromium 版本，能减少 CSS、字体布局、Web API 的引擎差异；系统凭据、PTY、Computer Use、安装签名和通知依旧有平台差异。当前为了保留已验证的 Playwright 工具，安装包同时包含 Electron Chromium 与 Chrome for Testing；后续可评估复用内核，但须保留浏览器会话及权限隔离后再优化。
