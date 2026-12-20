import { execFile } from 'node:child_process';
import { constants, existsSync } from 'node:fs';
import { chmod, lstat, mkdir, mkdtemp, open, realpath, rm, writeFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';

export const defaultConfigPath = join(homedir(), '.config/dlow-ssh/server.json');
export interface ServerConfig {
  host: string;
  port: number;
  username: string;
  password?: string;
  name: string;
}

export const shellQuote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
const sshQuote = (value: string) =>
  '"' + value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%') + '"';
const redact = (value: string, password?: string) =>
  password ? value.replaceAll(password, '[REDACTED]') : value;

export function parseConfig(text: string): ServerConfig {
  let value: Record<string, unknown>;
  try {
    value = JSON.parse(text);
  } catch {
    // JSON parser errors can contain the password; never forward them.
    throw new Error('Invalid JSON in SSH configuration. / SSH 配置不是有效 JSON。');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('SSH config must be an object.');
  if (
    Object.keys(value).some(
      (key) => !['host', 'port', 'username', 'password', 'name'].includes(key),
    )
  )
    throw new Error('Unknown SSH config field. Allowed: host, port, username, password, name.');
  const host = value.host;
  if (
    typeof host !== 'string' ||
    !(
      isIP(host) ||
      (host.length <= 253 &&
        host
          .split('.')
          .every((label) => /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(label)))
    )
  )
    throw new Error('Set host to a server IP or hostname. / 请填写服务器 IP 或域名。');
  if (
    typeof value.username !== 'string' ||
    !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*\$?$/.test(value.username)
  )
    throw new Error('Set username to a Unix SSH account name. / 请填写 SSH 用户名。');
  const port = value.port ?? 22;
  if (!Number.isInteger(port) || (port as number) < 1 || (port as number) > 65535)
    throw new Error('port must be an integer from 1 to 65535.');
  const name = value.name ?? 'my-server';
  if (typeof name !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(name))
    throw new Error(
      'name must contain only letters, numbers, dots, underscores or hyphens (1–64 characters).',
    );
  if (
    value.password !== undefined &&
    (typeof value.password !== 'string' || /[\r\n\0]/.test(value.password))
  )
    throw new Error('password must be a single-line string.');
  return {
    host,
    username: value.username,
    port: port as number,
    name,
    password: value.password as string | undefined,
  };
}

async function assertOutsideRepository(directory: string) {
  let current = await realpath(directory);
  for (;;) {
    if (existsSync(join(current, '.git')))
      throw new Error(
        'Keep SSH config and keys outside Git repositories. / SSH 配置和密钥必须放在 Git 仓库外。',
      );
    const parent = dirname(current);
    if (current === parent) return;
    current = parent;
  }
}

async function privateDirectory(path: string) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid!())
    throw new Error(
      'SSH state directory must be a directory owned by the current user, without a symlink.',
    );
  await chmod(path, 0o700);
}

async function privateFile(path: string, content?: string, exclusive = false) {
  const flags = content === undefined ? constants.O_RDONLY : constants.O_WRONLY | constants.O_CREAT;
  const file = await open(
    path,
    flags | constants.O_NOFOLLOW | (exclusive ? constants.O_EXCL : 0),
    0o600,
  );
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.uid !== process.getuid!() || stat.nlink !== 1)
      throw new Error('SSH files must be regular files owned by the current user, without links.');
    await file.chmod(0o600);
    if (content !== undefined) {
      await file.truncate(0);
      await file.writeFile(content);
    } else {
      return await file.readFile('utf8');
    }
  } finally {
    await file.close();
  }
}

export async function initializeConfig(path: string) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await assertOutsideRepository(dirname(path));
  try {
    await privateFile(
      path,
      JSON.stringify(
        { host: '', port: 22, username: 'root', password: '', name: 'my-server' },
        null,
        2,
      ) + '\n',
      true,
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST')
      throw new Error('Config already exists; left unchanged. / 配置已存在，未覆盖。');
    throw error;
  }
}

interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}
function command(executable: string, args: string[], env = process.env): Promise<CommandResult> {
  return new Promise((done) => {
    const child = execFile(
      executable,
      args,
      { env, encoding: 'utf8', timeout: 45_000, maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) => {
        done({
          code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
          stdout,
          stderr: stderr || (error ? 'Command failed, timed out, or is unavailable.' : ''),
        });
      },
    );
    child.stdin?.end();
  });
}

export function installKeyScript(publicKey: string) {
  if (!/^ssh-ed25519 [A-Za-z0-9+/=]+ dlow-ssh:[a-zA-Z0-9_.-]+$/.test(publicKey))
    throw new Error('Invalid generated public key.');
  const blob = publicKey.split(' ')[1];
  return `set -eu
umask 077
cd "$HOME"
if [ -L .ssh ] || [ -L .ssh/authorized_keys ]; then
  printf '%s\\n' 'Refusing symlinked SSH authorization files.' >&2
  exit 1
fi
mkdir -p .ssh
chmod 700 .ssh
touch .ssh/authorized_keys
chmod 600 .ssh/authorized_keys
if ! awk -v wanted=${shellQuote(blob)} '$1 == "ssh-ed25519" && $2 == wanted { found=1 } END { exit !found }' .ssh/authorized_keys; then
  printf '\\n%s\\n' ${shellQuote(publicKey)} >> .ssh/authorized_keys
fi
`;
}

export function connectionConfig(config: ServerConfig, key: string, knownHosts: string) {
  return `# Generated by dlow ssh:setup. Contains no password.
Host ${config.name}
  HostName ${config.host}
  User ${config.username}
  Port ${config.port}
  IdentityFile ${sshQuote(key)}
  IdentitiesOnly yes
  IdentityAgent none
  ControlMaster no
  ControlPath none
  UserKnownHostsFile ${sshQuote(knownHosts)}
  StrictHostKeyChecking accept-new
  HashKnownHosts yes
  UpdateHostKeys no
  PreferredAuthentications publickey
  PasswordAuthentication no
  KbdInteractiveAuthentication no
  ConnectTimeout 10
  ServerAliveInterval 15
  ServerAliveCountMax 2
`;
}

async function passwordEnvironment(configPath: string, directory: string) {
  // OpenSSH reads this helper's stdout through its own pipe. No password is
  // copied into arguments, environment variables, or generated helper files.
  const helper = join(directory, 'askpass.mjs');
  await writeFile(
    helper,
    `import { readFileSync } from 'node:fs';
if (!/password:\\s*$/i.test(process.argv[2] ?? '')) process.exit(1);
try {
  const { password } = JSON.parse(readFileSync(process.env.DLOW_SSH_CONFIG, 'utf8'));
  if (typeof password !== 'string' || !password || /[\\r\\n\\0]/.test(password)) process.exit(1);
  process.stdout.write(password + '\\n');
} catch { process.exit(1); }
`,
    { mode: 0o600 },
  );
  const executable = join(directory, 'askpass');
  await writeFile(
    executable,
    `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(helper)} "$@"\n`,
    { mode: 0o700 },
  );
  return {
    ...process.env,
    SSH_ASKPASS: executable,
    SSH_ASKPASS_REQUIRE: 'force',
    DISPLAY: process.env.DISPLAY || ':0',
    DLOW_SSH_CONFIG: configPath,
  };
}

export async function setupServer(configPath: string, log = console.log) {
  if (process.platform === 'win32')
    throw new Error('Run this command in macOS, Linux or WSL with Bun and OpenSSH.');
  configPath = resolve(configPath);
  if (/[\r\n\0]/.test(configPath)) throw new Error('Invalid config path.');
  if (!existsSync(configPath))
    throw new Error(
      'Config not found. Run bun run ssh:setup --init first. / 未找到配置，请先运行 bun run ssh:setup --init。',
    );
  await assertOutsideRepository(dirname(configPath));
  const config = parseConfig((await privateFile(configPath))!);
  const state = join(dirname(configPath), basename(configPath) + '.ssh');
  await privateDirectory(state);
  const lock = join(state, '.lock');
  try {
    await mkdir(lock, { mode: 0o700 });
  } catch {
    throw new Error(`Another setup may be running. Check ${lock} before removing a stale lock.`);
  }
  let helperDirectory: string | undefined;
  try {
    const key = join(state, 'id_ed25519');
    const knownHosts = join(state, 'known_hosts');
    const sshConfig = join(state, 'config');
    if (!existsSync(key)) {
      log('生成本机 Ed25519 密钥 / Generating local Ed25519 key…');
      const generated = await command('ssh-keygen', [
        '-q',
        '-t',
        'ed25519',
        '-N',
        '',
        '-C',
        `dlow-ssh:${config.name}`,
        '-f',
        key,
      ]);
      if (generated.code !== 0)
        throw new Error('ssh-keygen failed. Install OpenSSH and check directory permissions.');
    }
    await privateFile(key);
    const derived = await command('ssh-keygen', ['-y', '-P', '', '-f', key]);
    if (derived.code !== 0 || !/^ssh-ed25519 [A-Za-z0-9+/=]+(?: .*)?$/.test(derived.stdout.trim()))
      throw new Error('Existing key must be an unencrypted Ed25519 key. It has not been replaced.');
    const publicKey =
      derived.stdout.trim().split(' ').slice(0, 2).join(' ') + ` dlow-ssh:${config.name}`;
    await privateFile(key + '.pub', publicKey + '\n');
    if (!existsSync(knownHosts)) await privateFile(knownHosts, '', true);
    else await privateFile(knownHosts);
    await privateFile(sshConfig, connectionConfig(config, key, knownHosts));
    const sshArgs = ['-F', sshConfig, '-T'];
    const marker = 'dlow-ssh-verified-' + randomBytes(16).toString('hex');
    const verify = () =>
      command('ssh', [
        ...sshArgs,
        '-o',
        'BatchMode=yes',
        config.name,
        `printf '%s\\n' ${shellQuote(marker)}`,
      ]);
    const isVerified = (result: CommandResult) =>
      result.code === 0 && result.stdout.split(/\r?\n/).includes(marker);
    log(`检查密钥登录 / Checking key login: ${config.username}@${config.host}:${config.port}…`);
    let verified = await verify();
    if (!isVerified(verified)) {
      if (!config.password)
        throw new Error(
          'Key login failed and no password is configured. / 密钥登录失败，请在配置中填写 password。\n' +
            redact(verified.stderr, config.password),
        );
      log('使用密码安装公钥 / Installing public key with password authentication…');
      helperDirectory = await mkdtemp(join(tmpdir(), 'dlow-ssh-askpass-'));
      const env = await passwordEnvironment(configPath, helperDirectory);
      const installed = await command(
        'ssh',
        [
          ...sshArgs,
          '-o',
          'BatchMode=no',
          '-o',
          'PreferredAuthentications=password',
          '-o',
          'PasswordAuthentication=yes',
          '-o',
          'PubkeyAuthentication=no',
          '-o',
          'NumberOfPasswordPrompts=1',
          config.name,
          `sh -c ${shellQuote(installKeyScript(publicKey))}`,
        ],
        env,
      );
      if (installed.code !== 0)
        throw new Error(
          'Public key installation failed. Check the address, password and server password-login policy. / 公钥安装失败，请检查地址、密码及服务器密码登录策略。\n' +
            redact(installed.stderr, config.password),
        );
      log(
        '禁用密码与 Agent，重新连接验证 / Verifying a new connection using only the generated key…',
      );
      verified = await verify();
      if (!isVerified(verified))
        throw new Error(
          'Public key was sent, but key-only login was NOT verified. Check sshd settings and remote home-directory permissions. / 公钥已发送，但免密验证未通过。\n' +
            redact(verified.stderr, config.password),
        );
    }
    log(`免密连接验证通过 / Key login verified: ${config.username}@${config.host}:${config.port}`);
    log(`连接命令 / Connect:\nssh -F ${shellQuote(sshConfig)} ${shellQuote(config.name)}`);
    return { key, knownHosts, sshConfig };
  } finally {
    if (helperDirectory) await rm(helperDirectory, { recursive: true, force: true });
    await rm(lock, { recursive: true, force: true });
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log(`SSH 初始化 / SSH bootstrap (Bun + OpenSSH, macOS/Linux/WSL)
  bun run ssh:setup --init [--config /absolute/path/server.json]
  bun run ssh:setup [--config /absolute/path/server.json]

默认配置 / Default config: ${defaultConfigPath}
先初始化并填写 host、username、password，然后执行第二条命令。
Initialize, edit host/username/password, then run setup.
私钥保留本机；首次信任服务器主机密钥，变化则拒绝连接。
Private keys stay local; new host keys are accepted, changed keys are rejected.`);
    return;
  }
  let configPath = defaultConfigPath;
  let initialize = false;
  for (let index = 0; index < args.length; index++) {
    if (args[index] === '--init') initialize = true;
    else if (args[index] === '--config' && args[index + 1] && !args[index + 1].startsWith('--'))
      configPath = resolve(args[++index]);
    else throw new Error('Usage: bun run ssh:setup [--init] [--config /absolute/path/server.json]');
  }
  if (process.platform === 'win32')
    throw new Error('Use macOS, Linux or WSL with Bun and OpenSSH.');
  if (initialize) {
    await initializeConfig(configPath);
    console.log(
      `已创建配置 / Created config: ${configPath}\n请在本机编辑器填写 host、username、password，再运行 bun run ssh:setup。\nEdit locally, then run bun run ssh:setup. Existing files are never overwritten by --init.`,
    );
  } else {
    await setupServer(configPath);
  }
}

if (import.meta.main)
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'SSH setup failed.');
    process.exitCode = 1;
  });
