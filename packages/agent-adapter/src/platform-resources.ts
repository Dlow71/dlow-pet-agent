import { VERSION, createMcpExtension, createCodemodeExtension, createToolSearchExtension, type AgentSession, type DefaultResourceLoader, type ExtensionAPI, type InlineExtension, type ExtensionCommandContext, type RegisteredCommand } from '@earendil-works/pi-coding-agent';
import type { RuntimeCommandView, McpServerStatusView } from '@dlow-pet/contracts';
import { ExtensionUiBridge } from './extension-ui-bridge';
import { join } from 'node:path';

/** Uses the SDK's public command interface for MCP management; no parallel MCP client or OAuth. */
export function nativePlatform(agentDir: string, bridge: ExtensionUiBridge, openUrl: (url: string) => void) {
  let command: RegisteredCommand | undefined;
  const mcp = createMcpExtension({ logPath: join(agentDir, 'mcp.log'), openUrl });
  const extensions: InlineExtension[] = [
    // Composing existing tools must not add an implicit provider route or paid model call.
    { name: 'dlow-native-codemode', factory: createCodemodeExtension({ models: false }) },
    { name: 'dlow-native-tool-search', factory: createToolSearchExtension() },
    { name: 'dlow-native-mcp', factory: api => mcp(new Proxy(api, {
      get(target, key) {
        if (key === 'registerCommand') return (name: string, value: Omit<RegisteredCommand, 'name' | 'sourceInfo'>) => {
          if (name === 'mcp') command = { ...value, name, sourceInfo: {} as never };
          return target.registerCommand(name, value);
        };
        return Reflect.get(target, key);
      },
    }) as ExtensionAPI) },
  ];
  async function invoke(session: AgentSession, action = '', server = '') {
    if (!command) throw new Error('MCP extension is unavailable');
    await command.handler([action, server].filter(Boolean).join(' '), session.extensionRunner.createCommandContext() as ExtensionCommandContext);
  }
  async function status(session: AgentSession) {
    let raw = '';
    bridge.captureNotify = message => { raw += message; return true; };
    try { await invoke(session); } finally { bridge.captureNotify = undefined; }
    const tools = session.getAllTools().map(t => t.name);
    const servers: McpServerStatusView[] = [];
    for (const line of raw.split('\n')) {
      const match = /^(.+?): (.+) \((direct|deferred|codemode|hidden)\)$/.exec(line);
      if (match) {
        const names = tools.filter(name => name.startsWith(`mcp__${match[1]}__`));
        servers.push({ name: match[1], state: match[2].replace(/, \d+ tools$/, ''), exposure: match[3] as McpServerStatusView['exposure'], toolCount: Number(/, (\d+) tools$/.exec(match[2])?.[1] ?? names.length), tools: names });
      } else if (line.startsWith('    ') && servers.length) servers.at(-1)!.error = [servers.at(-1)!.error, line.trim()].filter(Boolean).join('\n');
    }
    return { servers, diagnostics: raw };
  }
  return { extensions, invoke, status };
}

export async function bindPlatformSession(session: AgentSession, bridge: ExtensionUiBridge, diagnostic: (message: string) => void) {
  const unavailable = async () => { diagnostic('session_change_requires_host'); return { cancelled: true }; };
  await session.bindExtensions({ mode: 'rpc', uiContext: bridge.ui, onError: error => diagnostic(error.error),
    commandContextActions: {
      waitForIdle: () => session.waitForIdle(),
      newSession: unavailable, fork: unavailable, switchSession: unavailable,
      navigateTree: async (targetId, options) => ({ cancelled: (await session.navigateTree(targetId, options)).cancelled }),
      reload: async () => { await session.waitForIdle(); await session.reload(); },
    },
  });
}
export function platformCommands(session: AgentSession, loader: DefaultResourceLoader) {
  const commands: RuntimeCommandView[] = [
    ...session.extensionRunner.getRegisteredCommands().map(c => ({ name: c.invocationName, description: c.description ?? '', source: 'extension' as const, plugin: c.sourceInfo.origin === 'package' })),
    ...session.promptTemplates.map(p => ({ name: p.name, description: p.description, source: 'prompt' as const, plugin: p.sourceInfo.origin === 'package' })),
    ...loader.getSkills().skills.map(s => ({ name: `skill:${s.name}`, description: s.description, source: 'skill' as const, plugin: s.sourceInfo.origin === 'package' })),
  ];
  return { commands: [...new Map(commands.map(c => [c.name, c])).values()], diagnostics: [...loader.getExtensions().errors, ...loader.getExtensions().warnings ?? [], ...loader.getSkills().diagnostics, ...loader.getPrompts().diagnostics], engine: { sdkVersion: VERSION, extensionCount: loader.getExtensions().extensions.length, toolCount: session.getAllTools().length } };
}
