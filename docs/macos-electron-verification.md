# macOS Electron 本机验证

日期：2026-12-01（北京时间）。基于 `main` 的 `4e4815a`，验证分支 `codex/macos-electron-validation`。版本 0.4.0，Electron 44.7.0。本轮没有发布 GitHub Release。

## 环境与实际切换

- Apple Silicon `arm64`，macOS 26.5.1，Xcode Command Line Tools。
- 本机 Bun 1.3.13、Node 22.22.0；仓库及 CI 推荐 Bun 1.3.14。本机冻结锁文件安装、检查和构建实际使用 1.3.13，没有将其记作 1.3.14。
- 本机起初仍为 `91882fe`；已从远程快进到 `4e4815a` 后创建验证分支。
- 已退出旧的 `DLOWAPI Preview.app` 和 `DLOWAPI Update Test.app`，安装并正常打开 `/Applications/DLOWAPI Electron Preview.app`。
- 新应用使用 `~/Library/Application Support/com.dlow.pet-agent.electron-preview`。旧正式版、Tauri 预览版和更新测试版的数据目录均保留；没有导入旧会话、读取旧密钥或迁移账户。新预览版需自行配置模型。

## 修复

1. **PTY 启动失败**：node-pty 1.1.0 的 macOS 预编译 `spawn-helper` 随依赖解包后为 0644，真实终端返回 `posix_spawnp failed`。构建现在将包内当前平台 helper 设置为 0755，开发和安装后的真实 PTY 均通过。
2. **预览应用签名失效**：修改 Electron fuses 后跳过签名会留下无效旧签名，`codesign --verify --deep --strict` 拒绝该应用。Mac 预览现在重新做 ad-hoc 临时签名，并将整个应用的签名校验纳入构建。此签名不等同于 Developer ID 或 Apple 公证。
3. **UI 测试的平台差异**：macOS Control-click 是系统上下文菜单手势；Mac 测试改用 Command-click 验证外部打开，并等待宿主实际收到请求。侧栏关闭后的焦点检查等待应用的下一帧焦点恢复。
4. **重复构建占盘**：staging 依赖树在构建成功或失败后通过 `finally` 删除。实际成功构建后 `.local/electron-staging` 为空。
5. **原生重启验证**：smoke 现在真正退出并重新启动同一个应用，检查设置、会话历史、提醒和可预览的真实 Word 产物；确认不会自动重跑模型。Unix 测试进程使用独立进程组，便于异常收尾。

## 验证结果

| 检查 | 本轮实际结果 |
| --- | --- |
| `bun install --frozen-lockfile` | 通过 |
| `bun run typecheck` | UI、Electron、Agent、能力包通过 |
| `bun run test` | 47 通过 / 0 失败，497 assertions |
| `bun run test:electron` | 14 通过 / 0 失败；真实 SQLite、迁移备份、提醒、凭据边界、Worker、技能和 Pi 协议 |
| `bun run build` | 生产 UI、Electron 宿主、独立 Node / Pi、浏览器与搜索工具通过 |
| `bun run test:electron:smoke` | 实际 macOS Electron 窗口及完整原生链路通过 |
| `bun run desktop:preview` | 原生 arm64 DMG / ZIP 构建通过；应用签名验证通过 |
| 仓库外打包程序 | 完整应用复制到仓库外运行，全部原生 smoke 通过，未借用仓库依赖 |
| DMG 校验与安装 | `hdiutil verify` 通过；从只读挂载的 DMG 安装到 `/Applications`，卸载挂载卷后完整复测通过 |
| macOS 原生窗口行为 | `open -a` 正常启动；通过系统原生关闭按钮隐藏窗口，进程保留；再次 `open -a` 恢复工作台，PID 不变 |

原生 smoke 覆盖沙箱 preload、IPC 白名单、真实 Pi → Office 文件写入及预览、请求去重、流取消、运行中设置/退出保护、默认/完全访问浏览器授权与恢复、包内 Chromium 读取真实页面、真实 PTY、电脑控制可用性检测、WebContentsView 网页隔离、侧栏切换/关闭/状态保留、手动更新提示、正常退出和重启持久化。

模型接口使用本地 HTTP/SSE 协议夹具。Pi、工具、浏览器、SQLite 与 DOCX 写入均真实执行；没有调用真实付费模型或真实账户接口。电脑控制仅验证安装检测与返回结构；没有在本轮声称完成真实模型自主操作桌面。系统通知的 SQLite 调度、到期与重启幂等通过行为测试，通知横幅展示和系统权限交互未做人工验收。

## 产物与磁盘

- 已安装：`/Applications/DLOWAPI Electron Preview.app`，约 906 MiB。
- 保留安装包：`apps/desktop/release/DLOWAPI Electron Preview-0.4.0-mac-arm64.dmg`，约 365 MiB。
- DMG SHA-256：`6055bf66eef5708bf88044f745343aef0a47e065bcedfd15d3ce50d135425280`。
- ZIP 已成功构建并计算摘要，随后按本次磁盘清理要求删除；原摘要：`8cf6997a86b372dad3e23383e37cee05db3fb3f0fb3503614102a0f6e7301010`。
- 已删除旧 Tauri `target`、生成资源、`gen`、更新测试应用副本，以及新 Electron ZIP、仓库内解包应用和本轮多余打包元数据。保留当前源码、构建所需依赖和浏览器缓存、单份已安装应用及一个 DMG。
- 项目目录由约 8.5 GiB 降至 2.7 GiB；安装新 Electron 后，APFS 可用空间由最初约 1.5 GiB 回升至约 4.0 GiB。逻辑目录大小、压缩、克隆和系统临时文件会使 `du` 与 `df` 的变化不同。

## 复现与范围

```sh
bun install --frozen-lockfile
bun run typecheck
bun run build
bun run test
bun run test:electron
bun run test:electron:smoke
bun run desktop:preview
bun scripts/smoke-electron.ts --packaged 'apps/desktop/release/mac-arm64/DLOWAPI Electron Preview.app/Contents/MacOS/DLOWAPI Electron Preview'
```

当前机器也可直接对已安装应用运行隔离测试：

```sh
bun scripts/smoke-electron.ts --packaged '/Applications/DLOWAPI Electron Preview.app/Contents/MacOS/DLOWAPI Electron Preview'
```

配置最低 macOS 13，实际只验证 macOS 26.5.1 / Apple Silicon。Intel Mac、其他系统版本、干净机器、正式 Developer ID 签名、公证、Gatekeeper 下载隔离流程、Electron 自动更新、长期资源表现、真实账户与付费模型尚未验证。Windows 本轮未在这台 Mac 重测，保留此前 Windows 验证的原始范围；远程 Electron CI 结果也未在本轮核验。
