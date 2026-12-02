// Capture the private protocol writer before loading any SDK or third-party extension.
import { resolve } from 'node:path';
const rpcWrite = process.stdout.write.bind(process.stdout);
process.stdout.write = process.stderr.write.bind(process.stderr) as typeof process.stdout.write;
console.log = console.info = console.debug = (...values: unknown[]) => console.error(...values);
process.env.PI_CODING_AGENT_DIR = resolve(process.argv[2] ?? '.local', 'pi-agent');
const { startRuntime } = await import('./runtime-controller');
await startRuntime(text => rpcWrite(text));
export {};
