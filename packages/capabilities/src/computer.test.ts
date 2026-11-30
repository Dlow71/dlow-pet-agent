import { expect, test } from 'bun:test';
import { computerContent, loadComputerTools } from './computer';
import { createCapabilities } from './index';

// A catalog/result fixture verifies the bridge contract; real GUI smoke is separate.
const catalog = {
  tools: [
    { name: 'js', description: 'Official JS tool', inputSchema: { type: 'object', properties: { code: { type: 'string' }, timeout_ms: { type: 'integer' } } } },
    { name: 'js_reset', description: 'Official reset tool', inputSchema: { type: 'object', properties: {} } },
  ],
  instructions: 'Fixture runtime instructions',
};
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';

test('computer tools stay absent until explicitly enabled and loaded, and enforce host denial', async () => {
  const calls: string[] = [];
  let denied = false;
  const callHost = async (name: string) => {
    calls.push(name);
    if (name === 'computer_describe') return structuredClone(catalog);
    if (name === 'check_capability' && denied) throw new Error('The user denied this task permission');
    return { allowed: true };
  };
  const disabled = createCapabilities({ enabled: { office: false, browser: false }, callHost, operationId: (id) => id });
  expect(disabled.plugins).toHaveLength(0);
  expect(calls).toEqual([]);
  const enabled = createCapabilities({ enabled: { office: false, browser: false, computer: true }, callHost, operationId: (id) => id });
  expect(enabled.tools).toHaveLength(0);
  const tools = await enabled.plugins[0].load!();
  expect(calls).toEqual(['computer_describe']);
  expect(tools.map((tool) => tool.name)).toEqual(['cua_repl', 'cua_repl_reset']);
  denied = true;
  await expect(tools[0].execute('call', { code: '1' })).rejects.toThrow('denied');
  expect(calls).not.toContain('computer_execute');
});

test('official schemas and instructions survive discovery, screenshots remain images and errors remain failures', async () => {
  const calls: any[] = [];
  const controller = new AbortController();
  const tools = await loadComputerTools(async (name, args, signal) => {
    calls.push({ name, args, signal });
    if (name === 'computer_describe') return structuredClone(catalog);
    return { isError: true, content: [{ type: 'text', text: 'Permission unavailable' }, { type: 'image', data: png, mimeType: 'image/png' }] };
  });
  expect(tools[0].parameters.properties.code.maxLength).toBe(64000);
  expect(catalog.tools[0].inputSchema.properties.code).toEqual({ type: 'string' });
  expect(tools[0].description).toContain('Fixture runtime instructions');
  expect(tools[0].replay).toBe('never');
  expect(tools[0].executionMode).toBe('sequential');
  const result = await tools[0].execute('id', { code: '1' }, controller.signal);
  expect(result.isError).toBe(true);
  expect(result.content[1]).toEqual({ type: 'image', data: png, mimeType: 'image/png' });
  expect(calls[1]).toEqual({ name: 'computer_execute', args: { tool: 'js', arguments: { code: '1' } }, signal: controller.signal });
});

test('cancellation reaches the host without replay and malformed catalogs are rejected', async () => {
  const controller = new AbortController();
  const tools = await loadComputerTools(async (name, _args, signal) => {
    if (name === 'computer_describe') return catalog;
    signal?.throwIfAborted();
    throw new Error('Unexpected call');
  });
  controller.abort(new Error('Task cancelled'));
  await expect(tools[0].execute('id', {}, controller.signal)).rejects.toThrow('Task cancelled');
  await expect(loadComputerTools(async () => ({ tools: [] }))).rejects.toThrow('unsupported tool catalog');
});

test('computer output bounds reject unsupported payloads without converting images into text', () => {
  for (const blocks of [null, Array(65).fill({ type: 'text', text: 'x' }), [{ type: 'resource', uri: 'file:///private' }], [{ type: 'image', data: '', mimeType: 'image/png' }], [{ type: 'image', data: 'not base64', mimeType: 'image/png' }], [{ type: 'image', data: png, mimeType: 'image/svg+xml' }], [{ type: 'image', data: 'A'.repeat(12 * 1024 * 1024 + 4), mimeType: 'image/png' }]]) {
    expect(() => computerContent(blocks)).toThrow();
  }
  const text = computerContent([{ type: 'text', text: '长'.repeat(48000) }])[0];
  expect(text.type === 'text' && text.text).toContain('truncated');
  expect(text.type === 'text' && Buffer.byteLength(text.text)).toBeLessThan(48200);
});
