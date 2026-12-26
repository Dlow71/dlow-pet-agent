import { documentTools } from './document-tools';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import type { CapabilityId, CapabilitySettings } from '@dlow-pet/contracts';
import { browserTools } from './browser-tools';
import { ManagedBrowser } from './browser';
import { loadComputerTools } from './computer';
export { ManagedBrowser } from './browser';

export interface CapabilityPlugin {
  id: string;
  version: string;
  capability: CapabilityId;
  tools: AgentTool[];
  load?: (signal?: AbortSignal) => Promise<AgentTool[]>;
}
export interface CapabilityContext {
  enabled: CapabilitySettings;
  callHost: (name: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<any>;
  operationId: (callId: string) => string;
  projectId?: string;
  readProjectDocument?: (path: string, signal?: AbortSignal) => Promise<Uint8Array>;
  browser?: ManagedBrowser;
  browserMode?: 'shared' | 'embedded';
}

const object = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
const string = { type: 'string' };

export function createCapabilities(context: CapabilityContext): {
  plugins: CapabilityPlugin[];
  tools: AgentTool[];
  clearDocumentCache: () => void;
  dispose: () => Promise<void>;
} {
  const cache: import('./office').ReviewCache = {};
  const browser = context.browser ?? new ManagedBrowser(context.callHost);
  const plugins: CapabilityPlugin[] = [];
  const register = (
    capability: CapabilityId,
    tools: AgentTool[],
    load?: CapabilityPlugin['load'],
  ) => {
    if (!context.enabled[capability]) return;
    const guard = (tool: AgentTool): AgentTool => ({
      ...tool,
      execute: async (callId, args, signal, onUpdate) => {
        const project =
          capability === 'office' && context.projectId && (args as { path?: string })?.path;
        await context.callHost(
          'check_capability',
          {
            capability,
            ...(project ? { workspaceId: context.projectId } : {}),
          },
          signal,
        );
        signal?.throwIfAborted();
        return tool.execute(callId, args, signal, onUpdate);
      },
    });
    plugins.push({
      id: `dlow.${capability}`,
      version: '1.0.0',
      capability,
      tools: tools.map(guard),
      ...(load ? { load: async (signal?: AbortSignal) => (await load(signal)).map(guard) } : {}),
    });
  };
  const receipt = (value: unknown) => ({
    content: [{ type: 'text' as const, text: JSON.stringify(value) }],
    details: value,
  });
  register('office', documentTools(context, cache));
  register('browser', browserTools(context, browser));
  register('canvas', [
    {
      name: 'canvas_image_config',
      label: 'Read Canvas image options',
      description:
        'Read the actual model, size and quality choices from the connected Canvas creative workspace. The user must first connect Canvas in the app.',
      parameters: object({}),
      execute: async (_id, _args, signal) =>
        receipt(
          await context.callHost(
            'canvas_tool',
            { name: 'workbench_image_get_config', input: {} },
            signal,
          ),
        ),
    },
    {
      name: 'canvas_generate_image',
      label: 'Generate an image in Canvas',
      description:
        'Submit an image task to the connected Canvas workspace. Use canvas_image_config first. Submission returns a taskId; it is not completion. Poll canvas_generation_status and report actual success or failure.',
      parameters: object(
        {
          prompt: { type: 'string', maxLength: 8000 },
          model: string,
          size: string,
          quality: string,
          count: { type: 'integer', minimum: 1, maximum: 4 },
          imageOutputFormat: { type: 'string', enum: ['png', 'gif'] },
        },
        ['prompt'],
      ),
      replay: 'never',
      execute: async (_id, args, signal) =>
        receipt(
          await context.callHost(
            'canvas_tool',
            { name: 'workbench_image_generate', input: args as Record<string, unknown> },
            signal,
          ),
        ),
    },
    {
      name: 'canvas_generation_status',
      label: 'Check Canvas task results',
      description:
        'Check the actual status of a Canvas image task, waiting up to 5 seconds by default (0–15 seconds supported). Successful stored image results are imported as real artifacts into this conversation. Do not claim a queued or running task has finished.',
      parameters: object(
        { taskId: string, waitSeconds: { type: 'integer', minimum: 0, maximum: 15 } },
        ['taskId'],
      ),
      execute: async (_id, args, signal) =>
        receipt(
          await context.callHost(
            'canvas_tool',
            {
              name: 'generation_get_status',
              input: { ...(args as object), scope: 'image', limit: 1 },
            },
            signal,
          ),
        ),
    },
  ]);
  register('computer', [], (signal) => loadComputerTools(context.callHost, signal));
  const tools = plugins.flatMap((plugin) => plugin.tools);
  const names = new Set<string>();
  for (const tool of tools) {
    if (names.has(tool.name)) throw new Error(`Duplicate capability tool: ${tool.name}`);
    names.add(tool.name);
  }
  const clearDocumentCache = () => {
    cache.last = undefined;
    cache.body = undefined;
    cache.versions?.clear();
  };
  return {
    plugins,
    tools,
    clearDocumentCache,
    dispose: () => {
      clearDocumentCache();
      return browser.dispose();
    },
  };
}
