import { expect, test } from 'bun:test';
import { download, inspectPackage } from '../apps/desktop/electron/marketplace';

test('official conventional resources and all Pi 1.6.1 host aliases need no dependency installer', () => {
  const files = new Map([
    ['package.json', Buffer.from(JSON.stringify({ name: 'conventional', version: '1.0.0', dependencies: Object.fromEntries(['@mariozechner/pi-coding-agent', '@mariozechner/pi-agent-core', '@mariozechner/pi-ai', '@mariozechner/pi-tui', '@sinclair/typebox'].map(n => [n, '*'])) }))],
    ['extensions/demo.ts', Buffer.from('export default pi=>{}')],
    ['extensions/nested/index.js', Buffer.from('export default pi=>{}')],
    ['skills/review/SKILL.md', Buffer.from('# Review')],
    ['prompts/review.md', Buffer.from('Review')],
  ]);
  const result = inspectPackage(files);
  expect(result.dependencies).toEqual({});
  expect(result.resources).toEqual({ extensions: ['extensions/demo.ts', 'extensions/nested/index.js'], skills: ['skills/review'], prompts: ['prompts/review.md'] });
  files.delete('extensions/demo.ts'); files.delete('extensions/nested/index.js'); files.delete('skills/review/SKILL.md'); files.delete('prompts/review.md');
  expect(() => inspectPackage(files)).toThrow('Pi package manifest');
  files.set('package.json', Buffer.from('{"name":"conventional","version":"1.0.0","pi":null}'));
  expect(() => inspectPackage(files)).toThrow('Pi package manifest');
});

test('downloads follow at most three validated manual redirects and reject credential/downgrade targets before fetch', async () => {
  const original = globalThis.fetch;
  let locations: string[] = [], calls: string[] = [];
  globalThis.fetch = (async (input: any, init: any) => {
    calls.push(String(input)); expect(init.redirect).toBe('manual');
    const location = locations.shift();
    return location ? new Response(null, { status: 302, headers: { location } }) : new Response('verified archive');
  }) as typeof fetch;
  try {
    locations = ['/one', 'https://cdn.example/two', '/three'];
    expect((await download('https://registry.example/start', 100)).toString()).toBe('verified archive'); expect(calls.length).toBe(4);
    for (const [redirects, reason, fetched] of [
      [['/1', '/2', '/3', '/4'], /redirect limit/, 4],
      [['https://user:secret@cdn.example/file'], /HTTPS/, 1],
      [['http://cdn.example/file'], /HTTPS/, 1],
      [['http://127.0.0.1/file'], /HTTPS/, 1],
      [['file:///tmp/file'], /HTTPS/, 1],
    ] as const) { calls = []; locations = [...redirects]; await expect(download('https://registry.example/start', 100)).rejects.toThrow(reason); expect(calls.length).toBe(fetched); }
  } finally { globalThis.fetch = original; }
});
