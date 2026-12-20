import { expect, test } from 'bun:test';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Server, utils } from 'ssh2';
import type { Connection } from 'ssh2';
import { initializeConfig, installKeyScript, parseConfig, setupServer } from '../scripts/ssh-setup';

const supported = process.platform !== 'win32';
const nativeTest = supported ? test : test.skip;
const fixturePassword = `fixture-'" $() \\ 密码`;

async function fixture(allowPublicKey = true) {
  const root = await mkdtemp(join(tmpdir(), 'dlow-ssh-test-'));
  const remoteHome = join(root, 'remote home');
  await mkdir(join(remoteHome, '.ssh'), { recursive: true });
  await writeFile(join(remoteHome, '.ssh/authorized_keys'), '# preserve original keys\n');
  const hostKey = join(root, 'host-key');
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', hostKey]);
  const connections = new Set<Connection>();
  let passwordLogins = 0;
  let publicKeyLogins = 0;
  const server = new Server({ hostKeys: [await readFile(hostKey)] }, (client) => {
    connections.add(client);
    client.on('close', () => connections.delete(client));
    client.on('error', () => {});
    client.on('authentication', (context) => {
      if (context.username !== 'fixture') return context.reject(['password', 'publickey']);
      if (context.method === 'password' && context.password === fixturePassword) {
        passwordLogins++;
        return context.accept();
      }
      if (context.method === 'publickey' && allowPublicKey) {
        const authorized = Bun.file(join(remoteHome, '.ssh/authorized_keys'));
        void authorized.text().then((text) => {
          const blob = context.key.data.toString('base64');
          const allowed = text
            .split('\n')
            .some((line) => line.startsWith('ssh-ed25519 ' + blob + ' '));
          const key = utils.parseKey(context.key.data);
          if (
            allowed &&
            !(key instanceof Error) &&
            (!context.signature || key.verify(context.blob!, context.signature, context.hashAlgo))
          ) {
            if (context.signature) publicKeyLogins++;
            context.accept();
          } else context.reject(['password', 'publickey']);
        });
        return;
      }
      context.reject(['password', 'publickey']);
    });
    client.on('session', (accept) => {
      const session = accept();
      session.on('exec', (acceptExec, _reject, info) => {
        const stream = acceptExec();
        // Execute the exact remote shell command against a disposable home.
        const child = execFile(
          '/bin/sh',
          ['-c', info.command],
          { env: { ...process.env, HOME: remoteHome }, cwd: remoteHome },
          (error, stdout, stderr) => {
            stream.write(stdout);
            stream.stderr.write(stderr);
            stream.exit(error ? 1 : 0);
            stream.end();
          },
        );
        child.stdin?.end();
      });
    });
  });
  await new Promise<void>((done, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', done);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No loopback address');
  const configPath = join(root, "local files' 中文 100%", 'server.json');
  await mkdir(join(root, "local files' 中文 100%"));
  const config = {
    host: '127.0.0.1',
    port: address.port,
    username: 'fixture',
    password: fixturePassword,
    name: 'test-server',
  };
  await writeFile(configPath, JSON.stringify(config), { mode: 0o600 });
  return {
    root,
    configPath,
    config,
    remoteHome,
    counts: () => ({ passwordLogins, publicKeyLogins }),
    close: async () => {
      for (const client of connections) client.end();
      await new Promise<void>((done) => server.close(() => done()));
      await rm(root, { recursive: true, force: true });
    },
  };
}

nativeTest(
  'real SSH password bootstrap, strict key verification, repeat run, permissions and password removal',
  async () => {
    const server = await fixture();
    const logs: string[] = [];
    try {
      await chmod(server.configPath, 0o644);
      const first = await setupServer(server.configPath, (line) => logs.push(line));
      expect(server.counts()).toEqual({ passwordLogins: 1, publicKeyLogins: 1 });
      const originalKey = await readFile(first.key, 'utf8');
      const authorized = await readFile(join(server.remoteHome, '.ssh/authorized_keys'), 'utf8');
      expect(authorized).toStartWith('# preserve original keys\n');
      expect(authorized.match(/^ssh-ed25519 /gm)).toHaveLength(1);
      for (const file of [
        server.configPath,
        first.key,
        first.key + '.pub',
        first.knownHosts,
        first.sshConfig,
        join(server.remoteHome, '.ssh/authorized_keys'),
      ])
        expect((await stat(file)).mode & 0o777).toBe(0o600);
      expect((await stat(join(server.remoteHome, '.ssh'))).mode & 0o777).toBe(0o700);
      expect(await readFile(first.knownHosts, 'utf8')).toContain('|1|');
      expect(await readFile(first.sshConfig, 'utf8')).not.toContain(fixturePassword);
      expect(logs.join('\n')).not.toContain(fixturePassword);
      expect(existsSync(join(server.configPath + '.ssh', '.lock'))).toBe(false);
      // Re-running does not need a password, regenerate a key or duplicate remote entries.
      await writeFile(server.configPath, JSON.stringify({ ...server.config, password: '' }));
      await setupServer(server.configPath, () => {});
      expect(await readFile(first.key, 'utf8')).toBe(originalKey);
      expect(await readFile(join(server.remoteHome, '.ssh/authorized_keys'), 'utf8')).toBe(
        authorized,
      );
      expect(server.counts()).toEqual({ passwordLogins: 1, publicKeyLogins: 2 });
      // A changed saved host key must prevent all authentication, including passwords.
      const otherKey = join(server.root, 'other-key');
      execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', otherKey]);
      await writeFile(
        first.knownHosts,
        `[127.0.0.1]:${server.config.port} ${(await readFile(otherKey + '.pub', 'utf8')).trim()}\n`,
      );
      await writeFile(server.configPath, JSON.stringify(server.config));
      await expect(setupServer(server.configPath, () => {})).rejects.toThrow(
        'HOST IDENTIFICATION HAS CHANGED',
      );
      expect(server.counts()).toEqual({ passwordLogins: 1, publicKeyLogins: 2 });
    } finally {
      await server.close();
    }
  },
  30_000,
);

nativeTest(
  'a wrong password fails without a success message or leaked credential',
  async () => {
    const server = await fixture();
    const logs: string[] = [];
    try {
      await writeFile(
        server.configPath,
        JSON.stringify({ ...server.config, password: 'wrong-fixture-password' }),
      );
      let message = '';
      try {
        await setupServer(server.configPath, (line) => logs.push(line));
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toContain('Public key installation failed');
      expect(message + logs.join('\n')).not.toContain('wrong-fixture-password');
      expect(logs.join('\n')).not.toContain('Key login verified');
      expect(server.counts()).toEqual({ passwordLogins: 0, publicKeyLogins: 0 });
    } finally {
      await server.close();
    }
  },
  30_000,
);

nativeTest(
  'a successful upload cannot pass when the server refuses key authentication',
  async () => {
    const server = await fixture(false);
    const logs: string[] = [];
    try {
      await expect(setupServer(server.configPath, (line) => logs.push(line))).rejects.toThrow(
        'NOT verified',
      );
      expect(server.counts()).toEqual({ passwordLogins: 1, publicKeyLogins: 0 });
      expect(logs.join('\n')).not.toContain('Key login verified');
    } finally {
      await server.close();
    }
  },
  30_000,
);

nativeTest('remote install is idempotent and refuses symlinked authorization files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dlow-ssh-remote-'));
  try {
    const script = installKeyScript('ssh-ed25519 AAAATEST dlow-ssh:test');
    const run = () =>
      execFileSync('/bin/sh', ['-c', script], {
        env: { ...process.env, HOME: root },
        stdio: 'pipe',
      });
    await mkdir(join(root, '.ssh'));
    const original = '# existing file without trailing newline';
    await writeFile(join(root, '.ssh/authorized_keys'), original);
    run();
    run();
    expect(await readFile(join(root, '.ssh/authorized_keys'), 'utf8')).toBe(
      original + '\nssh-ed25519 AAAATEST dlow-ssh:test\n',
    );
    await rm(join(root, '.ssh/authorized_keys'));
    await writeFile(join(root, 'untouched'), 'original');
    await symlink(join(root, 'untouched'), join(root, '.ssh/authorized_keys'));
    expect(run).toThrow();
    expect(await readFile(join(root, 'untouched'), 'utf8')).toBe('original');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

nativeTest(
  'initialization protects files, rejects repository paths and hides malformed JSON contents',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'dlow-ssh-config-'));
    const repoPath = resolve('.local/ssh-config-must-not-exist.json');
    try {
      const path = join(root, 'server.json');
      await initializeConfig(path);
      expect((await stat(path)).mode & 0o777).toBe(0o600);
      await expect(initializeConfig(path)).rejects.toThrow();
      await expect(initializeConfig(repoPath)).rejects.toThrow('outside Git');
      expect(existsSync(repoPath)).toBe(false);
      await symlink(path, join(root, 'linked.json'));
      await expect(setupServer(join(root, 'linked.json'), () => {})).rejects.toThrow();
      expect(() => parseConfig('{"password":"do-not-show-this",oops}')).toThrow('Invalid JSON');
      const valid = { host: '::1', username: 'root' };
      expect(parseConfig(JSON.stringify(valid)).port).toBe(22);
      for (const invalid of [
        { host: '-oProxyCommand=bad' },
        { host: 'localhost\nHost *' },
        { port: 0 },
        { port: '22' },
        { name: '* evil' },
        { password: 'a\nb' },
        { username: 'root;id' },
        { typo: true },
      ])
        expect(() => parseConfig(JSON.stringify({ ...valid, ...invalid }))).toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
