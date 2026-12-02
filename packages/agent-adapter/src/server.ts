// Capture the private protocol writer before loading any SDK or third-party extension.
const rpcWrite = process.stdout.write.bind(process.stdout);
process.stdout.write = process.stderr.write.bind(process.stderr) as typeof process.stdout.write;
console.log = console.info = console.debug = (...values: unknown[]) => console.error(...values);
const { startRuntime } = await import('./runtime-controller');
await startRuntime(text => rpcWrite(text));
export {};
