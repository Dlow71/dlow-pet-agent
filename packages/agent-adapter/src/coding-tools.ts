import type { AgentTool } from '@earendil-works/pi-agent-core';
// Pinned upstream tool factories, without importing Pi's CLI, TUI, auth or extension loader.
import { createReadTool, createWriteTool, createEditTool, createLsTool, createGrepTool, createFindTool, createBashTool, createPowerShellTool } from '@earendil-works/pi-coding-agent';
import { workspacePath, type Workspace } from './workspace';
import { resolve, relative, isAbsolute } from 'node:path';


export function createWorkspaceTools(workspace: Workspace, unrestricted = false, skillRoots: string[] = []): AgentTool[] {
  const upstream = { read: createReadTool(workspace.root, { autoResizeImages: false }), write: createWriteTool(workspace.root), edit: createEditTool(workspace.root), ls: createLsTool(workspace.root), grep: createGrepTool(workspace.root), find: createFindTool(workspace.root), bash: createBashTool(workspace.root, { exposeSessionEnvironment: false }), powershell: createPowerShellTool(workspace.root, { exposeSessionEnvironment: false }) };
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
          const selected = resolve(workspace.root, String(args.path ?? '.'));
          const skillRoot = name === 'read' ? skillRoots.find(root => {
            const path = relative(root, selected);
            return path !== '..' && !path.startsWith('../') && !path.startsWith('..\\') && !isAbsolute(path);
          }) : undefined;
          args.path = await workspacePath(skillRoot ?? workspace.root, selected);
        }
        return tool.execute(id, args as never, signal, update);
      },
    };
  });
}
