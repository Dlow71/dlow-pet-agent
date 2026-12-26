import type { AgentTool } from '@earendil-works/pi-agent-core';
// Pinned upstream tool factories, without importing Pi's CLI, TUI, auth or extension loader.
import { createReadToolDefinition, createWriteToolDefinition, createEditToolDefinition, createLsToolDefinition, createGrepToolDefinition, createFindToolDefinition, createBashToolDefinition, createPowerShellToolDefinition } from '@earendil-works/pi-coding-agent';
import { canonicalPath, workspacePath, type Workspace } from './workspace';
import { resolve, relative, isAbsolute } from 'node:path';


export function createWorkspaceTools(workspace: Workspace, unrestricted = false, skillRoots: () => string[] = () => []): AgentTool[] {
  // AgentTool factories drop native prompt metadata; keep definitions through registration.
  const upstream = { read: createReadToolDefinition(workspace.root, { autoResizeImages: false }), write: createWriteToolDefinition(workspace.root), edit: createEditToolDefinition(workspace.root), ls: createLsToolDefinition(workspace.root), grep: createGrepToolDefinition(workspace.root), find: createFindToolDefinition(workspace.root), bash: createBashToolDefinition(workspace.root, { exposeSessionEnvironment: false }), powershell: createPowerShellToolDefinition(workspace.root, { exposeSessionEnvironment: false }) };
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
          const skillRoot = name === 'read' ? skillRoots().find(root => {
            const path = relative(canonicalPath(root), canonicalPath(selected));
            return path !== '..' && !path.startsWith('../') && !path.startsWith('..\\') && !isAbsolute(path);
          }) : undefined;
          args.path = await workspacePath(skillRoot ?? workspace.root, selected);
        }
        // The upstream text tools would decode an archive as UTF-8, or
        // truncate it outright. Leave binary work to a format-aware tool.
        if (['read', 'write', 'edit'].includes(name) && /\.(docx|xlsx|pptx|pdf)$/i.test(String(args.path))) {
          throw new Error(name === 'read'
            ? 'Binary document. Use the Office read_file tool on a project path or attachment. For Word or PDF comments use read_feedback.'
            : 'Text tools cannot save a binary document. Use edit_office or create_office for a new Office copy. For a PDF, save notes separately.');
        }
        return tool.execute(id, args as never, signal, update, undefined as never);
      },
    };
  });
}
