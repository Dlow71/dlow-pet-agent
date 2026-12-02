# M5 超级进化联合交付报告

验收日期：2026-12-02；分支：`feat/pi-sdk-platform`；基线：M4 `ec78c40de6127f6c2c8c0d1b68408c47d2d126f1`。

## 一、阶段提交与交付范围

| 阶段 | 提交 | 交付内容 |
| --- | --- | --- |
| M5-A | `794c5d95b1239f3115cae259ba738a4a3e440b85` | 多模型凭据懒加载、三阶段熟考专家团、3 个社区在线精选 |
| M5-B | `9ffdc47e7d455a6630ef876591685cc2dd0d4dca` | SQLite v5、定时值守、Host 摘要、技能草稿签收与 `/learn`、桌面集成 |
| M5-C | 本报告所属提交，执行 `git log -1 --format=%H -- docs/milestones/m5-final-report.md` 获取完整 SHA | 审批造插件、审批 SHA 固定、回合后自动重载、双语窄屏、成品终验 |

M5-C 的完整 SHA 在最终交付消息中给出；报告不嵌入自身提交 SHA，以保持三个阶段各一次提交。A/B 均已先通过专项、全量测试、Electron 测试、类型检查和构建再提交。B 保留并集成此前工作区已有的桌面主题及更新基线，没有恢复或覆盖用户文件。

本次用户明确要求保留但不提交的自动更新增量，与 HTML 原型均排除。为让验收包对应本次提交内容，使用 `9ffdc47` 导出独立目录，仅叠加 M5-C 明确文件；Host 中交织的更新安装锁方法也排除，原工作区不修改。提交前逐文件核对暂存区 Git blob 与此验收目录一致。工作区因此允许保留这些用户指定的未提交差异；M5 自身无遗漏。

## 二、五大架构护栏实证

| 护栏 | 最终实现与实证 | 结果 |
| --- | --- | --- |
| 多模型懒加载凭据 | `registerLazy` 首次请求才 resolve，同行并发共用 Promise；Host 主模型预检，其余只传路由元数据；`multi-model-proxy` 与专家团探针检查未使用供应商零加载、实际供应商才加载、Runtime/请求体无测试真实 Key | 通过 |
| 定时互斥与无人值守 | SQLite v5 升级前备份保留 WAL 中旧提醒；前台忙/设置待落盘/更新中排队；先推进下一次时间，错过多日最多补偿一次；Run Now 独立会话不改前台会话；20 轮/40 工具/5 分钟，禁电脑、默认禁 shell、交互立即拒绝/取消。专项显式开启 full 后仍验证安全策略 | 通过 |
| 今日摘要零越权 | Host 投影过去 24h 非归档、非自动化会话，提取诉求/最终结果/纠错与失败摘要，脱敏并限制 24 KiB；Runtime 仅接收注入摘要，扩展不获得任意跨会话读取接口；password 与 Host Key 不出现在输入中，自动化自身不回灌 | 通过 |
| 技能先签收后启用 | Host 只写单个 ≤64 KiB 的标准 SKILL.md，检查名字/frontmatter/控制字符/密钥，拒绝 scripts/files；夜间强制 pendingReview/off；普通 mode 操作不能绕过签收；前台 `/learn` 由用户编辑并绑定准确内容哈希后启用。非法名称、超限、脚本负面测试保留 | 通过 |
| Forge 强制审批与安全热载 | 真实目录限当前 cwd/agent-workspace，拒应用私有目录、系统目录、Git 元数据和链接逃逸；复用 Tarball 全量归档校验，拒 scripts、外部依赖、原生文件等；full 也逐次审批，批准后重新验证 SHA；仅回合结束后 reload，期间阻止前台新任务抢入；拒绝与篡改均无安装残留 | 通过 |

### 专家团执行闭环

`/council`、`/contemplate` 与 `convene_expert_panel` 均已接入：三专家独立并行熟考 → 黑板并行交叉质询 → Captain 裁决。实证官实际读取测试项目文件，越界、`.git`、符号链接逃逸被拒绝。覆盖单/多模型自动适配、单专家失败降级、Widget/状态更新、JSONL 持久化和取消；每专家 8 轮/12 次只读/90 秒，总 180 秒。使用公开 Pi API，无 TUI 降级。

### Forge 执行闭环

专项通过正常 Agent 工具逐步写入标准 package.json、index.js、CHANGELOG，再实际运行原生 `node --check`，调用 `install_forged_plugin`。第一次 full 模式拒绝，源码保留但安装/缓存无新增；第二次批准，真实归档、SHA、原子发布、登记并自动重载。下一轮 `/double-number 7` 真实通知 14（不调用模型），随后调用生成的 `real_forge_tool`，JSONL 真实记录 `COMPUTED_VALUE=42`。

延迟重载回归明确验证：`mainBusy=false` 时才发 reload；reload 未完成时 Host 仍 busy，前台发送被拒绝；完成后新命令进入 runtimeCommands。审批后篡改、cwd 外目录、junction、私有目录、scripts、外部依赖、`.npmrc`、`.node`、嵌套链接与 node_modules 均被拦截。原 M3 的 13 类恶意归档回归仍全绿。

## 三、离线精选与社区推荐

以下 5 包均为 `1.0.0`，构建生成确定性 `.tgz` 与 curated SHA，并在成品 Runtime 中再次核对：

| 离线包 | SHA-256 |
| --- | --- |
| dlow-plan-mode | `8ace6536bed9af210683e51d79215dd7f4dcf55076c6aae8825d02aa4c9ab35e` |
| dlow-git-checkpoint | `59b65e3750b628597cb0e93df75f7bd7c7a1f7f5c369e6f2b103e8a43d8acbeb` |
| dlow-expert-panel | `83cba0ca32d8c5efec91bf00151e08c1912802329dfc81ee3dad0c9353b1d748` |
| dlow-skill-learner | `e9759615041e677839c9c067b864700fdc25cdb298f6b4b38f654bbf60211f55` |
| dlow-plugin-forge | `efba521425f07aab1b380dc0c559b9c87b7093c99673e63d3e8c86b745586a7e` |

在线社区精选不打入离线包。A 阶段实际从 registry 下载、核验、在无 npm/git 的安装 PATH 下加载，得到如下结果：

| 来源 | 实测 SHA-256 | 静态兼容等级 / 注册命令 |
| --- | --- | --- |
| `npm:pi-native-swarm@1.2.0` | `9d44fadb1b01d079397baa950b6d4a5370f963f0f279c2130f604e5fd5eb3684` | desktop-partial / swarm |
| `npm:pi-team-mode@0.1.9` | `9c0162777222bcc9e16db82188ed4ef7513a16ad098b66fe1ec3f800f8af83ae` | desktop-partial / team |
| `npm:pi-sleep-agent@0.8.23` | `a4e7c68ebd7a61443fb5537d991400e82a2022eaf1cb50f82784a854103e3d70` | desktop-full / sleep |

此处只证明社区包实际安装及加载，不宣称其全部多 Agent 业务或终端功能已经通过桌面验收。

## 四、阶段门禁与最终成品

| 阶段 | 专项与门禁结果 |
| --- | --- |
| A | 类型/构建通过；专项 3 pass；全量 79 pass、0 fail、735 expect；Electron 17 pass；社区安装加载实测通过 |
| B | 类型/构建通过；自动化与学习专项 1 pass；全量 86 pass、0 fail、784 expect；Electron 17 pass |
| C | 类型/构建通过；Forge 专项 1 pass；全量 88 pass、0 fail、786 expect、40 files（159.12 秒）；Electron 17 pass；开发与成品真实窗口烟测、NSIS、仓库外 Runtime 均通过 |

最终终验依次执行：

1. `bun run typecheck`：退出码 0。
2. `bun run build`：退出码 0，重打 5 个离线包；Vite 有现存大 chunk 提示，无构建失败。
3. `bun test tests/plugin-forge.test.ts`：1 pass、0 fail（4.41 秒）。
4. `bun run test`：88 pass、0 fail（159.12 秒）。
5. `bun run test:electron`：17 pass、0 fail（4.43 秒）。
6. `bun run test:electron:smoke`：`passed:true, packaged:false`，真实 Electron 窗口与 IPC/Pi/Office、MCP、Fork、浏览器、PTY、取消、退出清理全部通过。
7. `bun run desktop:preview`：退出码 0，生成 Windows x64 未签名 NSIS 和 win-unpacked。
8. `bun scripts/verify-packaged-runtime.ts`：将成品 Runtime 复制到仓库外，使用复制的 Node 22 执行探针；5 个离线 SHA 一致、plan/checkpoint（含非 Git）、专家团、learner/Run Now、Forge、真实 MCP direct/deferred/Codemode 均通过。Host 探针由测试工程打包，模型使用 SSE fixtures；Runtime 依赖从仓库外成品解析。
9. `bun scripts/smoke-electron.ts --packaged <成品 exe>`：完整程序复制到仓库外后运行，`passed:true, packaged:true`；验证 5 个离线包实际安装热载、新命令、MCP 真实求和 42、引擎状态、Office 产物、PTY、隔离页面、取消与自有 Runtime/MCP 退出清理。

第 9 项首次在 C 盘 Temp 复制时遇到 `ENOSPC`，未启动程序；改用新建的 `F:/dlow-m5-acceptance-IuoSYE` 作为该次进程的 TEMP/TMP/TMPDIR 后完整通过。没有改系统环境，也没有删除用户既有文件。临时复制副本由烟测脚本自身回收。

### 最终成品定位

- NSIS：`apps/desktop/release/m5-final-20261202/DLOWAPI Electron Preview-0.4.0-win-x64.exe`。
- 大小：`357687037` 字节。
- SHA-256：`e028504a93d148723adde051acfd2d7d924c8204a980f1298cc04a56cb727ea0`。
- 可直接运行的同构目录：`apps/desktop/release/m5-final-20261202/win-unpacked/`。
- 此目录从通过验收的独立构建复制，已再次比较安装包 SHA；离线包 SHA 以上表和最终成品 curated.json 为准，不能拿不同工作区原始行尾字节生成的开发包 SHA 代替。
- 原始终验日志：`.local/m5-evidence/c-final-{typecheck,build,special,tests,electron,smoke,preview,packaged-runtime,packaged-smoke}.log`；UI 截图：`.local/m5-evidence/final-ui/`。

正式终验以排除更新增量的独立目录执行日志为准，日志位于 `.local/m5-evidence/c-final-*.log`。原工作区包含更新增量的额外测试曾为 95 pass，但不计入 M5-C 最终验收数量。开发期烟测曾被旧“两包”固定断言拦截；已修订为明确验证 5 个离线包、3 个社区条目与新命令，并从类型检查重新顺序执行全部门禁，没有跳过失败检查。

英文/中文、1280px/390px 覆盖 Run Now、全文预览后签收、Forge 预填和审批文件/权限/代码详情；无水平溢出、无 pageerror。该 UI 专项使用显式 Renderer fixtures；Host 与 Runtime 的实际执行由各原生探针承担，证据不混用。

## 五、平台边界与终审状态

- 本轮平台：Windows x64、Node 22.22.0、Pi SDK 1.6.1、Bun 1.3.14、Electron 44.7.0。
- 模型使用本地 HTTP/SSE 模拟响应；Pi SDK、代理、数据库、文件、shell、安装/热载及 stdio MCP 都实际执行。未使用生产付费模型验证专家结论质量，也未承诺固定 30 秒生成。
- NSIS 为未签名预览；本轮运行验收对象为 win-unpacked 及其仓库外副本，未执行系统级安装、卸载或生产自动升级。
- macOS/Linux、其他 CPU 架构、干净 Windows、正式签名/公证、生产 OAuth/HTTP MCP 未在本轮验证。
- 本阶段保留 Tarball 纯 JS 安装路径，没有手写递归 npm 依赖解析器、复杂 cron 或复杂分支树。
- 自动更新增量、更新专项及 HTML 原型按用户要求保留在工作区、排除提交。未推送、发布或进入下一阶段；等待总架构师终审。
