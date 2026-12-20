# SSH 一键初始化 / SSH bootstrap

这个独立命令用服务器密码完成一次 SSH 登录，在本机生成专用 Ed25519 密钥，把**公钥**追加到远端账户的 `~/.ssh/authorized_keys`，然后建立全新连接验证密钥登录。私钥保留在本机。它不依赖桌面程序，也不修改服务器的 SSH 服务配置。

This standalone command uses the account password for initial SSH access, generates a dedicated local Ed25519 key, appends its **public key** to the remote account's `~/.ssh/authorized_keys`, then verifies a fresh connection using that key. The private key stays local. No desktop application or server SSH configuration changes are required.

## 使用 / Usage

本机需要 Bun 和 OpenSSH（`ssh`、`ssh-keygen`）。服务器需要已启动 SSH、开放端口，且该账户允许密码登录及公钥登录，能运行 POSIX `sh` 和 `awk`。首次安装不支持短信、验证码或其他交互式多因素认证。

The local machine needs Bun and OpenSSH (`ssh`, `ssh-keygen`). The server needs a reachable SSH service, password and public-key authentication for the account, and POSIX `sh` and `awk`. Interactive MFA challenges are not supported by the bootstrap command.

在仓库根目录运行 / From the repository root:

```sh
bun run ssh:setup --init
```

在本机编辑器打开 `~/.config/dlow-ssh/server.json`，填写真实服务器信息。配置必须放在 Git 仓库外；不要把密码发到聊天里。文件权限自动设为 `0600`。

Open `~/.config/dlow-ssh/server.json` in a local editor and enter the server details. Configuration must remain outside Git repositories. Keep passwords out of chat. File permissions are set to `0600`.

```json
{
  "host": "203.0.113.10",
  "port": 22,
  "username": "root",
  "password": "在本机填写服务器密码 / enter locally",
  "name": "my-server"
}
```

`host` 支持 IPv4、IPv6（不带方括号）和域名；`port` 默认 22。`name` 为本地连接名，默认 `my-server`，可使用字母、数字、点、横线、下划线。JSON 密码中的 `"`、`\` 必须按 JSON 规则转义。

`host` accepts IPv4, unbracketed IPv6, or a hostname; `port` defaults to 22. `name` is a local connection alias (default `my-server`) containing letters, digits, dots, hyphens or underscores. Escape quotes and backslashes in the password according to JSON syntax.

填好后执行 / After editing:

```sh
bun run ssh:setup
```

只有真实远端命令通过指定私钥执行成功，才会输出“免密连接验证通过”和后续连接命令。默认配置的连接方式为：

The command reports success only after a real remote command completes using the generated key. It prints the connection command; for the default configuration:

```sh
ssh -F ~/.config/dlow-ssh/server.json.ssh/config my-server
```

不需要修改现有的 `~/.ssh/config`。脚本也可以直接执行，工作目录不限：

Existing `~/.ssh/config` is preserved. The script also runs directly from any directory:

```sh
bun /absolute/path/to/dlow-pet-agent/scripts/ssh-setup.ts
```

## 重复执行与多个服务器 / Re-runs and multiple servers

每份配置使用相邻的 `<配置文件名>.ssh/` 目录保存私钥、公钥、已知主机与连接配置；目录权限 `0700`，文件权限 `0600`。密钥无口令以支持自动登录，依靠本机文件权限保护。已有私钥不会被重新生成。验证成功后，可在本机将原配置的 `password` 改为空字符串；后续执行优先验证已有密钥。

Each configuration stores its private key, public key, known hosts and connection configuration in an adjacent `<config-filename>.ssh/` directory (`0700`, files `0600`). The private key has no passphrase for automated login and relies on local file permissions. Existing private keys are reused. After successful setup, you can clear `password`; subsequent runs try key authentication first.

为其他服务器创建独立配置；初始化不会覆盖已有文件：

Use a separate configuration for each server. Initialization never overwrites an existing file:

```sh
bun run ssh:setup --init --config ~/.config/dlow-ssh/staging.json
# 在本机编辑 staging.json / edit staging.json locally
bun run ssh:setup --config ~/.config/dlow-ssh/staging.json
```

首次连接自动信任并记录服务器主机密钥（TOFU），不提供首次连接的带外身份验证；之后如果主机密钥变化，命令会拒绝连接。服务器重装后应先通过可信渠道核实新指纹，再更新对应配置目录里的 `known_hosts`；命令不会自动绕过校验。密码通过 OpenSSH askpass 的私有管道传递，不写入命令参数、环境变量或临时脚本。该命令只建立“本机 → 服务器”的访问权限。

On first connection the host key is automatically trusted and recorded (TOFU); first-use identity is not verified out of band. Changed host keys are rejected. After a server reinstall, verify the new fingerprint through a trusted channel before updating that configuration's `known_hosts`; the command never bypasses the check. Passwords reach OpenSSH through its private askpass pipe, without appearing in command arguments, environment values or generated helper files. Authorization is from the local machine to the server.

## 验证范围 / Verification scope

- 已实现：macOS/Linux/WSL 命令路径；Windows 原生直接运行会提示使用 WSL。远端要求 Unix/POSIX 环境。
- 本机验证：macOS arm64、Bun 1.3.13、系统 OpenSSH，使用监听 `127.0.0.1` 的临时 SSH2 服务完成真实 SSH 握手、密码认证、远端 shell 公钥安装、私钥签名认证和重连；测试服务器在临时目录执行实际 shell 命令。
- 自动测试覆盖：特殊字符密码与路径、权限、已有授权文件保留、重复安装不重复追加、重复运行保留私钥、清除密码后重连、错误密码、拒绝公钥认证时失败、主机密钥变化拒绝认证、符号链接拒绝和配置校验。
- 仓库检查：`bun run typecheck`、5 项 SSH 行为测试（44 项断言）通过；`bun run desktop:release:unsigned -- --dir` 成功生成 macOS arm64 原生 `.app` 并通过构建脚本的深度签名校验。使用 ad-hoc 签名，未做 Apple 公证，未生成安装包；构建复用本机已有的固定版本 Chromium 缓存。
- 未验证：真实外部服务器、Linux/WSL 本机运行、Windows 原生、远端 Windows、MFA/仅键盘交互密码登录。测试 SSH2 服务不是生产 OpenSSH `sshd`；生产账户的 PAM、SELinux 和 SSH 策略仍以真实连接验证为准。

Implemented for macOS/Linux/WSL with a Unix/POSIX remote host; native Windows directs users to WSL. Locally verified on macOS arm64 with Bun 1.3.13 and system OpenSSH against a disposable loopback SSH2 server executing actual shell commands. Tests cover password bootstrap, signed key authentication, special characters, permissions, repeated runs, changed host keys and failure cases. External servers, local Linux/WSL, native Windows, remote Windows and MFA were not verified. The test server is not production OpenSSH `sshd`; real account policy is checked when setup connects.

Repository type checks and five SSH tests (44 assertions) passed. The native macOS arm64 release-directory build and its deep signature verification passed using ad-hoc signing and the existing pinned Chromium cache; Apple notarization and installer generation were not performed.

```sh
bun run typecheck:ssh
bun run test:ssh
```
