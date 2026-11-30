# 桌面更新与无自建服务器分发方案

核对日期：2026-11-30（北京时间）。GitHub Releases 方案现已接入，并完成 macOS Apple Silicon 的隔离实机升级闭环；详见 [实施与验证记录](macos-updater-verification.md)。本文保留选型依据和后续设计，涉及镜像、完整快照、自动回退、多平台与正式发行签名的内容仍是规划。

## 1. 推荐决策

首版采用 **Tauri 2 官方 updater + GitHub Releases 附件 + 静态更新清单**。客户端直接访问 GitHub，不经过 DlowAPI / New API 或自建业务服务器。按需增加 **Cloudflare R2 公共桶与自定义域名**，由发布流水线复制相同签名产物，作为第二下载源。无需常驻更新服务。

应用程序与用户数据分别存放：更新安装包只替换应用代码、网页和内置运行环境；对话、设置、提醒、附件、技能和密钥继续使用原来的本机存储。数据格式变更通过版本迁移完成。分发服务不会接收用户对话或模型密钥。

第一阶段整包更新，Host、网页、Node、Pi、Chromium、搜索工具和许可清单作为一个版本发布。暂不单独热更新网页、Agent 或浏览器，也不自研二进制差分协议。

## 2. 分发方案对照

| 方案 | 带宽由谁承担 | 成本与限制 | 对本项目的判断 |
| --- | --- | --- | --- |
| GitHub Releases 直接分发 | GitHub | 官方说明：单附件小于 2 GiB，单次 Release 最多 1,000 个附件；Release 总大小与带宽用量无上限。网络可达性、平台政策与服务可用性仍适用。[S2] | 首选，当前仓库已公开，可直接提供匿名下载 |
| GitHub Releases + Cloudflare R2 镜像 | GitHub / Cloudflare | R2 标准存储 $0.015/GB/月；免费额度含 10 GB-month、100 万次 A 类与 1,000 万次 B 类操作；互联网出站流量免费，超额存储与请求计费。[S4] | 需要备用源时优先增加；不是国内下载速度保证 |
| 国内 OSS / COS 等对象存储 + CDN | 云厂商 | 可避免业务服务器承载下载，但仍可能有外网流量、CDN 与回源费用；OSS 官方明确列出相关收费项。[S11] | 国内用户规模或实测失败率确有需要时再采购 |
| Mac App Store / Microsoft Store | 商店 | 审核、签名、打包、权限与更新机制需按商店要求另做发行渠道。[S12] | 后续可评估；当前文件、命令、浏览器和电脑工具需要单独适配，不能视为直接上传即可 |
| 用户手动下载新安装包覆盖安装 | GitHub / 对象存储 | 接入成本低，仍需保持数据路径、身份和迁移兼容 | 首次接入更新器、离线安装和更新故障时的恢复入口 |
| 自建更新服务 + 自建服务器存放安装包 | 自建服务器 | 自行承担流量和运维 | 不采用，违背本次需求 |

补充边界：

- GitHub **Release 附件**与 GitHub Actions 构建 artifacts 不同。后者默认保留 90 天，下载涉及登录与访问权限，不适合作为终端用户长期更新地址。[S7]
- GitHub Pages 文档列有站点 1 GB 与每月 100 GB 软带宽限制；不拿 Pages 承载大安装包。[S8]
- GitHub REST API 匿名访问额度按来源 IP 计算，通常为每小时 60 次；客户端优先读取 Release 的静态 `latest.json`，不让所有用户频繁查询 REST API。[S3]
- GitHub Actions 构建费用与用户下载费用是两回事。公开仓库标准托管 runner 免费；更大 runner、私有仓库等另计。[S9]
- R2 生产下载使用自定义域名；`r2.dev` 官方定位为非生产用途。[S5] 域名直接绑定桶，无须反向代理经过业务服务器。
- 不将不受维护的第三方 GitHub 加速代理内置为默认更新源。若增加镜像，也使用自己控制的云存储账户及同一份签名产物。

例如实际压缩更新包若为 300 MB，1 万次完整下载约为 3 TB。这些下载都发生在 GitHub/R2 与用户电脑之间，不经过业务服务器。本次本机构建的 `.app` 未压缩体积约 781 MiB，不能直接把这一数字当成最终下载包大小；启用 updater 后还需实测压缩包大小、下载内存与安装临时空间。

## 3. 当前项目核对结果

| 检查项 | 当前代码事实 | 更新设计的影响 |
| --- | --- | --- |
| 应用身份 | `tauri.conf.json`：`com.dlow.pet-agent`，版本 `0.3.0` | 同一发行渠道保持标识符、安装类型和主程序身份稳定 |
| Preview 身份 | `tauri.preview.conf.json`：`com.dlow.pet-agent.preview` | 与正式版隔离，不能承诺跨渠道自动继承全部数据与凭据 |
| 用户目录 | `lib.rs::setup_app` 使用 `app_data_dir()`，允许开发环境用 `DLOW_PET_DATA_DIR` 覆盖 | 正常升级继续打开原目录，不按应用版本新建用户根目录 |
| SQLite | `companion.sqlite`，启用 WAL；保存设置、提醒、会话目录、附件索引、工作空间等 | 需要一致性备份、明确的 schema 迁移和未来版本拒写保护 |
| 对话原文 | Runtime 读写 `sessions/<id>.json`，文件内版本目前为 `1` | 除数据库迁移外，还需独立约定 transcript 格式兼容 |
| 附件与产物 | Host 的文件库根目录为用户目录下的 `files/` | 覆盖安装不可清理；备份/恢复也要保持索引与文件对应 |
| 技能 | 用户目录下 `skills/bundled`、`skills/local`、`skills/versions` 等 | 内置新版本与用户编辑版本按现有内容版本模型管理，不覆盖用户编辑 |
| 系统密钥 | 模型密钥与账户凭据通过 `keyring`，service 来自应用标识符 | 保持 service、条目名、provider 绑定规则和签名身份兼容 |
| 本地密钥模式 | `credentials/model-keys.json`，这是非加密的可选本机配置模式 | 原文件原位保留，不混入应用资源，不通过更新清单传输 |
| 外观偏好 | `appearance.ts` 的部分显示偏好存在 WebView `localStorage` | 保持 WebView 数据目录和 origin；不能仅凭 SQLite 保留就承诺全部外观偏好保留 |
| 内置运行环境 | `build-runtime.ts` 复制当前 `node`，固定 Node 22.22.0；浏览器与搜索工具按构建主机准备 | CI 必须校验 Host、Node、Chromium、rg/fd 的 OS/架构一致 |
| 现有更新能力 | 已接入官方 updater、签名公钥、设置入口、静态清单生成及本地发布工作流 | ARM Mac 隔离预发布已实机升级；稳定发布与 CI secrets 尚未启用，见验证记录 |

默认 macOS 用户数据目录按当前标识符通常为：

```text
~/Library/Application Support/com.dlow.pet-agent/
  companion.sqlite
  sessions/
  files/
  skills/
  credentials/model-keys.json   # 仅使用本地文件模式时
```

具体路径以 Host 的 Tauri 路径解析结果为准；Windows/Linux 不硬编码 macOS 路径。系统钥匙串中的凭据独立于以上目录存在。

### 必须先修正的数据版本问题

`Store::open` 现已在任何 journal/DDL 变更前检查 `user_version`，拒绝未来版本，旧库初始化前通过 Online Backup 备份，再事务执行兼容建表。这还不是完整的顺序 schema 迁移器：`IF NOT EXISTS` 不能修改已存在表的列结构。

应改成：先读取 `user_version` → 超过当前程序支持版本时拒绝写入并给出恢复说明 → 根据真实旧版本逐步迁移 → 每一步事务提交后推进版本。迁移前做快照，失败回滚；禁止通过删除数据库“修复”启动失败。启动时的 `runs` 表和技能表等其他建表入口也应一并纳入迁移清单。

### Preview 与正式版的特殊情况

当前跨标识符的 `import_legacy_settings` 只读导入部分旧模型设置，并将 `hasApiKey` 重置为 false；它不会完整复制对话、附件和密钥。若未来让 Preview 用户转正式版，需要独立的、用户明确发起的一次性导入流程。不能靠把产品显示名改成一样来实现数据继承，也不能偷偷从其他应用身份导出密钥。

### 系统密钥保留条件

“条目还在”和“新版应用无需再次授权即可读取”是两回事。macOS Keychain 访问涉及应用签名要求，Apple 文档说明系统通过代码要求识别应用更新。[S13] 应使用稳定的 Developer ID 身份、正确签名和公证，实测旧版保存、新版读取；临时签名开发包可能仍需再次授权。

同时固定 provider URL 规范化和 keyring 条目命名。当前模型密钥绑定来自规范化 URL 的 SHA-256；无迁移地改 URL 规则，也可能出现密钥存在但读取不到的情况。系统拒绝授权时不能把既有条目当成“丢失”而清空。

## 4. 发布产物与流水线

拟使用当前公开仓库作为稳定渠道：

```text
https://github.com/Dlow71/dlow-pet-agent/releases/latest/download/latest.json
```

该地址已写入正式配置，但目前只有隔离测试 Pre-release，没有稳定 Latest，因此正式入口暂不可用。隔离测试通过固定标签清单完成真实下载和安装，见验证记录。

Tauri 的 `bundle.createUpdaterArtifacts` 设为 `true`，注册 Rust updater 插件并配置公钥后，构建更新产物。[S1] 按 Tauri 2 当前文档：

- macOS：安装用 `.dmg`；自动更新用 `.app.tar.gz` 与对应 `.sig`。
- Windows：使用当前计划的 NSIS 安装器 `.exe` 与对应 `.sig`；不要照搬 Tauri 1 的 `.nsis.zip` 示例。
- Linux：若未来支持 AppImage，按其更新路径另做验收；现有 Linux 代码不等于已交付 Linux 安装与更新能力。

`latest.json` 至少提供版本与平台对应的 URL、签名；签名字段必须是 `.sig` **文件内容**，不是文件路径或 URL。[S1] 下载链接绑定具体不可变版本标签，避免下载安装过程中“latest”发生切换。

建议发布过程：

1. 固定 Bun、Node、Rust 与依赖锁文件，统一根包、工作区、Cargo 与 Tauri 版本；用 tag 触发发布构建。
2. 每个平台/架构使用相符的构建环境，先做 TypeScript 与行为验证，再打包和系统签名。首批只列入实际验收通过的平台。
3. 生成 updater 签名，在本机验证包与签名相符。构建检查拒绝缺少 Node、Chromium、搜索工具或许可清单的包。
4. 上传到 Draft Release；收齐全部目标产物后由一个汇总步骤生成完整清单，避免多个平台同时改写清单。
5. 若启用 R2，复制相同字节与 `.sig`，为镜像清单生成指向 R2 的 URL；对两边文件核对哈希。先上传版本产物，最后切换镜像清单。
6. 完成安装/升级验收后再发布稳定 Release，并明确设为 Latest。Preview 用独立清单/渠道，不依赖稳定版 `releases/latest` 自动发现预发布。

官方 `tauri-action` 能上传产物、签名与 updater JSON，也支持指定发布仓库。[S6] CI 实施时固定经过核对的 action 版本/提交，不直接跟随可变开发分支。若以后源代码仓库转私有，可保留单独公开的发布仓库；用户下载不需要内置 GitHub PAT，跨仓库上传凭据只在 CI 中使用。

### 当前不能直接照抄通用多平台 CI

现有脚本复制的是构建主机正在运行的 Node，Playwright 和 rg/fd 也按主机平台准备。仅在 Apple Silicon 上增加 `--target x86_64-apple-darwin` 会有打出 Intel Host 却夹带 ARM 运行环境的风险。首版采用相符架构的构建主机；如果改为交叉构建，就必须显式下载目标架构的全部内置二进制并检查架构。Universal Mac 需要额外解决所有依赖的双架构选择，不能仅给 Rust 加 `universal` 就宣称完成。

Windows 还包含 WebView2 离线安装器，须测量最终附件大小、NSIS 同类型覆盖安装行为及系统签名。macOS 包含 Node/Chromium 等嵌套代码，须对完整成品核验签名、公证及首次联网下载后的 Gatekeeper 行为。[S14][S15]

## 5. 客户端按钮与更新流程

设置中的“关于与更新 / About & Updates”显示当前版本、检查更新、更新说明、下载进度和“重启并更新”。界面支持中英文。检查更新无需模型服务可用、用户登录 New API 或读取模型密钥。

更新由 Rust Host 负责：前端只调用产品定义的命令和订阅进度，不获得任意 URL 下载执行能力；远程网页和 Agent 工具不能触发安装。更新清单/安装链接不进入模型上下文。

已实现的 Host 命令：`check_update`、`download_update`、`install_update`、`get_update_status`。Host 保存经过检查的候选更新，不接收前端传入的任意安装器路径或公钥。

正常流程：

```text
检查静态清单 → 比较版本、渠道、OS/架构
→ 下载更新包 → 验证签名 → 等待用户点击“重启并更新”
→ 阻止新任务进入 → 等待现有模型/工具/文件写入结束
→ 停止 Runtime、浏览器与电脑工具 → 保存草稿与待持久化设置
→ 在短暂写入屏障内完成一致性快照
→ 执行平台安装与重启
→ 新版启动先做版本检查/必要迁移 → 打开原对话和数据
```

下载可以在工作时进行，安装不在模型正在生成、文件正在写入或命令尚未退出时进行。当前已有忙碌状态、admission 和 `Runtime::stop`，可以复用，但安装必须持有完整的准入控制，不能只做一次 `is_busy` 判断后放开新任务。

桌面宿主重启期间提醒调度会暂时停止；新进程启动后处理到期项，并依靠已保存的发生记录避免重复通知。不能承诺更新时程序退出仍能准时弹提醒。设置草稿与当前对话输入也应纳入重启前保存，不能只保留已经提交的历史消息。

检查失败应显示“暂时无法检查更新”，而不是“已是最新版”。下载或签名校验失败不进入安装；已有应用继续运行。网络请求设置超时、重试与退避，自动检查低频进行，手动按钮始终可用。

### 备用源必须覆盖文件下载失败

配置多个清单 endpoint 不等于更新包下载也会自动切镜像。已核对官方文档与 updater 的 `v2` 分支实现：拿到有效清单后，会使用所选更新对象的下载地址；清单已成功返回而安装包地址不可达时，需要产品额外选择备用源。[S1][S16]

实现时分别处理“清单请求失败”和“包下载失败”。备用源只能来自内置受控配置，保持同渠道、目标架构、预期版本与产物签名验证；不能因镜像失败跳过验证。不同源暂时不同步时明确展示版本并重新检查，不能静默安装其他旧版本。

R2 与 GitHub 均需在目标用户网络实测 DNS、TLS、重定向与大文件下载。两者都失败时提供手动下载说明；不把“境外免出站费”写成“国内一定高速”。

## 6. 数据迁移、备份与恢复

### 一致性备份

SQLite 当前采用 WAL，不能在运行中只复制 `companion.sqlite`。SQLite 官方指出 WAL 可能包含已提交数据，脱离 WAL 复制主文件可能丢数据或损坏；应使用 Online Backup API，或在可靠停写、checkpoint 与连接关闭后执行一致性复制。[S10]

本产品同时有 SQLite 索引、JSON 对话和文件库，因此数据库单独在线备份不足以保证跨存储一致。安装前暂停全部相关写入（包括提醒调度和技能操作），再建立数据库、会话和文件索引对应的快照。备份空间不足时停止安装并说明原因；不删旧数据换取安装空间。

建议由 Host 维护同机恢复目录和完成标记，记录原程序版本、schema 版本、transcript 版本与文件清单，校验备份完整后再标记完成。迁移前保留一份完整快照；相同文件可以采用经验证的文件系统克隆或其他快照方式节省空间，避免无保护的硬链接导致备份随原件被改写。清理策略只处理已确认完成且超过保留范围的旧备份。

系统钥匙串凭据正常升级原位使用，不导出成明文备份。如果未来确需迁移本地密钥文件，在 Host 内做单独的同机原子替换和权限保留，不放进普通诊断包、Release 或远端备份。

### 迁移兼容

- 数据库迁移由 Host 执行，按照受支持的旧版本逐级推进，并可重复启动；跨多个版本也必须测试。
- transcript 迁移由 Runtime 负责，读取前检查文件版本，优先保持旧字段可读并采用增量兼容写法。不能简单将未知文件强制转换为当前结构。
- Host/Runtime 的协议版本当前为 `1`，应用资源整包更新可减少混版，但仍需启动握手和包内版本核对，发现混版时停止执行。
- 已保存的权限保持原语义；新能力、新权限默认按现有准入要求申请，不因升级自动扩大授权。
- 已有用户编辑技能、附件与外部工作空间不随应用包覆盖。对用户选中的外部项目也不做更新清理或快照回写。

### 不承诺插件自动健康回退

Tauri updater 负责检查、下载、签名验证与平台安装，不等于已实现“新版启动失败后，程序与所有数据自动回退”。本项目还需要额外设计启动成功标记、迁移失败恢复入口和旧安装器保留策略。

首版建议做到：迁移失败停止写入并提供同机备份恢复；保留可下载的上一稳定版；尽量采用向后兼容的增量迁移。新版本已经产生新对话后，恢复整个旧快照会丢失升级后的内容，必须在恢复前保留现状并向用户说明，不能自动覆盖。

Tauri 默认只接受更高版本。[S1] 有问题的版本优先发布更高版本号的修复版；不要为了应急而全局放开任意降级。旧版遇到更高 schema 也必须拒写。完全自动健康回退应作为独立能力验收。

## 7. 签名与密钥责任

这里涉及三种不同用途的密钥：

| 种类 | 用途 | 保存位置/规则 |
| --- | --- | --- |
| Tauri 更新签名私钥 | 证明下载包来自本产品发布者 | 仓库外安全保管、离线备份；CI secrets 注入。公钥编译进应用 |
| Apple / Windows 代码签名凭据 | 系统身份、分发信任和平台安装体验 | 独立的开发者凭据与发布环境；不能用 updater 签名替代 |
| 用户模型 API Key / 账户凭据 | 用户自己的模型与账户访问 | 继续留在 Host 管理的系统凭据库或明确选择的本机文件中，与更新分发无关 |

Tauri updater 强制要求签名；丢失原更新私钥会影响已安装客户端继续接受新版本，应在第一次向用户分发前完成安全保管。[S1] 私钥不写进仓库、安装包、命令参数、日志或模型上下文。需要轮换时，在旧信任链仍可用时设计迁移，不能直接换公钥后假设旧客户端会接受。

## 8. 实施顺序与验收门槛

1. **数据基础**：集中 schema 迁移、未来版本拒写、transcript 版本策略、一致性备份与恢复；先用历史样本验证数据不丢。
2. **首个更新版本**：接入 Rust updater、固定发行身份和公钥、中英更新界面、任务排空与重启。现有无更新器版本只能手动安装一次，之后才能应用内更新。
3. **正式发布流程**：平台签名与公证、相符架构的自包含包、Draft 收齐后发布、GitHub 静态清单、至少两个连续版本的升级实测。
4. **第二下载源**：目标网络实测后添加 R2，验证清单和下载两层切换、镜像延迟和签名一致性。
5. **后续按证据优化**：下载量和耗时确有必要时，再评估组件分发或差分更新；不把 Tauri updater 默认视为增量下载器。

更新专项验收至少覆盖：

- A 版本保存中文/英文会话、归档、提醒、附件/产物、工作空间、用户技能、外观偏好和两种密钥存储；从真实安装目录升级 B 后逐项核对。
- 系统凭据用隔离测试身份验证，检查新版能读、拒绝授权时不删除；测试不打印真实凭据或调用付费模型才能通过。
- 同 schema 升级、跨 schema 升级、跳版本升级、未来 schema 拒写、损坏 transcript 不被覆盖。
- 网络断开、返回错误清单、安装包篡改、磁盘不足、下载取消、安装/迁移中断；失败不能显示成功。
- GitHub 清单成功但包下载失败后切换 R2，两个源版本不一致、已是最新版、平台不支持，以及预发布渠道隔离。
- 长任务期间只下载不安装、待保存草稿恢复、子进程确实退出、更新期间到期提醒在重启后去重处理。
- Windows 真实 NSIS 覆盖安装、普通用户权限与 WebView2；Mac Apple Silicon/Intel 分别做安装、签名、Node/Chromium 启动和升级验证。

## 9. 本次核验记录

- 已检查项目的 Tauri 配置、Host 用户目录、SQLite 初始化、凭据命名、Runtime 对话持久化和构建脚本；只新增本方案文档，不接入虚假的更新按钮。
- `gh repo view` 确认 `Dlow71/dlow-pet-agent` 当前为公开仓库；`gh release list` 结果为空。本次没有发布任何 Release 或上传产物。
- 官方 updater 文档、GitHub 分发/费用文档、R2 定价/公开桶文档、SQLite WAL/备份文档和 Apple 签名说明已通过网络读取核对。updater 源码核对来自可变 `v2` 分支，正式实现应以锁定的实际依赖版本再次确认 API 与失败行为。
- `bun run typecheck` 通过。
- `bun run test`：32 通过、1 失败。失败在既有 `tests/workspace-ui-check.ts` 的 Computer Use 设置交互；单独复跑也失败，分别观察到复选框/“未就绪”状态等待超时。本次未修改该功能或测试。
- `bun run desktop:build`：前端生产构建及运行环境准备通过；第一次原生 release 编译因 `No space left on device` 失败。测试退出后顺序重试成功，生成 `apps/desktop/src-tauri/target/release/bundle/macos/DLOWAPI.app`，构建报告体积 781.13 MiB；`file` 检查 Host 与内置 Node 均为 macOS arm64。本次未启动该成品做升级验收。
- 本次没有进行任何 A→B 原生自动更新测试。Apple Silicon 以外平台，以及系统签名、公证、凭据跨正式版本读取、镜像可达性和故障恢复均未验证。

## 10. 官方资料

- [S1 Tauri Updater：签名、产物、静态清单、安装和版本比较](https://v2.tauri.app/plugin/updater/)
- [S2 GitHub Releases：附件数量、大小与带宽](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases)
- [S3 GitHub REST API 限流](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)
- [S4 Cloudflare R2 定价](https://developers.cloudflare.com/r2/pricing/)
- [S5 Cloudflare R2 公共桶与自定义域名](https://developers.cloudflare.com/r2/buckets/public-buckets/)
- [S6 tauri-action 官方说明](https://github.com/tauri-apps/tauri-action)
- [S7 GitHub Actions artifacts 下载与保留](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts)
- [S8 GitHub Pages 限制](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits)
- [S9 GitHub Actions 计费](https://docs.github.com/en/billing/concepts/product-billing/github-actions)
- [S10 SQLite Online Backup API](https://sqlite.org/backup.html) / [WAL 文件与备份要求](https://sqlite.org/wal.html)
- [S11 阿里云 OSS 流量费用](https://www.alibabacloud.com/help/en/oss/product-overview/traffic-fees)
- [S12 Tauri 多渠道分发](https://v2.tauri.app/distribute/)
- [S13 Apple TN2206：代码要求、Keychain 与更新身份](https://developer.apple.com/library/archive/technotes/tn2206/_index.html)
- [S14 Tauri macOS 签名与公证](https://v2.tauri.app/distribute/sign/macos/)
- [S15 Tauri Windows 签名](https://v2.tauri.app/distribute/sign/windows/)
- [S16 官方 updater 实现，v2 可变分支](https://github.com/tauri-apps/plugins-workspace/blob/v2/plugins/updater/src/updater.rs)
