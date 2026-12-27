# Waven 桌面版发版手册（CNB + 自有公告牌）

最后更新：2026-12-03

本文是 Waven 桌面版的实际发版流程。目标是把安装包放在 CNB，把 1KB 左右的更新清单放在自己的服务器；用户下载安装包时不经过业务服务器。

## 1. 结构

```text
用户电脑上的 Waven
        │
        │ ① 请求更新清单（约 1KB）
        ▼
https://updates.dlowapi.me/dlowapi/electron-mac.yml   ← 自己的服务器
        │
        │ ② 清单里写的是 CNB 绝对地址
        ▼
https://cnb.cool/dlowapi/waven/-/releases/download/vX.Y.Z/...   ← CNB / 腾讯云
        │
        │ ③ 302 到 asset.cnb.cool
        ▼
用户的电脑
```

服务器只承担“公告牌”职责，正常发版不会消耗服务器的大文件流量。不要把 `.exe/.dmg/.zip` 放进 `/var/www/dlowapi-updates`，也不要在 Nginx 里做反代中转。

## 2. 固定参数

| 项 | 值 |
| --- | --- |
| CNB 仓库 | `dlowapi/waven` |
| CNB Release 页面 | `https://cnb.cool/dlowapi/waven/-/releases` |
| 公告牌基础地址 | `https://updates.dlowapi.me/dlowapi/` |
| 服务器 SSH | `dlowapi-11-24-new`（`154.219.96.81`） |
| 服务器目录 | `/var/www/dlowapi-updates` |
| Nginx 配置 | `/etc/nginx/conf.d/dlowapi-updates.conf` |
| 证书 | `/etc/nginx/certs/updates.dlowapi.me.crt` / `.key` |
| Waven 构建工作区 | `/Users/dlow/.codex/worktrees/waven-visual/dlow-pet-agent` |
| 主仓库 | `/Users/dlow/Code/GlassJelly/dlow-pet-agent` |

`Waven` 是当前 Mac 构建的 productName；发版脚本同时接受 `Waven-...` 和 `DLOWAPI-...` 文件名。

## 3. 一次性准备

### 3.1 DNS

在 Namecheap → `dlowapi.me` → Advanced DNS 添加：

| Type | Host | Value | TTL |
| --- | --- | --- | --- |
| A Record | `updates` | `154.219.96.81` | Automatic |

本机 DNS 可能被代理改写成 `198.18.x.x`，用 DoH 验证：

```bash
curl -sS -H 'accept: application/dns-json' \
  'https://cloudflare-dns.com/dns-query?name=updates.dlowapi.me&type=A'
```

返回里应有 `154.219.96.81`。

### 3.2 Nginx 静态目录

服务器上执行：

```bash
sudo mkdir -p /var/www/dlowapi-updates
sudo chmod 755 /var/www/dlowapi-updates

sudo tee /etc/nginx/conf.d/dlowapi-updates.conf >/dev/null <<'EOF'
# DLOWAPI desktop update feed. Managed separately from application sites.

server {
    listen 80;
    listen [::]:80;
    server_name updates.dlowapi.me;

    location ^~ /.well-known/acme-challenge/ {
        root /var/www/certbot;
        try_files $uri =404;
    }

    location / {
        return 301 https://$host$request_uri;
    }
}

server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name updates.dlowapi.me;

    ssl_certificate /etc/nginx/certs/updates.dlowapi.me.crt;
    ssl_certificate_key /etc/nginx/certs/updates.dlowapi.me.key;
    ssl_session_timeout 1d;
    ssl_session_cache shared:SSL:10m;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_prefer_server_ciphers off;

    location /dlowapi/ {
        alias /var/www/dlowapi-updates/;
        autoindex off;
        charset utf-8;
        types { text/yaml yml; text/plain txt; }
        default_type application/octet-stream;
        add_header Cache-Control "no-store, no-cache, must-revalidate" always;
        add_header X-Content-Type-Options "nosniff" always;
        limit_except GET HEAD { deny all; }
    }

    location / {
        return 404;
    }
}
EOF

sudo nginx -t && sudo systemctl reload nginx
```

注意：

- 这是独立的新配置文件，不修改现有站点。
- `nginx -t` 失败时不要 reload；删掉新文件再 reload 即可回滚。
- CentOS/RHEL 若 SELinux 为 enforcing，补：`sudo chcon -Rt httpd_sys_content_t /var/www/dlowapi-updates`。

### 3.3 HTTPS 证书（acme.sh）

服务器已有 acme.sh，不需要 certbot：

```bash
/root/.acme.sh/acme.sh --issue -d updates.dlowapi.me -w /var/www/certbot --keylength ec-256

/root/.acme.sh/acme.sh --install-cert -d updates.dlowapi.me --ecc \
  --key-file /etc/nginx/certs/updates.dlowapi.me.key \
  --fullchain-file /etc/nginx/certs/updates.dlowapi.me.crt \
  --reloadcmd "nginx -t && systemctl reload nginx"
```

检查续期：

```bash
/root/.acme.sh/acme.sh --list | grep updates
/root/.acme.sh/acme.sh --info -d updates.dlowapi.me | grep -E 'Le_Real|Le_Reload|Le_NextRenew'
```

acme.sh 的 cron 会自动续期；证书到期前不要忘记确认 `Le_NextRenewTimeStr`。

### 3.4 CNB 访问令牌

1. 打开 `https://cnb.cool/profile/token`
2. 添加访问令牌
3. 资源范围选“指定仓库”：`dlowapi/waven`
4. 权限至少：
   - `repo-code:rw`
   - `repo-release:rw`
5. 创建后立即复制 Token（只显示一次）

仅本次上传使用，建议设置较短有效期，用完立即删除。不要把 Token 写进仓库、脚本或文档。

本机临时保存：

```bash
printf '%s\n' '<CNB_TOKEN>' > /tmp/cnb-token
chmod 600 /tmp/cnb-token
```

用完执行：

```bash
rm -f /tmp/cnb-token
```

并回到令牌页面删除该令牌。

## 4. 每次发版的顺序

**顺序不能反：先传安装包，最后传公告牌。** 如果先传公告牌，客户端会在包还不存在时去下载，直接 404。

### 4.1 改版本号

在 Waven 工作区同时修改：

- `package.json`
- `apps/desktop/package.json`

版本号必须比当前离线版本高。同一个版本号不要重复发；要改内容就发新版本。

### 4.2 打包 Mac（0.5.0 示例）

```bash
cd /Users/dlow/.codex/worktrees/waven-visual/dlow-pet-agent

VERSION=0.5.0
OUT=".local/waven-${VERSION}-release"

DLOW_UPDATE_FEED_URL="https://updates.dlowapi.me/dlowapi/" \
  bun scripts/desktop.ts build --release --unsigned --dir --output-dir "$OUT"
```

这里用 `--dir` 只生成 `.app`，再由下面的命令手动做 zip/dmg。这样可以避免 electron-builder 同时生成 dmg+zip 时占用过多临时空间。

验证版本和更新地址：

```bash
APP="$OUT/mac-arm64/Waven.app"
plutil -p "$APP/Contents/Info.plist" | grep -E 'CFBundle(ShortVersionString|Version|Identifier)'
strings "$APP/Contents/Resources/app.asar" | grep -m1 '{"version"'
```

`build-info.json` 里应能看到：

```json
{"version":"0.5.0","preview":false,"updates":true,"updateFeedUrl":"https://updates.dlowapi.me/dlowapi/","updateSigned":false}
```

如果 `updates` 是 `false` 或 `updateFeedUrl` 是 `null`，说明打包时没有正确传入 `DLOW_UPDATE_FEED_URL`，不要发布。

### 4.3 生成 zip 和 dmg

```bash
cd "$OUT"
ditto -c -k --sequesterRsrc --keepParent \
  "mac-arm64/Waven.app" "Waven-${VERSION}-mac-arm64.zip"

ln -sfn /Applications "mac-arm64/Applications"
hdiutil create -volname "Waven" -srcfolder "mac-arm64" \
  -ov -format UDZO "Waven-${VERSION}-mac-arm64.dmg"

shasum -a 256 "Waven-${VERSION}-mac-arm64.zip" \
  "Waven-${VERSION}-mac-arm64.dmg" > SHA256SUMS.txt
```

检查：

```bash
ls -lh Waven-${VERSION}-mac-arm64.* SHA256SUMS.txt
unzip -p "Waven-${VERSION}-mac-arm64.zip" "Waven.app/Contents/Info.plist" \
  | plutil -p - | grep CFBundleShortVersionString
```

### 4.4 在 CNB 建 Release

在 `https://cnb.cool/dlowapi/waven/-/releases` 建一个基于 tag `v${VERSION}` 的 Release。

如果 tag 已经存在，直接建 Release；如果还没有：

```bash
# 仅示意，实际可在网页上创建 tag
# UI：Releases → 新建 Release → 选择/创建 tag v0.5.0
```

拿到 release id：

```bash
TOKEN="$(cat /tmp/cnb-token)"
RELEASE_ID="$(curl -sS \
  -H 'Accept: application/vnd.cnb.api+json' \
  -H "Authorization: Bearer $TOKEN" \
  "https://api.cnb.cool/dlowapi/waven/-/releases/tags/v${VERSION}" \
  | jq -r .id)"
echo "$RELEASE_ID"
```

### 4.5 上传安装包到 CNB

CNB 的附件上传是三步：申请预签名地址 → PUT 文件 → 确认。

<a id="cnb-route"></a>

#### 先用正式小附件试传

1. 先挑本次确实需要发布的附件，例如 Windows Setup 或两份大小接近的 blockmap。按下方流程逐个上传并确认。分别记录 HTTP 状态、字节数、耗时和平均上传速度。小文件受握手耗时影响大，结果接近时保留稳定线路。
2. 本机初次试传用 `curl -q -4 --noproxy '*'`。仅对该请求绕过代理，适用于跳转或预签名返回的存储域名。只写 `-4` 会继续使用 `https_proxy` 和 `all_proxy`。代理对照组去掉 `--noproxy '*'`，使用当前已有代理。不要为了发布修改系统代理或 GitHub 下载配置。
3. 直连持续明显更快就用它传后续大包。已启动的 PUT 无法原地换线路。切换前先看已传进度，只有从头重传更快才中断。先核对同一草稿下已确认的文件名、大小和 SHA-256，跳过一致的附件，再为缺失项申请新地址。不要同时往同名附件发两次 PUT。
4. 0.7.0 发版时，临时 Python 脚本只传了 `-4`，三个大包都连到本机代理 127.0.0.1:7897。在同一旧版安装包上交替测下载，直连约 108–149 KB/s，代理约 81–135 KB/s。下载受当时上行占用、CDN 和网络波动影响，不能据此推算 PUT 吞吐量。下次以当场试传为准。

下例的 `curl` 将预签名地址从标准输入读入。不要打印预签名地址、令牌和完整响应，也不要开启 shell 跟踪。

以下以 ZIP 为例。每次将 FILE 设为计划发布的附件名。

```bash
FILE="Waven-${VERSION}-mac-arm64.zip"
SIZE="$(stat -f%z "$FILE")"

set -eo pipefail
cnb_api() {
  printf 'Authorization: Bearer %s\n' "$TOKEN" | curl -q -fsS --proto '=https' -H @- "$@"
}
RESP="$(cnb_api -X POST \
  "https://api.cnb.cool/dlowapi/waven/-/releases/${RELEASE_ID}/asset-upload-url" \
  -H 'Accept: application/vnd.cnb.api+json' \
  -H 'Content-Type: application/json' \
  -d "{\"asset_name\":\"$FILE\",\"overwrite\":false,\"size\":$SIZE,\"ttl\":0}")"

UPLOAD="$(echo "$RESP" | jq -er .upload_url)"
VERIFY="$(echo "$RESP" | jq -er .verify_url)"

# 仅该次上传绕过代理。-q 应是 curl 的首个参数。
printf 'url = %s\n' "$(printf '%s' "$UPLOAD" | jq -Rs .)" |
  curl -q -4 --noproxy '*' --proto '=https' --fail --silent --show-error -K - \
    -H 'Content-Type: application/octet-stream' \
    -T "$FILE" -o /dev/null \
    -w 'PUT HTTP %{http_code} bytes=%{size_upload} time=%{time_total}s B/s=%{speed_upload}\n' || exit 1

case "$VERIFY" in
  "https://api.cnb.cool/dlowapi/waven/-/releases/${RELEASE_ID}/asset-upload-confirmation/"*) ;;
  *) exit 1 ;;
esac
cnb_api -4 --noproxy '*' -X POST \
  -H 'Accept: application/vnd.cnb.api+json' \
  -o /dev/null "$VERIFY" \
  -w '\nVERIFY HTTP %{http_code}\n'
```

正常上传和缺失附件重试均使用 `overwrite:false`。遇到同名文件先核对摘要，避免覆盖。

上传后检查附件列表：

```bash
curl -sS \
  -H 'Accept: application/vnd.cnb.api+json' \
  -H "Authorization: Bearer $TOKEN" \
  "https://api.cnb.cool/dlowapi/waven/-/releases/tags/v${VERSION}" \
  | jq '{tag_name, assets: [.assets[] | {name, size}]}'
```

匿名下载验证（必须退出登录或使用 `--noproxy`，不能只验证网页能打开）：

```bash
URL="https://cnb.cool/dlowapi/waven/-/releases/download/v${VERSION}/Waven-${VERSION}-mac-arm64.zip"

curl -sSIL "$URL" | grep -iE 'HTTP/|content-length|location'

# 断点续传
curl -sS -L -r 0-1023 -o /dev/null -w 'HTTP %{http_code} bytes %{size_download}\n' "$URL"
# 期望 206 和 1024 bytes
```

完整 SHA-256 校验（可选，耗时但最稳）：

```bash
curl -sSL "$URL" | shasum -a 256
# 与 SHA256SUMS.txt 对比
```

### 4.6 生成公告牌

```bash
cd /Users/dlow/.codex/worktrees/waven-visual/dlow-pet-agent

bun run release:feed \
  --cnb-repo dlowapi/waven \
  --tag "v${VERSION}" \
  --version "$VERSION" \
  --platform mac \
  --release-dir ".local/waven-${VERSION}-release" \
  --allow-missing-blockmap
```

说明：

- `--allow-missing-blockmap`：本次 `--dir` 流程没有生成 `.zip.blockmap`，客户端会退化为完整下载。要差分更新，需要用 electron-builder 的 zip 目标并生成 blockmap。
- 脚本会打印一个独立目录，里面有 `electron-mac.yml`、`SHA256SUMS.txt`、`upload-plan.json`。
- 只上传 `electron-mac.yml`，不要把 `SHA256SUMS.txt` 或 `upload-plan.json` 当作公告牌。

检查 `electron-mac.yml`：

```bash
cat .local/update-feed/<本次目录>/electron-mac.yml
```

应包含：

- `version: 0.5.0`
- `url` 是 `https://cnb.cool/dlowapi/waven/-/releases/download/v0.5.0/...`
- `sha512` 和 `size` 与安装包一致

### 4.7 原子发布公告牌

先上传为临时文件，再在同一目录改名：

```bash
FEED=".local/update-feed/<本次目录>/electron-mac.yml"

scp "$FEED" root@154.219.96.81:/var/www/dlowapi-updates/electron-mac.yml.uploading

ssh root@154.219.96.81 \
  'chmod 644 /var/www/dlowapi-updates/electron-mac.yml.uploading && \
   mv -f /var/www/dlowapi-updates/electron-mac.yml.uploading \
         /var/www/dlowapi-updates/electron-mac.yml'
```

验证：

```bash
curl -sS https://updates.dlowapi.me/dlowapi/electron-mac.yml
curl -sSI https://updates.dlowapi.me/dlowapi/electron-mac.yml | grep -i cache-control
# 期望 no-store
```

## 5. 验收

1. 在干净 Mac 上安装旧版本（例如 0.5.0）。
2. 保存一条对话/提醒，确认版本号。
3. 发一个 0.5.1，重复第 4 节。
4. 打开旧版本，等 15 秒或点“检查更新”。
5. 应看到更新按钮；点击后进入浏览器下载 DMG（Mac 未签名时是手动下载模式）。
6. 替换安装后确认版本变 0.5.1，对话/提醒/密钥仍在。
7. 再把公告牌临时指向不存在的版本，确认失败时保留错误提示和重试入口。

Mac 未签名（ad-hoc）说明：

- `spctl` 会拒绝，用户首次打开可能被 Gatekeeper 拦截。
- 可右键“打开”，或执行：
  ```bash
  xattr -dr com.apple.quarantine /Applications/Waven.app
  ```
- 未签名包不会自动安装更新；当前是“查到新版 → 打开浏览器下载 DMG → 手动替换”。不要对外承诺 Mac 自动安装。

## 6. 回滚

每次发布前保留上一份公告牌：

```bash
ssh root@154.219.96.81 \
  'cp /var/www/dlowapi-updates/electron-mac.yml /var/www/dlowapi-updates/electron-mac.yml.prev'
```

出问题恢复：

```bash
ssh root@154.219.96.81 \
  'cp /var/www/dlowapi-updates/electron-mac.yml.prev /var/www/dlowapi-updates/electron-mac.yml.tmp && \
   mv -f /var/www/dlowapi-updates/electron-mac.yml.tmp /var/www/dlowapi-updates/electron-mac.yml'
```

客户端在下载和安装前会重新读取公告牌，撤回后不会再用旧链接安装；但已经安装的版本不会自动降级，需要发一个更高版本的修复包。

## 7. Windows 的差异

Windows 包必须在 Windows 机器上构建（当前脚本按宿主平台出包）。

```powershell
$env:DLOW_UPDATE_FEED_URL = "https://updates.dlowapi.me/dlowapi/"
bun run desktop:release:unsigned
```

产物：

```text
Waven-<version>-win-x64.exe
Waven-<version>-win-x64.exe.blockmap
```

公告牌文件名是 `electron.yml`（不是 `electron-mac.yml`），生成命令：

```bash
bun run release:feed \
  --cnb-repo dlowapi/waven \
  --tag "v<version>" \
  --version "<version>" \
  --platform win \
  --release-dir "apps/desktop/release"
```

Windows 无证书时同样只做 SHA-512 完整性校验，不解决 SmartScreen 发布者警告。

## 8. 常见坑

- **公告牌地址写死进客户端**：`https://updates.dlowapi.me/dlowapi/` 确定后不要改；换服务器只改 DNS。
- **只允许 HTTPS**：生产包拒绝 `http://`，本地回环测试除外。
- **不要缓存 yml**：Nginx 必须返回 `Cache-Control: no-store`。
- **不要先发清单**：先传包并验证，再发清单。
- **不要复用 tag / 替换已上传字节**：要改内容就发新版本。
- **不要把安装包放业务服务器**：清单里的 `url` 必须是 CNB 绝对地址；否则会开始消耗服务器带宽。
- **Token 不要入库**：临时令牌用完删除，`/tmp/cnb-token` 用完 `rm`。
- **磁盘空间**：`--dir` + 手动 zip/dmg 比 electron-builder 一次出 dmg+zip 更省空间；本机磁盘紧张时先清理可重建缓存（如 Playwright 缓存），不要删用户数据。
- **Mac 文件名**：必须是 `Waven-<version>-mac-arm64.zip` / `.dmg`（或 `DLOWAPI-...`），发版脚本只认这个格式。
- **Mac 未签名**：ad-hoc 签名会被 Gatekeeper 拒绝，这是预期行为，不是打包失败。

## 9. 2026-12-03 Waven 0.5.0 发布记录

- CNB Release：`v0.5.0`，tag 指向 `4d0cdd1b`
- Mac 产物：
  - `Waven-0.5.0-mac-arm64.zip`（424,847,709 bytes，SHA-256 `33cc5adbb6cdb46487fd189e6b155b3c2b9425f81a2feb22e8c9b195e830e81b`）
  - `Waven-0.5.0-mac-arm64.dmg`（496,454,524 bytes，SHA-256 `d8158b1cb7460209ab2bfd7924e87231e58c0adb12bd264782614e0ac6740f98`）
- 公告牌：`https://updates.dlowapi.me/dlowapi/electron-mac.yml`，已发布；公网 `curl` 返回 200，`Cache-Control: no-store`
- 发布顺序：先上传 zip/dmg 并验证匿名 206，再原子替换清单
- 证书：Let's Encrypt ECC，`updates.dlowapi.me`，2027-03-03 到期，acme.sh 自动续期
- 验收状态：包与清单的可下载性、SHA-512、Range 206 已验证；0.5.0 → 0.5.1 真机更新闭环待验收
- 备注：0.5.0 是首个 Waven 版本；当前 Mac 包为 ad-hoc 签名，Gatekeeper 会拦截，更新方式为手动下载 DMG 替换

## 10. 2026-12-03 Waven 0.5.1 更新测试版

- 目的：验证 0.5.0 → 0.5.1 的检查更新、浏览器下载 DMG、手动替换链路
- CNB Release：`v0.5.1`，Release ID `2128501369224585216`
- Mac 产物：
  - `Waven-0.5.1-mac-arm64.zip`（424,847,733 bytes，SHA-256 `fa9b901ee12bcd6cc5ae45e18d575f7e0eeab3f4752bf22816dc67bbac1b6d53`）
  - `Waven-0.5.1-mac-arm64.dmg`（495,829,901 bytes，SHA-256 `4e65588740823c170e4986c629a2d918f243a8107096d5862c9650933cb699d6`）
- 公告牌：已切换到 0.5.1；客户端代码解析出的 `preferredDownloadUrl` 为 dmg
- 注意：0.5.1 只改了版本号；版本号改动尚未提交，tag `v0.5.1` 指向 `main` 的 `f6d4325`（0.5.0 源码）。正式发版前应提交版本号并重新打 tag。
- 验收：安装 0.5.0，打开后点“检查更新”，点击更新打开浏览器下载 0.5.1 DMG，手动拖入 Applications 替换，确认版本变为 0.5.1 且对话/提醒/密钥保留。
