# 远程提示缓存更新与 macOS 合并验证

日期：2026-12-03（北京时间）。当前分支 `codex/macos-electron-validation` 从 `93cb1fc` 快进到远程 `main` 的 `f020efa`，恢复原有未提交改动。没有推送、部署或替换 `/Applications` 中的应用。

## 合并与实现

- 纳入远程的稳定提示前缀、会话缓存键和路由亲和信息、缓存参数兼容降级、项目上下文刷新、有限重试、会话中止修复与桌面字体调整。
- `host.ts` 同时保留本地供应商/分组展示名称和远程真实上游地址元数据；`coding-tools.ts` 同时保留原生工具提示元数据和 macOS 规范路径校验。另两处自动合并的运行时和策略文件经差异复核，保留本地路径修复。
- 合并前快照为 `b1577c8fdbb561dbe98a9b88fcc2f1916f552294`，stash 名称 `codex-before-cache-main-merge-20261203`，继续保留。34 个不与远程重叠的已跟踪文件和 19 个原有未跟踪文件均与快照逐字节一致。
- 原有“接口不可用仍记为失败”的测试默认 5 秒超时，无法等待新版有限重试完成。单独探针确认约 12 秒后正常产生 `run.failed`；保留原来的路径越界、不得成功及失败记录断言，将事件等待调整为 20 秒、该测试超时调整为 25 秒。没有为适配测试修改生产重试逻辑。

## 本机验证

环境：Apple Silicon macOS，Bun 1.3.13、Node 22.22.0、Electron 44.7.0；仓库要求的 Bun 版本仍为 1.3.14。

| 检查 | 实际结果 |
| --- | --- |
| 冻结锁文件安装 | 通过 |
| `bun run typecheck` | UI、Electron、Agent、能力包通过 |
| `bun run test` | 最终 109 通过、0 失败，44 个文件，906 assertions |
| 提示缓存与上下文测试 | 多轮提示/工具稳定、缓存键与路由头、参数拒绝后降级、上下文刷新、有限重试及取消通过 |
| `bun run test:electron` | 25 通过、0 失败 |
| 原生 arm64 Preview `.app` 构建 | 通过，包含生产 UI、Electron、独立 Node/Pi 与运行资源 |
| `codesign --verify --deep --strict` | 通过，使用 ad-hoc 临时签名 |
| 仓库外打包应用原生 smoke | 通过，真实窗口、Office 产物、浏览器、PTY、MCP、取消、退出清理与重启持久化 |
| Git 检查 | 无未解决冲突，`git diff --check` 通过；HEAD 与本轮 fetch 的 `origin/main` 无分歧 |

首轮全量回归因上述旧测试超时而失败，原日志保留；调整等待窗口后重新执行全量回归通过。

## 产物与验证范围

- 原生应用：`.local/remote-merge-20261203/package/mac-arm64/DLOWAPI Electron Preview.app`。
- 日志：同目录下的 `native-build.log`、`tests.log`（首轮）、`tests-verified.log`（最终）、`electron-tests.log`、`packaged-smoke.log` 及接口失败诊断日志。
- 本轮使用 `--dir` 构建完整应用，没有重新生成 DMG/ZIP，没有发布下载渠道或启用自动更新。
- 模型响应来自本地 HTTP/SSE fixtures；Pi、工具、文件、SQLite 和原生组件真实执行。未调用付费线上模型，未实测生产缓存命中率、费用下降或编码输出质量。
- Windows、Intel Mac、其他系统版本和干净机器未在本轮验证；临时签名不等同正式签名、公证或下载后的 Gatekeeper 验收。Computer Use 只核验安装检测和接口结构，未实测模型自主操作桌面。
- Harness 宣传页与后台宣传配置继续讨论，本轮没有修改网站代码或线上配置。
