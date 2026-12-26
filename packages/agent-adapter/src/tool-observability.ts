import { isNativeCodemode } from './capability-loader';
import type { ToolInfo } from '@earendil-works/pi-coding-agent';
import type { ChatMessage } from '@dlow-pet/contracts';
import { basename, join } from 'node:path';
import { readFileSync } from 'node:fs';

export function toolObservability(name: string, info?: ToolInfo): Pick<NonNullable<ChatMessage['tool']>, 'category' | 'source'> {
  const sourcePath = info?.sourceInfo.path ?? '';
  const dlow = !info || /^<inline:dlow-/.test(sourcePath);
  if (name.startsWith('mcp__') && (!info || /(?:builtin:mcp|<inline:dlow-native-mcp)/.test(sourcePath))) return { category: 'mcp', source: name.split('__')[1] };
  if (name === 'codemode' && isNativeCodemode(sourcePath)) return { category: 'codemode' };
  if (dlow) {
    if (['read', 'write', 'edit', 'ls', 'grep', 'find', 'bash', 'powershell'].includes(name)) return { category: 'coding' };
    if (name.includes('office') || ['read_file', 'read_feedback', 'write_text_file'].includes(name)) return { category: 'office' };
    if (name.startsWith('browser_')) return { category: 'browser' };
    if (name.includes('canvas')) return { category: 'canvas' };
    if (name === 'delegate_tasks' || name.includes('subagent')) return { category: 'subagent' };
    if (sourcePath) return { category: 'builtin' };
  }
  if (sourcePath && !sourcePath.startsWith('<') && !sourcePath.startsWith('builtin:')) {
    let source = basename(sourcePath);
    if (info?.sourceInfo.origin === 'package') {
      try { const manifest = JSON.parse(readFileSync(join(info.sourceInfo.source, 'package.json'), 'utf8')); if (typeof manifest.name === 'string') source = manifest.name; } catch { /* Local standalone extensions use their filename. */ }
    }
    return { category: 'extension', source: source.slice(0, 214) };
  }
  return { category: /tool.search|codemode|mcp/.test(sourcePath) ? 'builtin' : 'extension', source: sourcePath ? basename(sourcePath) : undefined };
}
