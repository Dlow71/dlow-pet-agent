# 自动更新配置与发版同步指南（服务器公告牌 + CNB 大仓库）

本文说明如何在**不申请代码签名证书**的前提下，把已经预置好的自动更新功能接到你自己的服务器域名和 CNB 公开仓库上。

## 整体结构（两块分开）

1. **公告牌（你的服务器 HTTPS 域名）**：只放 1~2 个不到 1KB 的小文件：
   - Windows：`https://<你的域名>/<更新路径>/electron.yml`
   - macOS：`https://<你的域名>/<更新路径>/electron-mac.yml`
2. **大仓库（CNB 公开仓库 Release）**：放大安装包（`.exe` / `.dmg` / `.zip`）和差分对照表（`.blockmap`）。同时保留一份在 GitHub Releases 做备份。

---

## 首次准备（只做一次）

### 第 1 步：建好 CNB 公开仓库
1. 登录 `cnb.cool`，新建一个**公开仓库**专门放安装包（例如 `<你的CNB账号>/dlowapi-releases`）。
2. 确认是公开仓库，这样下载直链才能匿名直连。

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
> - 正式包名称为 `DLOWAPI`，应用标识为 `com.dlow.pet-agent`。
> - 打包会自动生成安装包、`.blockmap`（差分对照表）以及默认的 `.yml`。
> - Windows 无证书时已自动关闭强签名校验（改用 HTTPS + SHA-512 指纹校验）；macOS 无证书时客户端会自动切换为「查到新版亮绿钮 → 点击打开浏览器下载 DMG 手动替换」。

### 第 3 步：一键生成指向 CNB 的公告牌清单
运行内置脚本，自动计算真实 SHA-512 / SHA-256、检查 `.blockmap`，并把清单里的下载链接全部替换成 CNB 直链：

```sh
bun run release:feed \
  --cnb-repo <你的CNB账号>/<你的仓库名> \
  --tag v0.5.0 \
  --notes-file release-notes.md
```

脚本会在 `.local/update-feed/` 生成：
- `electron.yml`（Windows 公告牌）
- `electron-mac.yml`（macOS 公告牌，如果目录里有 Mac 产物）
- `SHA256SUMS.txt`（可贴到 Release 说明里供用户核对）

同时终端会直接打印出两份清单：哪些传 CNB，哪些传你的服务器。

### 第 4 步：先传大包，再更新公告牌（顺序别反！）
1. **先把大文件拖进 CNB Release**（tag 为 `v0.5.0`，顺手备份一份到 GitHub Release）：
   - Windows：`DLOWAPI-0.5.0-win-x64.exe` 和 **`DLOWAPI-0.5.0-win-x64.exe.blockmap`**
   - macOS：`DLOWAPI-0.5.0-mac-arm64.dmg`、`DLOWAPI-0.5.0-mac-arm64.zip` 和 `.zip.blockmap`
2. **再把 `.local/update-feed/electron.yml`（以及 `electron-mac.yml`）同步到服务器**：
   ```sh
   scp .local/update-feed/electron*.yml root@<你的服务器>:/var/www/dlowapi-updates/
   ```
   验证一下浏览器打开 `https://你的域名/dlowapi/electron.yml` 能直接看到内容，就正式上线了！

---

## 本机先演练一遍（不上公网也能测）

如果你在正式上线前想在自己电脑上先看一遍真实效果，可以临时通过环境变量指定一个本地测试目录（例如 `http://127.0.0.1:8787/`）：

```powershell
$env:DLOW_UPDATE_FEED_URL = "http://127.0.0.1:8787/"
```

- 只要在 `http://127.0.0.1:8787/electron.yml` 放一个版本号大于当前版本的清单文件，启动应用后 15 秒（或到设置页点「检查更新」），顶栏左上角就会亮起绿色 **「更新」** 按钮。
- 生产构建默认**只允许 HTTPS**，只有显式传入 `DLOW_ALLOW_LOCAL_UPDATE_FEED=1` 或运行时环境变量联调时才放行本地 `127.0.0.1`。

---

## 日常应急：换源与止血

- **CNB 临时抽风想切到 GitCode 或 GitHub**：不用重新打包！用 `--download-base-url` 重跑一遍 `bun run release:feed`，把新生成的 `electron.yml` 覆盖到你服务器，全网客户端下次检查立刻切源。
- **新版本发现严重 Bug 想止血**：把服务器上旧版本的 `electron.yml` 覆盖回去即可，还没更新的用户不会再收到问题版本。

## 平台与验证边界说明

- **Windows x64（无证书）**：已实现 `electron-updater` 完整链路（后台静默检查 → 顶栏绿色「更新」胶囊 → 用户点击才下载 → 自动备份 SQLite → 重启覆盖安装）；首次安装或升级可能弹出 Windows SmartScreen「未知发布者」提示。真机跨版本（如 `0.4.0 → 0.4.1`）升级需在你配置真实域名与 CNB 仓库后实测一次。
- **macOS（无证书）**：已实现后台静默检查、绿色「更新」胶囊与更新说明展示，点击后通过系统浏览器打开 CNB 新版 `.dmg` 手动替换；本机未在 macOS 实机复验。若未来申请 Apple Developer ID 签名与公证，构建时使用 `bun run desktop:build --release` 即可自动切换为全自动覆盖更新。
