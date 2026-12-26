import type { AgentTool } from '@earendil-works/pi-agent-core';
import type { AgentSession } from '@earendil-works/pi-coding-agent';
import type { CapabilityPlugin } from '@dlow-pet/capabilities';

interface Options {
  plugins: CapabilityPlugin[];
  loaded: Set<string>;
  interactive: boolean;
  vision: boolean;
  authorize: (capability: string, signal?: AbortSignal) => Promise<unknown>;
  session: () => AgentSession;
  register: (tools: AgentTool[]) => void;
  remember: (loaded: string[]) => void;
}

const descriptions: Record<string, string> = {
  office:
    'Read, search and compare project files or attachments, inspect Word and PDF feedback, create and revise Office copies.',
  browser: 'Inspect pages, act and verify receipts. Respect the shared tab boundary.',
  computer:
    'Operate apps on Windows or macOS with a vision model, the separate Computer Use runtime and host approval.',
  canvas: 'Check image options, request generation and verify outputs.',
};

export const isNativeCodemode = (path?: string) =>
  path === '<inline:dlow-native-codemode>' || path === 'builtin:codemode';

// Opt in per request. Use the SDK's own QuickJS worker, tool lifecycle and
// policy hooks. There is no additional command executor or model planner.
export function capabilityLoader(options: Options) {
  const { plugins, loaded, interactive } = options;
  let activatedHere = false;
  const tool: AgentTool = {
    name: 'load_capability',
    label: 'Load an assistant capability',
    description: [
      'Load tools on demand. Host permissions still apply.',
      ...plugins.map((p) => p.capability + ' — ' + descriptions[p.capability]),
      interactive &&
        'For multi-step work or custom calculations, compose=true also enables local JavaScript (codemode) for this request, even for an already loaded capability.',
    ]
      .filter(Boolean)
      .join(' '),
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['capability'],
      properties: {
        capability: { type: 'string', enum: plugins.map((p) => p.capability) },
        ...(interactive ? { compose: { type: 'boolean' } } : {}),
      },
    },
    executionMode: 'sequential',
    execute: async (_id, args, signal) => {
      const { capability: name, compose } = args as { capability: string; compose?: boolean };
      const plugin = plugins.find((p) => p.capability === name);
      if (!plugin || (compose && !interactive)) throw new Error('Capability is not enabled');
      await options.authorize(name, signal);
      signal?.throwIfAborted();
      const session = options.session();
      if (!loaded.has(name)) {
        if (name === 'computer' && !options.vision)
          throw new Error(
            'Enable image input for a vision-capable model before using Computer Use',
          );
        if (plugin.load) plugin.tools = await plugin.load(signal);
        signal?.throwIfAborted();
        options.register(plugin.tools);
        session.setActiveToolsByName([
          ...new Set([...session.getActiveToolNames(), ...plugin.tools.map((t) => t.name)]),
        ]);
        loaded.add(name);
        options.remember([...loaded].filter((n) => n !== 'browser'));
      }
      const nativeScript =
        compose &&
        session
          .getAllTools()
          .some((t) => t.name === 'codemode' && isNativeCodemode(t.sourceInfo.path));
      if (nativeScript && !session.getActiveToolNames().includes('codemode')) {
        session.setActiveToolsByName([...session.getActiveToolNames(), 'codemode']);
        activatedHere = session.getActiveToolNames().includes('codemode');
      }
      const active = new Set(session.getActiveToolNames());
      const receipt = {
        loaded: plugin.id,
        tools: plugin.tools.map((t) => t.name).filter((n) => active.has(n)),
        ...(!compose
          ? {}
          : nativeScript && active.has('codemode')
            ? {
                composition: 'codemode',
                guidance:
                  'Use await tools.NAME(args). Return only relevant findings, locations, limitations and saved artifact IDs. Keep source data in local variables.',
              }
            : {
                composition: 'unavailable',
                guidance:
                  'Use the listed tools directly. Narrow the scope or explain any remaining gap.',
              }),
      };
      return {
        content: [{ type: 'text', text: JSON.stringify(receipt) }],
        details: { capability: name },
      };
    },
  };
  return {
    tool,
    release() {
      if (!activatedHere) return;
      activatedHere = false;
      const session = options.session();
      session.setActiveToolsByName(session.getActiveToolNames().filter((n) => n !== 'codemode'));
    },
  };
}
