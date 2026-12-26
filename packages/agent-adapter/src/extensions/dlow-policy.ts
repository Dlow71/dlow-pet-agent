import type { ExtensionAPI, InlineExtension, ToolCallEvent, ToolCallEventResult } from '@earendil-works/pi-coding-agent';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { relative, resolve, isAbsolute, sep } from 'node:path';
import { canonicalPath, workspacePath } from '../workspace';

export interface PolicyState {
  systemPrompt: string;
  pluginPrompt?: string;
  token: string;
  beforeToolCall: (event: ToolCallEvent) => Promise<ToolCallEventResult | void>;
  onContext?: (messages: AgentMessage[]) => void;
  afterToolResult?: (name: string) => Promise<string | undefined>;
  contextFiles?: () => { path: string; content: string }[];
  scope?: { root: string; unrestricted: boolean; skillRoots: () => string[] };
}
export function createDlowPolicyExtension(state: PolicyState): InlineExtension {
  return { name: 'dlow-policy', factory(pi: ExtensionAPI) {
    pi.on('before_agent_start', event => {
      if (state.contextFiles) event.systemPromptOptions.contextFiles = state.contextFiles();
      // Preserve Pi's native preamble, tool summaries, and extension/tool guidelines by
      // attaching host policy in appendSystemPrompt instead of replacing customPrompt.
      const existing = event.systemPromptOptions.appendSystemPrompt;
      if (!existing) {
        event.systemPromptOptions.appendSystemPrompt = state.systemPrompt;
      } else if (!existing.includes(state.systemPrompt)) {
        event.systemPromptOptions.appendSystemPrompt = `${state.systemPrompt}\n\n${existing}`;
      }
      if (state.pluginPrompt && !event.systemPromptOptions.appendSystemPrompt.includes(state.pluginPrompt)) {
        event.systemPromptOptions.appendSystemPrompt += '\n\n' + state.pluginPrompt;
      }
    });
    pi.on('tool_call', async event => {
      const decision = await state.beforeToolCall(event);
      if (decision?.block) return decision;
      const args = event.input as Record<string, unknown>;
      if (['bash', 'powershell'].includes(event.toolName)) args.timeout = Math.min(300, Math.max(1, Number(args.timeout) || 120));
      const scope = state.scope;
      if (scope && !scope.unrestricted && ['read', 'write', 'edit', 'ls', 'grep', 'find'].includes(event.toolName)) {
        const path = resolve(scope.root, String(args.path ?? '.'));
        const skillRoot = event.toolName === 'read' ? scope.skillRoots().find(root => {
          const part = relative(canonicalPath(root), canonicalPath(path));
          return part !== '..' && !part.startsWith(`..${sep}`) && !isAbsolute(part);
        }) : undefined;
        args.path = await workspacePath(skillRoot ?? scope.root, path);
      }
    });
    pi.on('context_with_system', event => { state.onContext?.(event.messages); });
    pi.on('tool_result', async event => {
      const catalog = await state.afterToolResult?.(event.toolName);
      const content = event.content.map(part => part.type === 'text' && state.token
        ? { ...part, text: part.text.replaceAll(state.token, '[redacted]') } : part);
      if (catalog) content.push({ type: 'text', text: catalog });
      // Pi drops structuredContent whenever a result hook replaces content.
      // Preserve it for nested calls only, with the same redaction as text.
      // Top-level transcripts retain just the one human/model-facing copy.
      if (event.parentToolCallId && event.structuredContent !== undefined) {
        const structured = event.structuredContent;
        const structuredContent = state.token
          ? JSON.parse(JSON.stringify(structured).replaceAll(state.token, '[redacted]'))
          : structured;
        return { content, structuredContent };
      }
      return { content };
    });
  } };
}
