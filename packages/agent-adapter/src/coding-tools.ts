import type { AgentTool } from '@earendil-works/pi-agent-core';
// Pinned upstream tool factories, without importing Pi's CLI, TUI, auth or extension loader.
import { createAllTools } from '../node_modules/@earendil-works/pi-coding-agent/dist/core/tools/index.js';
import { workspacePath, type Workspace } from './workspace';
export { killTrackedDetachedChildren as cleanupCodingProcesses } from '../node_modules/@earendil-works/pi-coding-agent/dist/utils/shell.js';

export function createWorkspaceTools(workspace: Workspace, unrestricted = false): AgentTool[] {
  const upstream = createAllTools(workspace.root, {
    read: { autoResizeImages: false },
    bash: { exposeSessionEnvironment: false },
    powershell: { exposeSessionEnvironment: false },
  });
  const shell = process.platform === 'win32' ? 'powershell' : 'bash';
  return [
    'read',
    'write',
    'edit',
    'ls',
    'grep',
    'find',
    ...(workspace.commands ? [shell] : []),
  ].map((name) => {
    const tool = upstream[name as keyof typeof upstream];
    return {
      ...tool,
      execute: async (id, raw, signal, update) => {
        const args = { ...(raw as Record<string, unknown>) };
        if (signal?.aborted) throw new Error('Task cancelled');
        if (name === shell) {
          args.timeout = Math.min(300, Math.max(1, Number(args.timeout) || 120));
        } else if (!unrestricted) {
          args.path = await workspacePath(workspace.root, String(args.path ?? '.'));
        }
        return tool.execute(id, args as never, signal, update);
      },
    };
  });
}
