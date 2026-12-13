# Waven 0.6.0 本地发布准备

仅适用于任务分支 `codex/waven-release-060`，工作树 `/Users/dlow/.codex/worktrees/waven-release-060/dlow-pet-agent`。本任务只授权阶段 A，不包含任何登录、SSH、上传或更新线上清单。

## 本次实现

- `bun run release:prepare` 只校验已经构建的完整 Mac arm64 候选文件。它不构建、不上传、不接受凭据、不发送网络请求。
- 复用 `prepareUpdateFeed`，生成一份 `electron-mac.yml` 和中英手动更新说明。兼容字段指向 ZIP，真实客户端解析器应选择 DMG。
- 拒绝 Preview、Lite、版本/架构混合、缺失或空 ZIP blockmap、链接归档、目录越界和同名替包。保留构建生成的 DMG blockmap。
- 从 Info.plist 和 asar 中读取身份、版本、更新配置。构建时嵌入 Git SHA、锁文件摘要和工具版本，准备时与干净源码核对。
- 不执行候选包内的 Node 来做版本探测。先校验签名及 arm64 架构，再复制候选 Node 和可信 Node 22.22.0 到专用临时目录，在副本上去签名并以固定标识重签，比较规范化后的完整文件摘要。仅去签名仍有 LINKEDIT 大小差异；此步骤不修改原始 Node、候选应用或隔离属性。
- 对 DMG 和 ZIP 分别做完整性校验、只读挂载/隔离解压、身份和签名检查，并比较应用文件摘要。ZIP 在解压前检查路径和链接。
- 每次校验写入独立的 `.release-attempt-*/status.json`，记录运行中、通过或失败；成功记录关联对应 attempt。复跑前保留旧记录为历史证据，失败不能留下当前有效的通过记录。成功时原子写出本地 `release-record.json`；生成清单后的失败会清理本次生成目录。人工与公网验收状态始终单独记录。
- 正式版 smoke 与 Preview 分开断言。使用真实 Updates 模块和本地回环清单覆盖同版、较高版、较低版、离线、重试与撤回。测试不得下载或安装，也不打开真实外部地址。

## 构建前置条件

1. Node 22.22.0、Bun 1.3.14、Apple Silicon macOS。
2. 任务分支已经本地提交，源码干净。正式构建现在会拒绝脏源码。
3. 为依赖、Chromium/Node/Pi、完整 app、DMG/ZIP 和隔离验收副本预留至少 12 GiB 可用空间（估算值；实际构建持续检查）。源码、临时目录和输出卷都要检查。
4. 不删除历史包、缓存或用户数据来腾空间，除非用户另行授权。不得动原 waven-visual 工作区的未提交版本改动。

首次因系统盘空间不足，只链接已有依赖做有限验证。接入外置 APFS 卷后，已在 `/Volumes/Mac/Waven-0.6.0-stage-A-991oib4p/source` 建立同提交的独立源码副本，并使用 Bun 1.3.14 成功执行完整 `bun install --frozen-lockfile`（1843 个包）。构建缓存、下载、TMPDIR 和日志均在该外置任务目录；原工作树与历史包保留。续跑时通过任务根的 `run-command.zsh` 执行命令，确认外置盘挂载后再操作。

## 空间解决后继续阶段 A

先检查本分支的阶段 A 验收记录，确认其源码提交未发生变化。本机任务目录有一份已校验 SHA-512 的 Bun 1.3.14 可执行文件，位于 `.local/toolchain/bun-1.3.14/bun`，没有修改全局 Bun。

```sh
cd /Users/dlow/.codex/worktrees/waven-release-060/dlow-pet-agent
export PATH="$PWD/.local/toolchain/bun-1.3.14:$PATH"
unset DLOW_UPDATE_FEED_URL
node --version
bun --version
df -h "$PWD" /private/tmp
git status --short
bun install --frozen-lockfile
bun run build
bun run typecheck
bun test --timeout 45000 ./packages ./tests
bun run test:electron
bun run test:browser
bun run test:electron:smoke

RUN_DIR="$(mktemp -d "$PWD/.local/waven-0.6.0.XXXXXX")"
OUT="$RUN_DIR/artifacts"
FEEDS="$RUN_DIR/feeds"
bun run desktop:release:unsigned \
  --feed-url 'https://updates.dlowapi.me/dlowapi/' --output-dir "$OUT"
bun run test:electron:smoke --packaged "$OUT/mac-arm64/Waven.app/Contents/MacOS/Waven"
```

不使用旧的手动 zip/dmg 打包方式，不使用 `--allow-missing-blockmap`。外置任务包装脚本会清空继承的 `DLOW_UPDATE_FEED_URL`，因此正式打包使用上面的显式 `--feed-url` 参数；校验时仍清空环境，防止环境变量掩盖漏配。

匿名读取线上清单仅用于发现并发发布，不涉及登录或写入。原始快照放 `.local/release-baseline/electron-mac.yml`；本次基线 SHA-256 为 `e691f4cec9869cc23220e18d98a708b092cf0bf6515d1be699df65b22a4fc0f7`。若已改变，先复核，不要更新常量来强行放行。

```sh
bun run release:prepare --version 0.6.0 --platform mac --arch arm64 \
  --release-dir "$OUT" --output-dir "$FEEDS"
```

结果为本地记录与清单路径。`readyForPhaseB` 默认是 false，因为工具的文件检查不等于 Finder 安装、真实旧版覆盖升级或公网首次打开验收。只有本地安装和升级等关键人工验收完成并记录证据后，才可向用户请求阶段 B 授权。

## 验收和限制

- 使用隔离数据目录/独立测试账户，不碰真实会话和系统凭据。正式版原生 smoke 使用本地回环更新源，协议测试另行清空环境并检验真实内嵌配置；两者不能互相替代。
- 沿用稳定数据目录和凭据服务 `com.dlow.pet-agent`，保留独立 Chromium。0.6.0 完整版不是 Lite，也不是 Preview。
- 保留 ad-hoc 签名。不移除隔离属性、不关闭系统保护、不提供终端绕过指令。Gatekeeper 首次打开与 codesign 完整性分开记录。
- 真实模型对话必须使用另行获授权的测试模型；没有可用模型时标记未测。
- `desktop.ts` 仍单独安装 staging 生产依赖，未对该树使用根锁文件 frozen install。根锁摘要证明所记录的根构建输入，不等于全部 staging 依赖可重复性；记录此限制。
- 阶段 B 必须另获授权，并核对本次记录和全部候选文件摘要。空间不足或本地升级未验收时，阶段 A 不通过，不进入阶段 B。
