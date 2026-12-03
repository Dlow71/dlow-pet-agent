# 远程代码同步与 macOS 验证

日期：2026-12-02（北京时间）。验证对象：`origin/main` 的 `93cb1fc`，加恢复的本地改动和本轮兼容修复。版本 0.4.0。

## 代码同步

- 当前工作目录的 `codex/macos-electron-validation` 从 `4e4815a` 快进到 `93cb1fc`，纳入远程新增的 15 个提交；结束前再次 fetch，HEAD 与 origin/main 无分歧。
- 原有未提交改动先保存后恢复，处理了 PROJECT_STATUS、README、构建脚本和原生 smoke 的冲突。远程已包含 PTY helper 权限、ad-hoc 签名与 staging 清理，因此沿用其新实现。
- 原 macOS 验证文档逐字节保留；原始改动仍有本地 stash 备份 `f2faa5c`（`codex-before-remote-merge-20261202`）。本轮修复保留为未提交改动，未推送或发布。
- `main` 另在 `../dlow-pet-agent-ui` 工作树中检出，本轮没有修改该工作树或其中正在运行的应用。

## 本机修复

1. macOS 的 `/var` 与 `/private/var` 指向同一目录。文件工具现在先解析实际祖先，再检查工作空间边界；技能权限、手动调用策略、来源与使用记录采用规范路径比较。目录穿越、外部符号链接、Git 元数据及新建路径的限制继续通过行为测试。
2. 项目信任与仓库外依赖测试按实际规范路径校验；Windows NSIS 更新测试明确采用 Windows feed 平台参数，仍执行真实 HTTP 下载、差分失败回退和校验和拒绝。
3. 原生 smoke 正确定位 macOS `.app/Contents/Resources/runtime`，保留远程新增的扩展、Fork、MCP、进程清理检查，并恢复原有真正退出后重启的持久化检查。
4. 工作空间选择测试等待宿主响应后的界面结果。原生滑杆测试等待布局稳定和实际指针捕获，保留连续拖动与松开前不得保存的断言；失败时输出几何信息并保存截图。
5. 仓库外 Runtime 验证优先使用文件系统克隆复制，仍在独立目录实际执行；不支持克隆的平台由复制 API 正常回退。

## 本机验证

环境：Apple Silicon arm64、macOS 26.5.1、Node 22.22.0、Electron 44.7.0、Pi SDK 1.6.1。本机实际使用 Bun 1.3.13；仓库和 CI 指定版本仍为 1.3.14。

| 检查 | 最终结果 |
| --- | --- |
| `bun install --frozen-lockfile` | 通过，锁文件未改动 |
| `bun run typecheck` | UI、Electron、Agent、能力包通过 |
| `bun run test` | **96 通过 / 0 失败**，40 个文件，830 assertions |
| `bun run test:electron` | **19 通过 / 0 失败**，含真实 SQLite、Host / Runtime、账户配置与 NSIS HTTP 更新行为 |
| `bun run build` | 生产前端、Electron 宿主、独立 Node / Pi 构建通过；最后的原生打包再次构建全部组件 |
| 开发应用原生 smoke | 通过，实际 Electron 窗口与真实工具链 |
| `bun run desktop:preview --dir --output-dir .local/remote-merge-20261202/package` | 原生 arm64 `.app` 构建通过，staging 已清空 |
| `codesign --verify --deep --strict` | 完整应用通过，ad-hoc 签名 |
| 仓库外打包应用 smoke | 通过；完整 `.app` 复制到临时目录后启动，最终修订的烟测通过 |
| 仓库外打包 Runtime | 通过；从最终 `.app` 提取后，验证五个离线包的 SHA、实际安装/热载、Git 快照、三阶段专家团、定时试跑/学习与造插件审批，以及 direct / deferred / Codemode stdio MCP 的真实计算 |
| Git 状态与差异检查 | 无未解决冲突，`git diff --check` 通过 |

完整应用 smoke 覆盖沙箱 preload、IPC 白名单、真实 Pi / Office 产物及预览、去重、取消、浏览器审批与完全访问恢复、包内 Chromium、PTY、Computer Use 可用性、隔离网页、侧栏状态、手动升级提示、退出后的自有 Runtime/MCP 清理，以及真正重启后设置、凭据提示、会话、提醒和产物保留。

首次运行有本机 `ENOSPC` 和路径相关失败，最终分阶段重跑全量测试通过。打包 smoke 曾有一次滑杆拖动断言失败；补充诊断后的独立复测通过，加入布局/指针等待后的最终运行也通过。原始失败日志保留，不将复测结果解释为长期无偶发问题的保证。

## 产物与证据

- 应用：`.local/remote-merge-20261202/package/mac-arm64/DLOWAPI Electron Preview.app`，约 1.0 GiB；未安装到 `/Applications`。
- 全量测试：`.local/remote-merge-20261202/tests-verified.log`。
- 类型与宿主：同目录 `typecheck-verified.log`、`electron-tests-verified.log`。
- 原生构建与签名：同目录 `native-build.log`、`signature.log`。
- 最终打包 smoke 与 Runtime：同目录 `packaged-smoke-verified.log`、`packaged-runtime.log`。
- 本轮使用 `--dir` 控制磁盘占用，未重建 DMG/ZIP。`apps/desktop/release/` 原有安装包不是本轮最新产物。

## 验证边界

本轮只在上述 Apple Silicon macOS 环境验证；Windows、Intel Mac、其他系统版本及干净机器未重测。模型响应由本地 HTTP/SSE fixtures 提供，Pi、工具、文件、SQLite、浏览器、MCP 与安装/重载均实际执行；未验证生产付费模型输出质量、真实账户和独立 New API/Canvas 服务的跨项目 `test:platform`。未进行 Developer ID 签名、公证、Gatekeeper 下载流程、系统级安装/升级或生产自动更新。Computer Use 仅检查可用性和结构，未验证模型自主操作真实桌面。

## 同日应用图标补充

应用图标统一移入 `assets/branding/`，使用现有蓝绿 DLOWAPI 商标、大白色圆角底板和透明外角；沿用 `d51d47e` 已放大的原生导出。Dock PNG 为 1024×1024，非透明底板宽 1002 像素（画布的 97.85%），避免额外大面积留白。窗口/托盘继续使用 256×256 版本。

Electron 在 macOS ready 后显式调用 `app.dock.setIcon`，开发运行也使用高分辨率品牌图；Windows ICO、macOS ICNS 和运行资源统一从品牌目录打包，不再依赖旧 Tauri 图标路径。原生 smoke 检查窗口/Dock PNG 与最终 bundle ICNS 的实际字节，防止只改源码却漏打包。

本次补充的类型检查、19 项宿主测试、开发应用完整原生 smoke、macOS arm64 `.app` 重建、签名检查和仓库外完整应用 smoke 均通过。完整 96 项测试属于上文同步轮次，本次图标补充没有再次全量运行。日志见 `.local/icon-refresh-20261202/`；新构建已替换上文同路径 `.app`。

此轮验证涵盖图标文件尺寸、透明边界、实际打包内容和真实应用启动；未完成屏幕 Dock 与参考图的逐像素对照，Dock 自动化读取超时。Windows 图标资源和构建路径已同步，Windows 原生任务栏显示未在本机重测。没有替换 `/Applications` 或另一工作树里正在使用的旧应用；使用新图标需退出旧副本后打开本轮构建。
