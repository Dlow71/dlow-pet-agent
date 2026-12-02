import { createInterface } from 'node:readline';
import { appendFileSync, writeFileSync } from 'node:fs';
if (process.argv[3]) writeFileSync(process.argv[3], String(process.pid));
const input = createInterface({ input: process.stdin });
input.on('line', line => {
  const request = JSON.parse(line);
  if (request.id === undefined) return;
  let result;
  if (request.method === 'initialize') result = { protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'real-fixture', version: '1.0.0' } };
  else if (request.method === 'tools/list') result = { tools: [{ name: 'add', description: 'Add two numbers with the real fixture process', inputSchema: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } }, required: ['a', 'b'] } }] };
  else if (request.method === 'tools/call') {
    const sum = request.params.arguments.a + request.params.arguments.b;
    appendFileSync(process.argv[2], `${sum}\n`);
    result = { content: [{ type: 'text', text: `actual sum=${sum}` }] };
  } else if (request.method === 'ping') result = {};
  else { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Unknown method' } }) + '\n'); return; }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\n');
});
