# macOS GitHub 更新闭环验证

验证日期：2026-11-30（北京时间）。仅 macOS Apple Silicon 实机验证。

## 已实现

- 设置 → 常规提供中英双语的检查更新、下载进度、签名验证、重启更新入口。
- Tauri 2 官方 Rust updater `2.14.1`；应用内固定公钥、HTTPS 清单、签名绑定版本。候选对象及下载内容保存在 Host，前端不能指定安装路径、URL 或公钥。
- 稳定渠道读取 `https://github.com/Dlow71/dlow-pet-agent/releases/latest/download/latest.json`。下载直接由 GitHub 提供，不经过业务服务器，不调用模型网关，也不发送本机对话或模型密钥。
- 安装时拒绝运行中的任务、阻止新任务，关闭 Runtime 及相关工具，再通过 SQLite Online Backup 保存包含已提交 WAL 的数据库，最后替换应用并重启。
- 保持 `com.dlow.pet-agent` 及数据目录稳定。本次不改变 transcript 和凭据格式；数据库遇到未来 schema、Runtime 遇到未来 transcript 版本时拒绝写入。旧 schema 初始化前保留数据库备份。
- 浏览器工作台不能调用更新命令。更新错误会明确显示失败，不冒充“已是最新版”。
- Preview 身份在 Host 中拒绝访问稳定更新渠道，提示手动安装预览版；避免更新后跨身份切换数据目录。隔离升级测试包不受此限制，使用自身固定测试清单。

## 实际发布与升级

已发布 [隔离测试预发布](https://github.com/Dlow71/dlow-pet-agent/releases/tag/updater-smoke-20261130)，标签 `updater-smoke-20261130`，不是稳定版 Latest。

两版测试应用使用相同隔离身份 `com.dlow.pet-agent.update-test`，显示名 `DLOWAPI Update Test`。测试清单固定指向该标签，不影响正式应用及数据。包来自未提交工作区，基线提交 `74c2f9cecb6972a6026ddaea849daa1bbc468d25`，不是该提交源码的可重现产物；发布的 `build-info.json` 明确记录这一点。

实机操作结果：

1. 构建并启动 0.3.0，在隔离用户目录种入中文历史、设置、提醒、附件、本地技能和随机合成测试凭据。
2. 构建 0.3.1，生成 updater 签名及 `latest.json`，通过 GitHub 网页上传四个附件并发布为 Pre-release。当前本机 `gh` PAT 无 Release 写权限，网页发布成功；未修改令牌权限。
3. 0.3.0 内点击检查，发现 0.3.1；直接从 GitHub 下载 **372,622,231 字节（355.36 MiB）**，显示签名校验通过。
4. 点击“重启并更新”，应用原位替换并重新启动，Info.plist 与设置页均显示 **0.3.1**，再次检查显示最新版。
5. 升级后中文对话仍在界面可见；transcript、附件、本地凭据文件、本地技能的 SHA-256 全部与升级前一致；模型设置、语言、提醒、附件索引保留。未使用真实 API 密钥。
6. 自动生成 `backups/before-update-*.sqlite`，`PRAGMA integrity_check` 返回 `ok`，备份含已保存提醒。
7. 升级后的隔离应用通过 `codesign --verify --deep --strict`。这是 ad-hoc 代码签名有效性验证，不等于 Developer ID、公证或 Gatekeeper 外部分发验收。

GitHub 记录的更新包 SHA-256：

```text
b9bdc300fc7fb7c6aa23a553ce601c1cc02c4e2aca7163df5b6ee57e609821f6
```

本机证据（忽略文件，不纳入发布）：`.local/updater-smoke/preservation-before.json`、`preservation-after.json`、`github-latest.json` 以及 `.local/screenshots/updater-*.png/jpg`。仅存哈希和测试结果，不包含密钥内容。为腾出安装空间，已删除本机重复的 B 应用和压缩包，GitHub 附件保留。

## 后续正常发布

`.github/workflows/release-macos.yml` 已编写：`v*` 标签触发，ARM macOS runner，固定 Bun 1.3.13 / Node 22.22.0，运行检查后构建 `.app.tar.gz`、`.sig`、`.dmg` 与 `latest.json`，上传完整 Draft Release。验收后发布该草稿为稳定版 Latest，已有应用即可发现它。

工作流仍在本地，尚未推送到 GitHub，也未执行 CI 发布。首次启用需在仓库 Actions secrets 配置 `TAURI_SIGNING_PRIVATE_KEY`（与内置公钥匹配）及其密码；正式外部分发还需配置 Apple Developer ID 签名和公证参数。当前私钥仅在 `~/.config/dlow-pet-agent/updater.key`，目录 0700、文件 0600；请在安全的离线位置备份，不能提交到仓库或丢失后随意换钥。

每次发布保持标识符、公钥、Keychain service 及 provider 绑定规则稳定，统一应用版本与标签。更新包链接绑定具体标签；先完成所有附件上传，再发布清单所在 Release。现阶段整包更新，不做差分、镜像或自建更新服务。

尚未内置更新器的旧安装需要手动覆盖安装一次，之后才能使用应用内更新。同一正式身份继续使用原用户目录；不要把 Preview 或本轮隔离测试包当成正式版覆盖安装。

## 验证边界

- 本轮两版原生 release 构建成功，真实 GitHub 下载、签名验证、安装重启及上述数据保留成功。Intel Mac、Windows、Linux 未验证；清单只提供 `darwin-aarch64`。
- 使用 ad-hoc 系统签名，尚未配置 Developer ID 和 Apple 公证。不能据此承诺外部下载后的 Gatekeeper 体验、系统权限延续或正式签名升级后的 Keychain 免弹窗；本轮凭据保留仅验证合成的本地文件模式。
- 安装前只自动备份 SQLite。本次没有迁移 transcript、文件库或凭据，因此这些原文件原位使用；尚无跨文件完整快照、健康检查自动回退、通用多版本迁移器或失败恢复界面。
- 当前没有稳定版 Release，因此正式 `releases/latest` 地址暂不可用；这时界面显示检查失败。隔离测试使用固定预发布 URL，已验证可用。
- 测试更新包构建后工作区还有其他功能变更；最终代码检查结果应结合下方记录，不能把本轮升级试验当成对整个工作区功能的全面验收。

## 最终代码检查

TypeScript 检查通过；`bun run test` **38 项通过、0 失败**；Rust release 测试 **28 项通过、0 失败**，包括未来 schema 拒写、旧库备份与重复启动、WAL 已提交记录备份。浏览器边界测试也验证四个更新命令均返回 403、未转发到 Host。

最后补充 Preview 渠道保护及动态版本显示后，TypeScript、28 项 Rust 测试再次通过。普通本机构建默认设置 `APPLE_SIGNING_IDENTITY=-`（有正式身份环境配置时使用正式配置），最终 macOS release 构建成功，生成 `DLOWAPI.app`（782.75 MiB）、签名更新包（355.37 MiB）及 `.sig`，并通过 `codesign --verify --deep --strict`。该正式身份本机产物未上传为稳定 Release，版本仍为 0.3.0；本轮实际升级使用上文隔离的 0.3.0 / 0.3.1 两版。

检查日志保存在 `.local/updater-typecheck.log`、`.local/updater-tests.log`、`.local/updater-native-tests.log` 和 `.local/updater-build-final.log`。发布工作流 YAML 已成功解析，未执行远端 CI。
