import { expect, test } from 'bun:test';
import { capabilityLoader } from '../packages/agent-adapter/src/capability-loader';
import { createDlowPolicyExtension } from '../packages/agent-adapter/src/extensions/dlow-policy';

function fixture({
  interactive = true,
  enabled = false,
  path = '<inline:dlow-native-codemode>',
  refuseScript = false,
  allow = true,
  loaded = false,
} = {}) {
  const events: string[] = [];
  const names = new Set<string>(loaded ? ['office'] : []);
  let active = ['read', ...(loaded ? ['read_file'] : []), ...(enabled ? ['codemode'] : [])];
  const session = {
    getActiveToolNames: () => active.slice(),
    getAllTools: () => (path ? [{ name: 'codemode', sourceInfo: { path } }] : []),
    setActiveToolsByName: (next: string[]) => {
      active = refuseScript ? next.filter((t) => t !== 'codemode') : next;
    },
  };
  const loader = capabilityLoader({
    plugins: [
      {
        id: 'office-plugin',
        version: '1',
        capability: 'office',
        tools: [{ name: 'read_file' } as never],
      },
    ],
    loaded: names,
    interactive,
    vision: false,
    authorize: async (capability) => {
      events.push('check:' + capability);
      if (!allow) throw new Error('Denied');
    },
    session: () => session as never,
    register: () => events.push('register'),
    remember: (tools) => events.push('remember:' + tools.join(',')),
  });
  const load = async (compose = true, signal?: AbortSignal) => {
    const result = await loader.tool.execute('step', { capability: 'office', compose }, signal);
    return JSON.parse((result.content[0] as { text: string }).text);
  };
  return { events, load, loader, active: session.getActiveToolNames };
}

test('composition is optional, scoped to this request and rechecks host authorization', async () => {
  const f = fixture();
  expect((await f.load(false)).composition).toBeUndefined();
  expect(f.active()).toEqual(['read', 'read_file']);
  expect((await f.load()).composition).toBe('codemode');
  expect((await f.load()).composition).toBe('codemode');
  expect(f.events).toEqual([
    'check:office',
    'register',
    'remember:office',
    'check:office',
    'check:office',
  ]);
  expect(f.active()).toEqual(['read', 'read_file', 'codemode']);
  f.loader.release();
  f.loader.release();
  expect(f.active()).toEqual(['read', 'read_file']);
  const prior = fixture({ enabled: true, loaded: true });
  expect((await prior.load()).composition).toBe('codemode');
  prior.loader.release();
  expect(prior.active()).toContain('codemode');
});

test('a missing, hidden or third-party script tool leaves the direct document tools usable', async () => {
  for (const options of [
    { path: '' },
    { refuseScript: true },
    { path: '/tmp/codemode-extension.js' },
    { path: 'builtin:unrelated' },
    { path: '/library/codemode.js', enabled: true },
  ]) {
    const f = fixture(options);
    const result = await f.load();
    expect(result.tools).toEqual(['read_file']);
    expect(result.composition).toBe('unavailable');
    expect(f.active().includes('codemode')).toBe(!!options.enabled);
  }
});

test('a denial, cancellation or unattended composition cannot activate either tool', async () => {
  const blocked = fixture({ allow: false });
  await expect(blocked.load()).rejects.toThrow('Denied');
  expect(blocked.events).toEqual(['check:office']);
  expect(blocked.active()).toEqual(['read']);
  const auto = fixture({ interactive: false });
  await expect(auto.load()).rejects.toThrow('not enabled');
  expect(auto.events).toEqual([]);
  expect(JSON.stringify(auto.loader.tool.parameters)).not.toContain('compose');
  const cancelled = fixture();
  await expect(cancelled.load(true, AbortSignal.abort())).rejects.toThrow();
  expect(cancelled.active()).toEqual(['read']);
});

test('nested tools retain redacted structured results without duplicating them in top-level transcripts', async () => {
  const handlers = new Map<string, (e: unknown) => any>();
  const policy = createDlowPolicyExtension({
    systemPrompt: '',
    token: 'fixture-secret',
    beforeToolCall: async () => {},
  });
  if (typeof policy === 'function') throw new Error('Expected an inline policy');
  await policy.factory({
    on: (name: string, cb: (e: unknown) => any) => handlers.set(name, cb),
  } as never);
  const tool = handlers.get('tool_result')!;
  const result = {
    toolName: 'read_file',
    content: [{ type: 'text', text: 'fixture-secret' }],
    structuredContent: { rows: [{ value: 'abc fixture-secret', n: 0 }], done: false },
  };
  const top = await tool(result);
  expect(top.content[0].text).toBe('[redacted]');
  expect(top.structuredContent).toBeUndefined();
  const child = await tool({ ...result, parentToolCallId: 'local' });
  expect(child.structuredContent).toEqual({
    rows: [{ value: 'abc [redacted]', n: 0 }],
    done: false,
  });
  expect(JSON.stringify(child)).not.toContain('fixture-secret');
});
