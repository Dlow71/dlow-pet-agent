import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assert, atomicWrite, privateDir } from './util';

const exposures = ['direct', 'deferred', 'codemode', 'hidden'];
export class McpConfig {
  readonly path: string;
  constructor(dataDir: string) { this.path = join(dataDir, 'pi-agent', 'mcp.json'); }
  private read(): any { return existsSync(this.path) ? JSON.parse(readFileSync(this.path, 'utf8')) : { mcpServers: {} }; }
  view() {
    return Object.entries(this.read().mcpServers ?? {}).map(([name, value]) => {
      const c = value as any;
      return { name, command: c.command, args: c.args, url: c.url, type: c.type, description: c.description, enabled: c.enabled !== false, exposure: c.exposure ?? 'codemode' };
    });
  }
  private validate(name: string, config: any) {
    assert(/^[a-zA-Z0-9_.-]{1,100}$/.test(name), 'Invalid MCP server name');
    assert(config && typeof config === 'object' && !Array.isArray(config), 'Invalid MCP configuration');
    assert((typeof config.command === 'string' && config.command.trim()) || typeof config.url === 'string', 'MCP requires a command or URL');
    if (config.url) assert(['https:', 'http:'].includes(new URL(config.url).protocol), 'Invalid MCP URL');
    if (config.args) assert(Array.isArray(config.args) && config.args.every((arg: unknown) => typeof arg === 'string'), 'Invalid MCP arguments');
    if (config.exposure) assert(exposures.includes(config.exposure), 'Invalid MCP exposure');
    return config;
  }
  change(action: string, args: any) {
    const document = this.read(); document.mcpServers ??= {};
    if (action === 'import') {
      const input = JSON.parse(String(args.json));
      const servers = input.mcpServers ?? input.mcp?.servers ?? input.servers;
      assert(servers && typeof servers === 'object' && !Array.isArray(servers), 'Invalid MCP configuration');
      const entries = Object.entries(servers).map(([name, raw]) => {
        const c = raw as any;
        const config = c.type === 'http' || c.type === 'sse' ? { ...c, type: 'streamable-http' } : c;
        return [name, this.validate(name, config)] as const;
      });
      for (const [name, config] of entries) document.mcpServers[name] = config;
    } else {
      assert(/^[a-zA-Z0-9_.-]{1,100}$/.test(args.server), 'Invalid MCP server name');
      if (action === 'save') document.mcpServers[args.server] = this.validate(args.server, { ...document.mcpServers[args.server], ...args.config });
      else if (action === 'delete') delete document.mcpServers[args.server];
      else {
        assert(document.mcpServers[args.server], 'MCP server does not exist');
        if (action === 'toggle') document.mcpServers[args.server].enabled = args.value === true;
        else if (action === 'set_exposure') { assert(exposures.includes(args.value), 'Invalid MCP exposure'); document.mcpServers[args.server].exposure = args.value; }
        else throw new Error('Invalid MCP action');
      }
    }
    privateDir(join(this.path, '..'));
    atomicWrite(this.path, JSON.stringify(document, null, 2));
    return this.view();
  }
}
