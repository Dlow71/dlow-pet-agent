import type { AgentTool } from '@earendil-works/pi-agent-core';
import type { ExtensionAPI, InlineExtension, ToolDefinition } from '@earendil-works/pi-coding-agent';

export interface DlowToolState {
  tools: Map<string, AgentTool>;
  register?: (tools: AgentTool[]) => void;
}

export function toolExtension(name: string, state: DlowToolState, accepts: (name: string) => boolean): InlineExtension {
  return { name, factory(pi: ExtensionAPI) {
    const register = (tools: AgentTool[]) => {
      for (const tool of tools) {
        state.tools.set(tool.name, tool);
        pi.registerTool({ ...tool,
          execute: (id, args, signal, update) => {
            const current = state.tools.get(tool.name);
            if (!current) throw new Error('Tool is unavailable under the current Host policy');
            return current.execute(id, args, signal, update);
          },
        } as ToolDefinition);
      }
    };
    if (name === 'dlow-capabilities') state.register = register;
    register([...state.tools.values()].filter(tool => accepts(tool.name)));
  } };
}
