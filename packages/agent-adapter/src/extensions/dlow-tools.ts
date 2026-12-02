import type { AgentTool } from '@earendil-works/pi-agent-core';
import type { ExtensionAPI, InlineExtension, ToolDefinition } from '@earendil-works/pi-coding-agent';

export interface DlowToolState {
  tools: Map<string, AgentTool>;
  register?: (tools: AgentTool[]) => void;
}

export function toolExtension(name: string, state: DlowToolState, accepts: (name: string) => boolean): InlineExtension {
  return { name, factory(pi: ExtensionAPI) {
    if (name === 'dlow-capabilities') {
      // Pi commands use the public event bus because only tool contexts have executeTool().
      const off = pi.events.on('dlow:host-tool', async (raw: any) => {
        if (!raw || typeof raw.resolve !== 'function' || typeof raw.reject !== 'function') return;
        try {
          if (!['stage_learned_skill', 'install_forged_plugin'].includes(raw.name)) throw Error('Unsupported Host tool');
          const tool = state.tools.get(raw.name); if (!tool) throw Error('Tool is unavailable under the current Host policy');
          raw.resolve(await tool.execute(crypto.randomUUID(), raw.args, raw.signal));
        } catch (error) { raw.reject(error); }
      });
      pi.on('session_shutdown', () => { off(); });
    }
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
