import { expect, test } from 'bun:test';
import { cp, mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { workerEnvironment } from '../apps/desktop/electron/runtime';
import { RuntimeClient } from './helpers/runtime-client';

const resources = resolve(process.env.DLOW_PI_PACKAGING_RESOURCES ?? 'apps/desktop/resources');
const executable = process.platform === 'win32' ? 'node.exe' : 'node';

for (const mode of ['development', 'relocated'] as const) {
  test(`standalone Pi SDK loads real TS extensions, search tools and WASM workers (${mode})`, async () => {
    const scratch = await mkdtemp(join(tmpdir(), 'dlow-pi-packaging-'));
    let probeDirectory: string | undefined;
    try {
      const runtime = mode === 'development' ? resources : join(scratch, 'runtime');
      if (mode === 'relocated') {
        await mkdir(runtime, { recursive: true });
        for (const name of [executable, ...(await readdir(resources)).filter(name => /^runtime.*\.mjs$/.test(name)), 'node_modules', 'code-tools', 'icon.png', 'licenses'])
          await cp(join(resources, name), join(runtime, name), { recursive: true });
      }
      const cwd = join(scratch, 'project');
      await mkdir(cwd, { recursive: true });
      probeDirectory = await mkdtemp(join(runtime, '.pi-packaging-probe-'));
      const script = join(probeDirectory, 'probe.mjs');
      await cp(resolve('tests/fixtures/pi-packaging-probe.mjs'), script);
      const env = workerEnvironment(runtime);
      expect(env.PATH?.split(delimiter).slice(0, 2)).toEqual([join(runtime, 'code-tools'), runtime]);
      expect(env.DLOW_PET_RESOURCE_DIR).toBe(runtime);
      expect(env.PI_OFFLINE).toBe('1');
      // No user package manager, repository node_modules, or ~/.pi state is needed.
      env.PATH = [join(runtime, 'code-tools'), runtime].join(delimiter);
      env.PI_CODING_AGENT_DIR = join(cwd, 'pi-agent');
      const child = Bun.spawn([join(runtime, executable), script, cwd, join(runtime, 'icon.png')], {
        cwd, env, stdout: 'pipe', stderr: 'pipe', timeout: 45000,
      });
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
      ]);
      expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
      const result = JSON.parse(stdout.trim());
      expect(result.node).toBe('22.22.0');
      expect(result.codemodeWorkers).toBe(1);
      expect(result.imageWidth).toBe(32);
      expect(result.toolPaths.rg).toStartWith(join(runtime, 'code-tools'));
      expect(result.toolPaths.fd).toStartWith(join(runtime, 'code-tools'));
      const data = join(scratch, 'data');
      await mkdir(data, { recursive: true });
      const client = new RuntimeClient(data, runtime);
      try {
        expect((await client.request('ping')).protocolVersion).toBe(1);
      } finally {
        await client.close();
      }
      const inventory = JSON.parse(await readFile(join(runtime, 'licenses/npm/INDEX.json'), 'utf8'));
      for (const name of ['@earendil-works/pi-coding-agent', '@earendil-works/pi-mcp', '@earendil-works/pi-codemode', 'jiti', 'typebox', 'quickjs-wasi', 'playwright-core']) {
        const entry = inventory.find((item: any) => item.name === name && item.runtime);
        expect(entry).toBeDefined();
        expect(entry.files.length).toBeGreaterThan(0);
      }
      expect((await readdir(join(runtime, 'node_modules/node-pty'))).length).toBeGreaterThan(0);
      const prebuilds = await readdir(join(runtime, 'node_modules/node-pty/prebuilds'));
      expect(prebuilds.every((target) => target === `${process.platform}-${process.arch}`)).toBe(true);
    } finally {
      if (probeDirectory) await rm(probeDirectory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      await rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }, 90000);
}
