import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type Server } from 'node:http';

export const browserUnavailable =
  'Browser sign-in is unavailable on this server. Use password login.';
export const browserFailed = 'Browser sign-in did not finish. Try again or use password login.';
export const browserExpired = 'Browser sign-in expired. Try again or use password login.';
const page = (success: boolean) =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>DLOWAPI</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f4fafb;color:#163d48;font:16px system-ui}main{max-width:440px;padding:48px;text-align:center}b{display:inline-grid;place-items:center;width:64px;height:64px;border-radius:20px;background:linear-gradient(135deg,#008cfa,#12d7b2);color:white;font-size:32px}h1{font-size:26px}p{color:#526d75;line-height:1.8}</style><main><b>${success ? '✓' : '↗'}</b><h1>${success ? 'You’re connected · 登录成功' : 'Sign-in not completed · 登录未完成'}</h1><p>${success ? 'Return to DLOWAPI to continue.<br>请返回 DLOWAPI，开始你的下一步。' : 'Return to the app and try again.<br>请返回应用重新登录，或选择账号密码登录。'}</p></main></html>`;

/** One ephemeral loopback listener per Host login. No session, key or verifier
 * is sent to the browser; only an expiring PKCE-bound code returns here. */
export class BrowserLogin {
  private server?: Server;
  private timer?: ReturnType<typeof setTimeout>;
  private abort = new AbortController();
  private claimed = false;
  constructor(
    private complete: (input: {
      code: string;
      verifier: string;
      redirectUri: string;
      signal: AbortSignal;
    }) => Promise<void>,
    private failed: (message: string) => void,
  ) {}
  cancel() {
    this.abort.abort();
    clearTimeout(this.timer);
    this.server?.close();
    this.server?.closeAllConnections();
  }
  async start(base: string, openExternal: (url: string) => Promise<unknown>, timeoutMs = 300000) {
    try {
      const response = await fetch(base + '/api/desktop-auth/config', {
        redirect: 'error',
        signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(12000)]),
      });
      const raw = await response.text();
      if (!response.ok || raw.length > 8192) throw new Error(browserUnavailable);
      const config = JSON.parse(raw);
      if (
        config?.success !== true ||
        config.data?.version !== 1 ||
        config.data.client_id !== 'dlow-desktop' ||
        config.data.authorization_path !== '/desktop-connect'
      )
        throw new Error(browserUnavailable);
    } catch {
      throw new Error(browserUnavailable);
    }
    this.abort.signal.throwIfAborted();
    const state = randomBytes(32).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    let redirectUri = '';
    this.server = createServer((request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('Referrer-Policy', 'no-referrer');
      response.setHeader('X-Content-Type-Options', 'nosniff');
      response.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      );
      const callback = new URL(redirectUri);
      if (
        request.method !== 'GET' ||
        request.headers.host !== callback.host ||
        request.headers.origin ||
        (request.url?.length ?? 0) > 2048
      ) {
        response.writeHead(400).end();
        return;
      }
      const url = new URL(request.url ?? '/', redirectUri);
      const returned = url.searchParams.get('state') ?? '';
      if (
        url.origin !== callback.origin ||
        url.pathname !== '/callback' ||
        !/^[A-Za-z0-9_-]{43}$/.test(returned) ||
        !timingSafeEqual(Buffer.from(returned), Buffer.from(state)) ||
        url.searchParams.getAll('state').length !== 1 ||
        this.claimed ||
        this.abort.signal.aborted
      ) {
        response.writeHead(400).end();
        return;
      }
      const code = url.searchParams.get('code') ?? '';
      const denied = url.searchParams.get('error') === 'access_denied';
      if (
        (url.searchParams.has('error') &&
          (!denied ||
            url.searchParams.getAll('error').length !== 1 ||
            url.searchParams.has('code'))) ||
        (!denied &&
          (!/^[a-f0-9]{64}$/.test(code) || url.searchParams.getAll('code').length !== 1)) ||
        [...url.searchParams.keys()].some((key) => !['code', 'state', 'error'].includes(key))
      ) {
        response.writeHead(400).end();
        return;
      }
      this.claimed = true;
      clearTimeout(this.timer);
      void (async () => {
        try {
          if (denied) throw new Error(browserFailed);
          await this.complete({ code, verifier, redirectUri, signal: this.abort.signal });
          response.setHeader('Content-Type', 'text/html; charset=utf-8');
          response.end(page(true));
        } catch {
          response.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' }).end(page(false));
          if (!this.abort.signal.aborted) this.failed(browserFailed);
        } finally {
          this.server?.close();
        }
      })();
    });
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(0, '127.0.0.1', () => resolve());
    });
    if (this.abort.signal.aborted) {
      this.cancel();
      return;
    }
    const port = (this.server.address() as { port: number }).port;
    redirectUri = `http://127.0.0.1:${port}/callback`;
    const target = new URL(base + '/desktop-connect');
    for (const [key, value] of Object.entries({
      client_id: 'dlow-desktop',
      response_type: 'code',
      redirect_uri: redirectUri,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state,
    }))
      target.searchParams.set(key, value);
    this.timer = setTimeout(() => {
      this.failed(browserExpired);
      this.cancel();
    }, timeoutMs);
    this.timer.unref?.();
    try {
      await openExternal(target.href);
    } catch {
      this.cancel();
      throw new Error(browserFailed);
    }
  }
}
