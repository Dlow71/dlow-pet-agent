import { test, expect } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkspaceTools } from '../packages/agent-adapter/src/coding-tools';

test('Pi routes binary documents away from lossy UTF-8 tools and keeps text tools available', async () => {
  const root = mkdtempSync(join(tmpdir(), 'waven-routing-'));
  try {
    const tools = createWorkspaceTools({ root, commands: false, name: 'Project' });
    const invoke = (name: string, args: object) =>
      tools.find((t) => t.name === name)!.execute('call', args);
    for (const path of ['paper.DOCX', 'table.xlsx', 'thesis.Pptx', 'notes.pdf']) {
      const original = Buffer.from([80, 75, 3, 4, 255, 254, 2]);
      writeFileSync(join(root, path), original);
      await expect(invoke('read', { path })).rejects.toThrow('read_file');
      await expect(invoke('write', { path, content: 'oops' })).rejects.toThrow('binary document');
      await expect(invoke('edit', { path, edits: [] })).rejects.toThrow('binary document');
      expect(readFileSync(join(root, path))).toEqual(original);
    }
    await invoke('write', { path: 'paper.docx.md', content: 'Evidence' });
    expect(readFileSync(join(root, 'paper.docx.md'), 'utf8')).toBe('Evidence');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
