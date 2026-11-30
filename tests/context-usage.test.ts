import { expect, test } from 'bun:test';
import { estimateMessageTokens } from '../packages/agent-adapter/src/context-usage';

test('estimated context accounts for UTF-8 text without counting image base64 as prompt text', () => {
  const latin = estimateMessageTokens({ role: 'user', content: 'a'.repeat(1000), timestamp: 1 });
  const chinese = estimateMessageTokens({ role: 'user', content: '中'.repeat(1000), timestamp: 1 });
  expect(chinese).toBeGreaterThan(latin * 2);
  const image = estimateMessageTokens({
    role: 'user',
    timestamp: 1,
    content: [{ type: 'image', mimeType: 'image/png', data: 'X'.repeat(1024 * 1024) }],
  });
  expect(image).toBeGreaterThan(1000);
  expect(image).toBeLessThan(5000);
});
