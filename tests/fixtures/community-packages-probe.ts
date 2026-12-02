import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { Host } from '../../apps/desktop/electron/host';
import { Credentials } from '../../apps/desktop/electron/credentials';
const root = mkdtempSync(join(tmpdir(), 'dlow-community-')), oldPath = process.env.PATH;
const host = new Host(root, resolve('apps/desktop/resources'), 'test', { choose: async () => [], openPath: async () => {}, savePath: async () => null, dispatch: async () => {} }, new Credentials(root, { read: async () => null, save: async () => {}, remove: async () => {} }));
try {
  const noTools = join(root, 'no-tools'); mkdirSync(noTools); process.env.PATH = noTools;
  for (const source of ['npm:pi-native-swarm@1.2.0', 'npm:pi-team-mode@0.1.9', 'npm:pi-sleep-agent@0.8.23']) {
    const item = await host.command('marketplace', { action: 'install', source, confirmed: true });
    const view = await host.command('list_commands');
    assert(view.commands.length); console.log(JSON.stringify({ source, sha256: item.sha256, compatibility: item.compatibility, diagnostics: view.diagnostics, commands: view.commands.filter((c: any) => c.source === 'extension').map((c: any) => c.name) }));
    await host.command('marketplace', { action: 'uninstall', id: item.id });
  }
} finally { process.env.PATH = oldPath; await host.close(); rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
