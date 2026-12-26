# 自动更新配置与发版同步指南（服务器公告牌 + CNB 大仓库）

> 2026-12-03 更新：Waven 0.5.0 的实际发版流程（acme.sh 证书、CNB OpenAPI 上传、Mac zip/dmg、IPv4 直连）见 [waven-release-runbook.md](./waven-release-runbook.md)。本文保留早期方案说明；两者冲突时以 runbook 为准。

本文说明如何在**不申请代码签名证书**的前提下，把已经预置好的自动更新功能接到你自己的服务器域名和 CNB 公开仓库上。

## 整体结构（两块分开）

1. **公告牌（你的服务器 HTTPS 域名）**：只放 1~2 个 YAML 文本文件（含更新说明，大小随说明长度变化）：
   - Windows：`https://<你的域名>/<更新路径>/electron.yml`
   - macOS：`https://<你的域名>/<更新路径>/electron-mac.yml`
2. **大仓库（CNB 公开仓库 Release）**：放大安装包（`.exe` / `.dmg` / `.zip`）和差分对照表（`.blockmap`）。同时保留一份在 GitHub Releases 做备份。

---

## 首次准备（只做一次）

### 现在需要准备什么

| 功能 | 用途 | 是否需要付费 |
| --- | --- | --- |
| CNB 账号、公开仓库、Release 附件 | 放 Windows 安装包、Mac 安装包与 `.blockmap` | 以 CNB 当时的服务规则为准，先验证匿名下载可用 |
| 现有服务器上的 Nginx 静态目录 | 放更新公告牌，无需数据库或额外业务接口 | 已有服务器通常无需再买一台 |
| 域名解析与 HTTPS | 让客户端从固定地址读取公告牌；安全组和防火墙放行 443 | HTTPS 证书可使用免费证书，它与软件代码签名证书不同 |
| SSH/SCP 上传权限 | 同步公告牌文件 | 使用现有服务器账号即可，建议限制到更新目录 |
| GitHub Release（可选） | 保留安装包备份 | 不影响 CNB 主链路 |

当前不需要购买代码签名证书、开通 R2 或单独购买 CDN。等这些账号、地址准备好，再按照下面步骤接入；客户端无需获得上传凭据。

**没有云端也能先测**：本地测试覆盖清单请求、用户点击才下载、真实 HTTP 文件下载和 SHA-512 拒绝损坏文件、差分失败转完整下载、失败重试、更新撤回、换源、宿主可继续保存数据，以及升级前数据库备份。正式 CNB 的匿名直链、Range、下载速度和真正跨版本安装，仍须接入后验收。

### 第 1 步：建好 CNB 公开仓库
1. 登录 `cnb.cool`，新建一个**公开仓库**专门放安装包（例如 `<你的CNB账号>/dlowapi-releases`）。
2. 创建一个 Release 并上传文件；退出登录后验证附件直链能得到文件。不能只验证仓库页面能打开，也不要使用带临时鉴权参数或会过期的下载地址。

### 第 2 步：在你的阿里云服务器配一个静态目录（Nginx 示例）
在服务器建一个目录，例如 `/var/www/dlowapi-updates/`，给 Nginx 加上这段（确保已配好 HTTPS）：

```nginx
location /dlowapi/ {
    alias /var/www/dlowapi-updates/;
    autoindex off;
    # 清单文件不缓存，发新版后客户端立刻能看到
    add_header Cache-Control "no-cache, no-store, must-revalidate";
}
```

配置好后，记住你的**公告牌基础地址**，例如：
`https://你的域名/dlowapi/`

---

## 以后每次发新版本（4 步搞定）

### 第 1 步：改版本号
把根目录 `package.json` 和 `apps/desktop/package.json` 的 `version` 改成新版本号（例如 `0.5.0`）。

### 第 2 步：打包（把公告牌地址打进安装包）

**Windows（PowerShell）**：
```powershell
$env:DLOW_UPDATE_FEED_URL = "https://你的域名/dlowapi/"
bun run desktop:release:unsigned
```

**macOS（zsh / bash）**：
```sh
DLOW_UPDATE_FEED_URL="https://你的域名/dlowapi/" bun run desktop:release:unsigned
```

> 说明：
> - 正式包名称为 `Waven`，应用标识为 `com.dlow.pet-agent`。
> - 打包会自动生成安装包、`.blockmap`（差分对照表）以及默认的 `.yml`。
> - Windows 无证书时关闭 Authenticode 发布者校验，保留 HTTPS 与 SHA-512 完整性校验。部分系统、安全软件或企业策略可能拦截安装，不能保证只弹一次提示。SHA-512 验证包与公告牌一致，不等价于发布者数字签名。
> - macOS 无证书时使用临时签名并切换为「查到新版亮绿钮 → 点击打开浏览器下载 DMG 手动替换」；下载后可能受到 Gatekeeper 拦截，系统钥匙串也可能要求重新授权，需实机验证。
> - 将来正式分发前必须把实际公告牌地址打进安装包。未配置地址的本地包不具备可用的远程更新源。

### 第 3 步：一键生成指向 CNB 的公告牌清单
运行内置脚本，自动计算真实 SHA-512 / SHA-256、检查 `.blockmap` 存在且非空，并生成指向 CNB 的清单。脚本只接受符合正式 Waven 命名规则（兼容历史 DLOWAPI 产物）的产物，不会退而选用 Preview 包：

```sh
bun run release:feed \
  --cnb-repo <你的CNB账号>/<你的仓库名> \
  --tag v0.5.0 \
  --notes-file release-notes.md
```

脚本会在 `.local/update-feed/<版本号>-<本次随机标识>/` 生成独立目录，终端会打印实际路径：
- `electron.yml`（Windows 公告牌）
- `electron-mac.yml`（macOS 公告牌，如果目录里有 Mac 产物）
- `SHA256SUMS.txt`（可贴到 Release 说明里供用户核对）
- `upload-plan.json`（本次要上传的大文件、公告牌文件的精确清单）

先完成所有平台的产物校验才写出公告牌。每次目录独立，不会夹带上次或其他平台的旧公告牌。Mac 多架构产物应先合并到同一 release 目录，客户端将按自身 arm64 / x64 选择对应安装包；若没有匹配产物，不会推送另一种架构。此选择逻辑通过本地测试不代表 Intel Mac 已获实机支持认证。

### 第 4 步：先传大包，再更新公告牌（顺序别反！）
1. **先把大文件拖进 CNB Release**（tag 为 `v0.5.0`，顺手备份一份到 GitHub Release）：
   - Windows：`Waven-0.5.0-win-x64.exe` 和 **`Waven-0.5.0-win-x64.exe.blockmap`**
   - macOS：`Waven-0.5.0-mac-arm64.dmg`、`Waven-0.5.0-mac-arm64.zip` 和 `.zip.blockmap`
2. **先验证 CNB 直链**：匿名下载安装包并核对 SHA-256 与 `SHA256SUMS.txt` 一致；确认 `.blockmap` 也可匿名访问。不能把能打开 Release 页面当成安装包验证成功。差分下载是否可用要另测 Range 支持；不可用时会退回完整下载，不能承诺每次只下几十 MB。
3. **只上传本次 `upload-plan.json` 中列出的公告牌**。以下为 Windows 示例，将 `<本次生成目录>` 替换为终端打印的路径；先上传临时文件，再在服务器同一目录改名，使客户端看不到上传到一半的清单：
   ```sh
   scp <本次生成目录>/electron.yml <服务器账号>@<你的服务器>:/var/www/dlowapi-updates/electron.yml.uploading
   ssh <服务器账号>@<你的服务器> 'mv -- /var/www/dlowapi-updates/electron.yml.uploading /var/www/dlowapi-updates/electron.yml'
   ```
   Mac 使用相同方法精确同步 `electron-mac.yml`；本次没有生成 Mac 清单时，不操作服务器上的 Mac 文件。不要用 `electron*.yml` 通配符上传旧工作目录。
4. **验收后再推广**：确认 HTTPS 公告牌内容与本次清单一致，用隔离数据目录的旧版本实际完成一次下载、安装、重启，核对版本号、合成对话、提醒与测试密钥保留情况。不要直接拿日常使用的真实数据做首次演练。

---

## 本机先演练一遍（不上公网也能测）

如果你在正式上线前想在自己电脑上先看一遍真实效果，可以临时通过环境变量指定一个本地测试目录（例如 `http://127.0.0.1:8787/`）：

```powershell
$env:DLOW_UPDATE_FEED_URL = "http://127.0.0.1:8787/"
```

- 只要在 `http://127.0.0.1:8787/electron.yml` 放一个版本号大于当前版本的清单文件，启动应用后 15 秒（或到设置页点「检查更新」），顶栏左上角就会亮起绿色 **「更新」** 按钮。
- 生产构建默认**只允许 HTTPS**。测试时可在启动应用的同一终端设置上述运行时环境变量，只放行本地回环 HTTP；单独双击应用不会继承其他终端的临时设置。`DLOW_ALLOW_LOCAL_UPDATE_FEED=1` 只放宽构建脚本校验，不能替代应用启动时的上述设置。
- `bun test tests/updates.test.ts tests/update-ui.test.ts` 验证更新状态、发版清单与双语界面；`bun run test:electron` 验证真实宿主及 `electron-updater` 的本地 HTTP 下载与损坏校验。下载测试使用不会执行的测试字节，不会启动安装器，也不会读写日常用户数据。

---

## Windows 差分下载与磁盘空间

- Windows 客户端每次只请求一个连续字节区间，兼容不返回多段响应的 CNB 下载节点。旧版安装包或分块信息不可用、差分失败时，更新器会尝试下载整包。安装前仍须通过 SHA-512 校验。新策略随发起下载的客户端生效，旧客户端首次升级到修复版时仍可能下载整包。
- 即使网络只传输差分，更新器也需要在缓存盘重建完整的 EXE。下载前按清单中的完整包大小检查空间。已有匹配的待安装包可交给更新器重新校验。解压、安装和数据库备份还需要额外空间。
- 正式版启动后，仅清理 `%LOCALAPPDATA%\dlowapi-desktop-updater\pending` 中与运行版本匹配的安装包和对应元数据。保留上级目录的 `installer.exe` 与 `current.blockmap` 供下次差分使用。跳过预览版、隔离数据目录和链接到其他位置的缓存目录。该清理不扫描会话目录或数据库备份。

## 日常应急：换源与止血

- **更换下载源**：用同一版本、同一份安装包和新的 `--download-base-url` 重新生成清单，按上面的临时文件改名方法发布。客户端定时检查、唤醒补查或点击下载时会刷新地址；不会自动切换到未经公告牌授权的备用源。
- **撤回问题版本**：恢复上一份经过验证的公告牌。客户端发现更新后仍会继续检查，并在下载与安装前重新核对公告牌；撤回后不会再用缓存链接启动下载或安装。已在下载中的请求不会立即被服务器远程取消，但安装前会再验证。已经安装的版本不会自动降级，已在执行的安装也无法通过改公告牌撤销。
- **公告牌临时不可达**：后台检查保持安静；用户主动下载或安装时若无法重新确认公告牌，会保留错误提示与重试入口，等待恢复后再继续。
- **数据备份范围**：自动备份的是 SQLite 数据库，备份文件位于应用数据目录的 `before-update-*.sqlite`。它不包含独立会话文件、系统钥匙串或全部外部文件，也不代表已经实现完整回滚。

## 平台与验证边界说明

2026-12-02 本轮本地验收：TypeScript 检查通过；宿主测试 19/19、更新与界面等相关测试 15/15 通过；使用项目固定 Node 22.22.0 成功构建 Windows x64 无证书 NSIS 安装包、`.blockmap` 与更新清单，并核对真实安装包 SHA-512/SHA-256、内嵌公告牌地址及精确上传列表。该验收包使用 `.example.invalid` 占位地址，不用于正式分发；确定域名后须重新构建正式发布包。

- **Windows x64（无证书）** 用户提供的 0.6.1 实机记录显示，整包升级后会话、设置和已有数据库记录保留，提醒、自动化和工作区表当时为空。本次改动在 macOS 上用本地 HTTP 服务和样本字节验证了单段下载、整包回退和损坏包拒绝，用临时目录验证了缓存清理和空间不足的拦截。尚未在 Windows 上实测新版 CNB 差分下载、安装后清理及小安装器参数透传。
- **macOS（无证书）**：手动下载和架构选择经过本地逻辑及界面验证，本轮未做 Mac 原生构建或实机验收。以后配置正式 Apple Developer ID 签名与公证后，签名构建可进入自动更新模式，但仍需完整的 Mac 实机验收。
