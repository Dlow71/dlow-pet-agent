import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { resolve, delimiter, join } from 'node:path';
import { existsSync } from 'node:fs';

const root = resolve(import.meta.dir, '..');
const args = process.argv.slice(2);
const unsigned = args.includes('--unsigned');
if (unsigned) {
  if (args[0] !== 'build') throw new Error('--unsigned is only supported for local builds.');
  args.splice(args.indexOf('--unsigned'), 1);
  args.push('--config', JSON.stringify({ bundle: { createUpdaterArtifacts: false } }));
  console.log('Building a local installer without updater signatures. Signed releases require the existing release key.');
}
if (args[0] === 'build' && !args.includes('--bundles'))
  args.push('--bundles', process.platform === 'darwin' ? 'app' : 'nsis');
if (args[0] === 'dev') await import('./build-runtime');
const signingKey = join(homedir(), '.config/dlow-pet-agent/updater.key');
const signingEnvironment: Record<string, string> = {};
if (args[0] === 'build' && process.platform === 'darwin' && !process.env.APPLE_SIGNING_IDENTITY)
  signingEnvironment.APPLE_SIGNING_IDENTITY = '-';
if (args[0] === 'build' && !unsigned && !process.env.TAURI_SIGNING_PRIVATE_KEY) {
  if (!existsSync(signingKey))
    throw new Error(
      'Set TAURI_SIGNING_PRIVATE_KEY or create ~/.config/dlow-pet-agent/updater.key before building signed updates.',
    );
  signingEnvironment.TAURI_SIGNING_PRIVATE_KEY = signingKey;
  signingEnvironment.TAURI_SIGNING_PRIVATE_KEY_PASSWORD = '';
}
const child = spawn(process.execPath, ['run', 'tauri', ...args], {
  cwd: join(root, 'apps/desktop'),
  stdio: 'inherit',
  env: {
    ...process.env,
    ...signingEnvironment,
    PATH: `${join(homedir(), '.cargo', 'bin')}${delimiter}${process.env.PATH ?? ''}`,
  },
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => child.kill(signal));
child.on('error', (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
child.on('exit', (code) => {
  process.exitCode = code ?? 1;
});
