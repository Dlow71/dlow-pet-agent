import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';

export type UiBridge = (method: string, args: Record<string, unknown>) => Promise<unknown>;
const METHODS = new Set([
  'save_automation', 'automation_action', 'run_automation_now', 'review_learned_skill',
  'marketplace',
  'get_snapshot',
  'choose_skill',
  'refresh_skills',
  'skill_action',
  'save_settings',
  'set_access_mode',
  'test_connection',
  'resolve_model_config',
  'inspect_computer_use',
  'choose_workspace',
  'select_workspace',
  'configure_workspace',
  'workspace_action',
  'create_session',
  'delete_session',
  'remove_workspace',
  'browser_preview',
  'browser_interact',
  'open_chat_link',
  'show_browser',
  'select_session',
  'set_session_archived',
  'send_message',
  'session_fork',
  'editor_text', 'list_commands', 'reload_resources', 'resolve_extension_ui', 'resolve_project_trust',
  'dismiss_extension_notification', 'mcp_config', 'mcp_status', 'mcp_action', 'steer', 'follow_up',
  'cancel_run',
  'create_reminder',
  'update_reminder',
  'resolve_approval',
  'preview_asset',
  'upload_asset',
  'export_asset',
  'open_asset',
  'get_transcript',
  'lease',
  'account_login',
  'account_browser_login',
  'account_browser_cancel',
  'account_verify',
  'account_connect',
  'account_refresh',
  'account_setup_agent',
  'account_logout',
  'provider_usage',
]);
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-src 'none'; frame-ancestors 'none'; form-action 'self'";

/** Test-only desktop transport. Never imported by or bundled with the product runtime. */
export class WorkbenchServer {
  private server?: Server;
  private origin = '';
  private prefix = `/w/${randomBytes(16).toString('hex')}/`;
  private bootstraps = new Map<string, number>();
  private sessions = new Map<string, number>();
  private listeners = new Set<ServerResponse>();
  private sequence = 0;
  constructor(
    private root: string,
    private bridge: UiBridge,
  ) {}

  async open(): Promise<string> {
    if (!this.server) {
      await stat(resolve(this.root, 'index.html')).catch(() => {
        throw new Error('The web workbench is missing from this application package');
      });
      const server = createServer((request, response) => {
        void this.handle(request, response);
      });
      this.server = server;
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      this.origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    }
    const now = Date.now();
    for (const [key, expires] of this.bootstraps) if (expires < now) this.bootstraps.delete(key);
    for (const [key, expires] of this.sessions) if (expires < now) this.sessions.delete(key);
    const token = randomBytes(32).toString('base64url');
    this.bootstraps.set(token, now + 60_000);
    return `${this.origin}${this.prefix}index.html#${token}`;
  }

  broadcast(type: string, payload: unknown): void {
    const packet = `id: ${++this.sequence}\nevent: ${type}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const response of this.listeners) {
      if (!response.write(packet)) {
        response.end();
        this.listeners.delete(response);
      }
    }
  }

  async close(): Promise<void> {
    for (const response of this.listeners) response.end();
    this.listeners.clear();
    this.sessions.clear();
    this.bootstraps.clear();
    const server = this.server;
    this.server = undefined;
    if (server) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  private async body(request: IncomingMessage): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = [];
    let length = 0;
    for await (const data of request) {
      const chunk = Buffer.from(data);
      length += chunk.length;
      if (length > 12 * 1024 * 1024) throw new Error('Request exceeds the file size limit');
      chunks.push(chunk);
    }
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new Error('Expected a JSON object');
    return value;
  }

  private authorized(request: IncomingMessage): boolean {
    const token =
      (request.headers.cookie ?? '')
        .split(';')
        .map((value) => value.trim())
        .find((value) => value.startsWith('dlow_workbench='))
        ?.slice('dlow_workbench='.length) ?? '';
    const expires = this.sessions.get(token);
    if (!expires || expires < Date.now()) {
      if (token) this.sessions.delete(token);
      return false;
    }
    this.sessions.set(token, Date.now() + 2 * 60 * 60 * 1000);
    return true;
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Security-Policy', CSP);
    response.setHeader('Referrer-Policy', 'no-referrer');
    const json = (code: number, value: unknown) => {
      response.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify(value));
    };
    try {
      if (request.headers.host !== this.origin.slice(7)) {
        json(403, { error: 'Untrusted Host' });
        return;
      }
      if (request.headers.origin && request.headers.origin !== this.origin) {
        json(403, { error: 'Untrusted Origin' });
        return;
      }
      const url = new URL(request.url ?? '/', this.origin);
      const scoped = url.pathname.startsWith(this.prefix);
      const route = scoped ? '/' + url.pathname.slice(this.prefix.length) : url.pathname;
      if (route.startsWith('/api/') && !scoped) {
        json(404, { error: 'Not found' });
        return;
      }
      if (request.method === 'POST') {
        if (request.headers.origin !== this.origin) {
          json(403, { error: 'A same-origin request is required' });
          return;
        }
        if (!request.headers['content-type']?.startsWith('application/json')) {
          json(415, { error: 'Use application/json' });
          return;
        }
        if (route === '/api/bootstrap') {
          const body = await this.body(request);
          const key = String(body.token ?? '');
          const expires = this.bootstraps.get(key);
          this.bootstraps.delete(key);
          if (!expires || expires < Date.now()) {
            json(401, {
              error:
                'This opening link has expired. Open the workbench from the desktop app again.',
            });
            return;
          }
          const token = randomBytes(32).toString('base64url');
          this.sessions.set(token, Date.now() + 2 * 60 * 60 * 1000);
          response.setHeader(
            'Set-Cookie',
            `dlow_workbench=${token}; HttpOnly; SameSite=Strict; Path=${this.prefix}; Max-Age=7200`,
          );
          json(200, { authenticated: true });
          return;
        }
        if (!this.authorized(request)) {
          json(401, { error: 'Open this workbench from the desktop app to sign in locally' });
          return;
        }
        if (route === '/api/invoke') {
          const body = await this.body(request);
          const method = String(body.method ?? '');
          if (!METHODS.has(method)) {
            json(403, { error: 'This action is not exposed by the web workbench' });
            return;
          }
          const args = body.args ?? {};
          if (typeof args !== 'object' || Array.isArray(args))
            throw new Error('Invalid command arguments');
          const result = await this.bridge(method, args as Record<string, unknown>);
          json(200, { result });
          return;
        }
        json(404, { error: 'Unknown workbench API' });
        return;
      }
      if (request.method !== 'GET') {
        json(405, { error: 'Method not allowed' });
        return;
      }
      if (route === '/api/session') {
        json(this.authorized(request) ? 200 : 401, { authenticated: this.authorized(request) });
        return;
      }
      if (route === '/api/events') {
        if (!this.authorized(request)) {
          json(401, { error: 'Local workbench session expired' });
          return;
        }
        response.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          Connection: 'keep-alive',
        });
        response.write('event: resync\ndata: {}\n\n');
        this.listeners.add(response);
        request.on('close', () => this.listeners.delete(response));
        return;
      }
      if (route.startsWith('/api/')) {
        json(404, { error: 'Unsupported upstream endpoint' });
        return;
      }
      const pathname = decodeURIComponent(route === '/' ? '/pi-web.html' : route);
      const path = resolve(this.root, `.${pathname}`);
      const root = resolve(this.root) + sep;
      if (!path.startsWith(root) || !MIME[extname(path)]) {
        json(404, { error: 'Not found' });
        return;
      }
      const bytes = await readFile(path);
      response.writeHead(200, { 'Content-Type': MIME[extname(path)] });
      response.end(bytes);
    } catch (error) {
      if (response.headersSent) {
        response.end();
        return;
      }
      const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
      json(missing ? 404 : 400, {
        error: missing
          ? 'Not found'
          : error instanceof Error
            ? error.message.slice(0, 500)
            : 'Workbench request failed',
      });
    }
  }
}
