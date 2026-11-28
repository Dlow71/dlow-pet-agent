import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { resolve, delimiter, join } from 'node:path';

const root = resolve(import.meta.dir, '..');
const args = process.argv.slice(2);
if (args[0] === 'build' && !args.includes('--bundles'))
  args.push('--bundles', process.platform === 'darwin' ? 'app' : 'nsis');
if (args[0] === 'dev') await import('./build-runtime');
const child = spawn(process.execPath, ['run', 'tauri', ...args], {
  cwd: join(root, 'apps/desktop'),
  stdio: 'inherit',
  env: {
    ...process.env,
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
