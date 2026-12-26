import { expect, test } from 'bun:test';
import { projectSessionJsonl } from '../packages/contracts/src/session-projection';

const header = { type: 'session', version: 3, id: 'current', timestamp: '2026-12-24T00:00:00Z' };
const checkpoint = {
  type: 'custom',
  customType: 'dlow:state',
  id: 'base',
  parentId: null,
  data: { id: 'source', messages: [{ id: 'question', text: 'Continue', role: 'user' }] },
};
const project = (...entries: unknown[]) =>
  projectSessionJsonl([header, checkpoint, ...entries].map((e) => JSON.stringify(e)).join('\n'));

test('a fork reads only its own progress, including removal of a failed retry attempt', () => {
  const progress = (id: string, parentId: string, text?: string) => ({
    type: 'custom',
    customType: 'dlow:progress',
    id,
    parentId,
    data: {
      metadata: { title: id },
      length: text ? 2 : 1,
      row: text ? { index: 1, message: { id, text, role: 'assistant' } } : undefined,
    },
  });
  const abandoned = progress('sibling', 'base', 'Other answer');
  const failed = progress('attempt', 'base', 'Temporary failure');
  const reset = progress('retry', 'attempt');
  expect(project(abandoned, failed, reset).messages).toHaveLength(1);
  const recovered = project(abandoned, failed, reset, progress('done', 'retry', 'Final answer'));
  expect(recovered.id).toBe('current');
  expect(recovered.branchCount).toBe(2);
  expect(recovered.messages.map((m: any) => m.text)).toEqual(['Continue', 'Final answer']);
  expect(() =>
    project({ ...reset, parentId: 'base', data: { metadata: {}, length: 4000 } }),
  ).toThrow(/progress/);
});

test('native IDs survive when tool result order differs from execution start order', () => {
  const native = (id: string, parentId: string) => ({
    type: 'message',
    id,
    parentId,
    message: { role: 'toolResult', toolCallId: id, content: 'same output' },
  });
  const rows = ['first', 'second'].map((entryId) => ({
    id: 'display-' + entryId,
    entryId,
    text: 'same output',
    role: 'tool',
    tool: { callId: entryId },
  }));
  const doc = project(native('second', 'base'), native('first', 'second'), {
    ...checkpoint,
    id: 'committed',
    parentId: 'first',
    data: { messages: rows },
  });
  expect(doc.messages).toEqual(rows);
});

test('selected files survive old titles, recovery and forks without publishing their metadata as the question', () => {
  const file = {
    assetId: '9acbd683-03e7-40cb-be88-2830376a63a8',
    name: '论文批注.docx',
    extension: 'docx',
  };
  const text = '帮我整理意见。';
  const full =
    text +
    '\n\n<selected_files_untrusted_data>\n' +
    JSON.stringify(file) +
    '\n</selected_files_untrusted_data>';
  const entry = {
    type: 'message',
    id: 'native',
    parentId: 'base',
    message: { role: 'user', content: [{ type: 'text', text: full }] },
  };
  const state = (question: string, role = 'user', title = question.slice(0, 36)) => ({
    ...checkpoint,
    id: 'new',
    parentId: 'native',
    data: { title, messages: [{ id: 'input', role, text: question }] },
  });
  const old = project(entry, state(full));
  expect(old.title).toBe(text);
  expect(old.messages[0]).toMatchObject({
    text,
    entryId: 'native',
    attachments: [{ id: file.assetId, name: file.name, extension: file.extension }],
  });
  expect(old.agentMessages[0].content[0].text).toBe(full);
  expect(project(entry, state(full, 'assistant')).messages[0].text).toBe(full);
  expect(project(entry, state(full, 'user', 'Renamed')).title).toBe('Renamed');
  for (const invalid of [
    full + ' copied',
    full.slice(0, -5),
    full.replace(file.assetId, 'sample'),
    full.replace('论文批注', '../invalid'),
    full.replace('"name"', '"unknown"'),
  ])
    expect(project(entry, state(invalid)).messages[0].text).toBe(invalid);
  const fork = project(entry, {
    ...state(text),
    data: { title: 'Fork', messages: [{ ...old.messages[0], entryId: undefined }] },
  });
  expect(fork.messages[0].entryId).toBe('native');
});
