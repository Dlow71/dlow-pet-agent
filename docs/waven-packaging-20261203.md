# Waven 本地打包交接（2026-12-03）

## 源码与现有应用包

- 工作目录：`/Users/dlow/.codex/worktrees/waven-visual/dlow-pet-agent`。
- 分支：`codex/waven-visual`；仓库仍为 `Dlow71/dlow-pet-agent`。
- 当前源码版本：根目录与桌面 `package.json` 均为 `0.5.0`。
- 已构建并启动的应用：`.local/waven-visual-release/mac-arm64/Waven.app`。
- 该应用构建于本次提交之前的工作区，实际版本为 **0.4.0**，不能当成 0.5.0 发布包。已分别核对 `Info.plist` 和包内 `electron-dist/build-info.json`。
- 包内配置为 `preview=false`、`updates=false`、`updateFeedUrl=null`、`updateSigned=false`。当前源码目录中另外生成的 `electron-dist/build-info.json` 不代表此应用包的配置。

## 构建方式

Electron + TypeScript 宿主，单独内置 Node / Pi Runtime。使用 Bun；本机此次实际 Bun 为 1.3.13，项目要求 1.3.14。Node 必须为 22.22.0。

从上述工作目录执行：

```sh
PATH=/Users/dlow/.nvm/versions/node/v22.22.0/bin:$PATH \
  bun scripts/desktop.ts build --release --unsigned --dir \
  --output-dir .local/waven-visual-release
```

- `--release --unsigned`：正式应用身份，本机 macOS 使用 ad-hoc 临时签名，不做 Apple 公证。
- `--dir`：只生成应用目录，本次没有生成 DMG、ZIP 或 Windows 安装程序。
- 去掉 `--dir` 可按当前系统生成安装分发文件；需要在各目标系统分别构建。
- `bun run desktop:preview` 使用隔离的 Preview 身份，产品名为 `Waven Preview`。
- 打包器会清理输出目录。重打包前退出该目录中的应用，或改用新的输出目录，避免删除正在运行的应用文件。
- 本轮曾因磁盘不足失败，后用 `bun pm cache rm` 清理可再下载的 Bun 缓存后成功；未删除用户数据、源码或日志。

## 命名与兼容

- 应用显示名、Dock、可执行文件与正式包名：`Waven`；预览版：`Waven Preview`。
- 沿用现有 DLOWAPI 蓝绿 Logo，保留 `by DlowAPI`；账户与网关服务仍叫 DLOWAPI。
- 仓库名、内部包名、`com.dlow.pet-agent` 应用标识、`dlow://` 协议、数据路径与凭据槽不迁移。
- 正式数据在系统应用数据目录下的 `com.dlow.pet-agent`，Preview 在 `com.dlow.pet-agent.electron-preview`。
- 新安装产物命名为 `Waven-<版本>-<系统>-<架构>.<扩展名>`，更新清单生成器兼容旧 `DLOWAPI-...` 产物，并继续拒绝 Preview 包。CI 烟测路径已同步。

## 实际验证范围

- TypeScript 检查、25 项 Electron 测试、5 项界面测试及 12 项更新测试通过；删除欢迎标题上方小字后，相关界面测试再次通过。
- macOS arm64 原生构建通过，脚本完成内置 Runtime 依赖检查与 `codesign --verify --deep --strict`。
- 已启动 `Waven.app/Contents/MacOS/Waven`，原生窗口与应用菜单显示 Waven。
- 未做 Apple 公证、Windows 原生构建、Windows 安装验收或本轮真实在线升级验收。
- 本地日志、截图和应用包位于忽略的 `.local/`，不提交到 Git；本次只推送源码，不上传发布资产。
