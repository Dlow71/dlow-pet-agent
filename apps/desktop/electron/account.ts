import { parsePlatformCatalog, legacyChatModel, type PlatformCatalog } from './platform';
import type {
  AccountView,
  ProviderSettings,
  ModelProvider,
} from '../../../packages/contracts/src/index';
import { Keychain, type SecretStore, Credentials } from './credentials';
import { accountBase, assert, Serial, text, hash, uuid } from './util';
import type { SettingsStore } from './settings';
import { BrowserLogin, browserUnavailable } from './browser-login';
import {
  providerServices,
  providerService,
  providerGroupName,
  providerLabel,
} from '../../../packages/contracts/src/model-catalog';
type Credential = {
  base_url: string;
  user_id: number;
  cookie?: string | null;
  access_token?: string | null;
};
export const signedOut = (): AccountView => ({
  status: 'signed_out',
  baseUrl: 'https://www.dlowapi.me',
  display: { kind: 'QUOTA', quotaPerUnit: null, symbol: '', rate: 1 },
  subscriptions: [],
});
export async function fetchJson(url: string, options: RequestInit = {}): Promise<any> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...options,
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
    });
  } catch {
    throw new Error('Cannot reach the service');
  }
  assert(response.ok, `Service returned HTTP ${response.status}`);
  const body = await response.text();
  assert(body.length <= 4 * 1024 * 1024, 'Service response is too large');
  try {
    return JSON.parse(body);
  } catch {
    throw new Error('Service returned invalid JSON');
  }
}
function data(body: any) {
  assert(body?.success === true, 'Account request failed; verify your credentials');
  return body.data;
}
export function quotaDisplay(m: any): AccountView['display'] {
  const kind = m?.quota_display_type ?? 'QUOTA',
    unit = m?.quota_per_unit;
  const rate =
    kind === 'USD'
      ? 1
      : kind === 'CNY'
        ? m.usd_exchange_rate
        : kind === 'CUSTOM'
          ? m.custom_currency_exchange_rate
          : null;
  const symbol =
    kind === 'USD'
      ? '$'
      : kind === 'CNY'
        ? '¥'
        : kind === 'CUSTOM'
          ? (m.custom_currency_symbol ?? '¤')
          : '';
  return unit > 0 && rate > 0 ? { kind, quotaPerUnit: unit, symbol, rate } : signedOut().display;
}
export function accountView(base: string, user: any, subscriptions: any, status: any): AccountView {
  assert(
    Number.isInteger(user?.id) && user.id > 0 && typeof user.quota === 'number',
    'Account response is missing its user ID or wallet quota',
  );
  const view: AccountView = {
    ...signedOut(),
    status: 'signed_in',
    baseUrl: base,
    user: { id: user.id, username: user.username, displayName: user.display_name },
    wallet: {
      remainingQuota: user.quota,
      usedQuota: user.used_quota,
      requestCount: user.request_count,
    },
    fetchedAt: Date.now(),
    display: quotaDisplay(status),
  };
  const instances = subscriptions?.all_subscriptions ?? subscriptions?.subscriptions;
  if (!Array.isArray(instances)) view.subscriptionError = 'Cannot load subscription usage';
  else
    for (const summary of instances.slice(0, 200)) {
      const s = summary.subscription ?? summary;
      if (![s.id, s.amount_total, s.amount_used].every(Number.isFinite)) {
        view.subscriptionError = 'Some subscriptions have incomplete usage snapshots';
        continue;
      }
      const plan = subscriptions.plans?.find((p: any) => p.id === s.plan_id),
        period = plan?.quota_reset_period ?? 'unknown';
      const remaining = s.amount_total > 0 ? Math.max(0, s.amount_total - s.amount_used) : null;
      view.subscriptions.push({
        id: s.id,
        title: s.plan_title || plan?.title || 'Subscription',
        status: s.status,
        totalQuota: s.amount_total,
        usedQuota: s.amount_used,
        remainingQuota: remaining,
        remainingPercent:
          remaining === null ? null : Math.min(100, (remaining / s.amount_total) * 100),
        unlimited: s.amount_total <= 0,
        endsAt: s.end_time > 0 ? s.end_time * 1000 : null,
        resetPeriod: period,
        nextResetAt:
          !['never', 'unknown'].includes(period) && s.next_reset_time > 0
            ? s.next_reset_time * 1000
            : null,
      });
    }
  return view;
}
export class Account {
  view = signedOut();
  private credential?: Credential;
  private pending?: { base: string; cookies: string; started: number };
  private serial = new Serial();
  private browserFlow?: BrowserLogin;
  private restoring?: Promise<void>;
  constructor(readonly secrets: SecretStore = new Keychain()) {}
  private async fetchView(c: Credential) {
    accountBase(c.base_url);
    const headers: Record<string, string> = { 'New-Api-User': String(c.user_id) };
    if (c.cookie) headers.Cookie = c.cookie;
    if (c.access_token) headers.Authorization = `Bearer ${c.access_token}`;
    const user = data(await fetchJson(`${c.base_url}/api/user/self`, { headers }));
    assert(user.id === c.user_id, 'Account identity changed; sign in again');
    const [subscriptions, status] = await Promise.allSettled([
      fetchJson(`${c.base_url}/api/subscription/self`, { headers }).then(data),
      fetchJson(`${c.base_url}/api/status`).then(data),
    ]);
    return accountView(
      c.base_url,
      user,
      subscriptions.status === 'fulfilled' ? subscriptions.value : null,
      status.status === 'fulfilled' ? status.value : null,
    );
  }
  private async finish(c: Credential, current = () => true) {
    const view = await this.fetchView(c);
    assert(current(), 'Login cancelled');
    await this.secrets.save('newapi-account', JSON.stringify(c));
    if (!current()) {
      await this.secrets.remove('newapi-account');
      throw new Error('Login cancelled');
    }
    this.credential = c;
    this.view = view;
    this.pending = undefined;
    return view;
  }
  private async loginRequest(
    base: string,
    path: string,
    payload: unknown,
    cookie = '',
    signal?: AbortSignal,
  ) {
    let response: Response;
    try {
      response = await fetch(`${base}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
        body: JSON.stringify(payload),
        redirect: 'error',
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(12000)])
          : AbortSignal.timeout(12000),
      });
    } catch {
      throw new Error('Cannot reach the account login service');
    }
    assert(response.ok, `Account service returned HTTP ${response.status}`);
    const body = await response.text();
    assert(body.length <= 1048576, 'Account response too large');
    let result: any;
    try {
      result = JSON.parse(body);
    } catch {
      throw new Error('Invalid account response');
    }
    const cookies = new Map(
      cookie
        .split(';')
        .filter(Boolean)
        .map((item) => {
          const [key, ...value] = item.trim().split('=');
          return [key, value.join('=')];
        }),
    );
    for (const item of response.headers.getSetCookie()) {
      const [key, ...value] = item.split(';')[0].split('=');
      cookies.set(key, value.join('='));
    }
    return { value: data(result), cookies: [...cookies].map(([k, v]) => `${k}=${v}`).join('; ') };
  }
  cancelBrowserLogin() {
    this.browserFlow?.cancel();
    this.browserFlow = undefined;
    delete this.view.browserLogin;
  }
  async browserLogin(
    baseUrl: string,
    openExternal: (url: string) => Promise<unknown>,
    changed: () => void,
    connected: () => Promise<void>,
  ) {
    this.cancelBrowserLogin();
    const base = accountBase(baseUrl);
    const fail = (message: string) => {
      if (this.browserFlow !== flow) return;
      this.view.browserLogin = { phase: 'error', error: message };
      changed();
    };
    const flow = new BrowserLogin(async ({ code, verifier, redirectUri, signal }) => {
      await this.serial.run(async () => {
        assert(this.browserFlow === flow, 'Login cancelled');
        const { value, cookies } = await this.loginRequest(
          base,
          '/api/desktop-auth/token',
          {
            client_id: 'dlow-desktop',
            grant_type: 'authorization_code',
            code,
            redirect_uri: redirectUri,
            code_verifier: verifier,
          },
          '',
          signal,
        );
        assert(cookies, 'The service did not issue an account session');
        await this.finish(
          { base_url: base, user_id: value.id, cookie: cookies, access_token: null },
          () => this.browserFlow === flow,
        );
      });
      if (this.browserFlow !== flow) return;
      changed();
      await connected();
      if (this.browserFlow === flow) this.browserFlow = undefined;
    }, fail);
    this.browserFlow = flow;
    this.view = {
      ...signedOut(),
      baseUrl: base,
      browserLogin: { phase: 'waiting', expiresAt: Date.now() + 300000 },
    };
    changed();
    try {
      await flow.start(base, openExternal);
    } catch (error) {
      if (this.browserFlow === flow) {
        flow.cancel();
        fail(error instanceof Error ? error.message : browserUnavailable);
      }
    }
    return this.view;
  }
  login(baseUrl: string, username: string, password: string) {
    this.cancelBrowserLogin();
    return this.serial.run(async () => {
      const base = accountBase(baseUrl);
      text(username, 200, 'Username');
      text(password, 8192, 'Password');
      const { value, cookies } = await this.loginRequest(base, '/api/user/login', {
        username: username.trim(),
        password,
      });
      if (value.require_2fa) {
        this.pending = { base, cookies, started: Date.now() };
        this.view = { ...signedOut(), baseUrl: base, status: 'needs_2fa' };
        return this.view;
      }
      assert(cookies, 'The service did not issue an account session');
      return this.finish({
        base_url: base,
        user_id: value.id,
        cookie: cookies,
        access_token: null,
      });
    });
  }
  verify(code: string) {
    return this.serial.run(async () => {
      text(code, 40, 'Verification code');
      const p = this.pending;
      assert(p && Date.now() - p.started < 600000, 'Login verification expired; sign in again');
      const { value, cookies } = await this.loginRequest(
        p.base,
        '/api/user/login/2fa',
        { code },
        p.cookies,
      );
      return this.finish({
        base_url: p.base,
        user_id: value.id,
        cookie: cookies,
        access_token: null,
      });
    });
  }
  connect(baseUrl: string, userId: number, token: string) {
    this.cancelBrowserLogin();
    return this.serial.run(async () => {
      assert(Number.isInteger(userId) && userId > 0, 'Enter a valid user ID');
      text(token, 8192, 'Account access token');
      return this.finish({
        base_url: accountBase(baseUrl),
        user_id: userId,
        access_token: token.trim(),
        cookie: null,
      });
    });
  }
  private async refreshView(credential: Credential) {
    try {
      const connection = this.view.agentConnection;
      this.view = await this.fetchView(credential);
      this.view.agentConnection = connection;
      return this.view;
    } catch (e) {
      this.view.error = 'Cannot refresh account usage; check your connection or sign in again';
      throw e;
    }
  }
  refresh() {
    this.cancelBrowserLogin();
    return this.serial.run(async () => {
      if (!this.credential) {
        const saved = await this.secrets.read('newapi-account');
        assert(saved, 'No saved account session; sign in first');
        this.credential = JSON.parse(saved);
      }
      return this.refreshView(this.credential!);
    });
  }
  restore(settings: SettingsStore) {
    // macOS can ask the user for permission on every credential read.
    return (this.restoring ??= this.restoreSavedSession(settings).finally(() => {
      this.restoring = undefined;
    }));
  }
  private async restoreSavedSession(settings: SettingsStore) {
    const canRestore = () =>
      settings.store.get('newapi-session-saved') === '1' &&
      !this.browserFlow &&
      this.view.status !== 'signed_in';
    if (!canRestore()) return;

    // Don't block a new login or logout while a Keychain prompt is open.
    const saved = this.credential ? null : await this.secrets.read('newapi-account');
    const migrate = await this.serial.run(async () => {
      if (!canRestore()) return;
      if (!this.credential) {
        if (!saved) return;
        this.credential = JSON.parse(saved);
      }
      const c = this.credential!;
      await this.refreshView(c);
      if (settings.store.get('newapi-managed-account') !== hash(`${c.base_url}\n${c.user_id}`))
        return;
      const ids: string[] = JSON.parse(settings.store.get('newapi-managed-providers') ?? '[]');
      const state = settings.get();
      const suppliers = state.modelProviders!.filter((p) => ids.includes(p.id) && p.hasApiKey);
      if (suppliers.length)
        this.view.agentConnection = {
          status: 'ready',
          suppliers: providerServices(suppliers).length,
          groups: suppliers.length,
          enabledGroups: suppliers.filter((group) => group.enabled).length,
          models: new Set(suppliers.flatMap((p) => p.models.map((m) => m.id))).size,
          model: state.provider.model,
          supplier: state.provider.serviceName ?? state.provider.providerName,
          groupName: state.provider.groupName,
        };
      return suppliers.some((p) => p.accountGroup !== '@universal') ? c : undefined;
    });
    // Queue provisioning after restoration, without waiting on our own serial task.
    if (migrate) await this.provisionAgent(settings, migrate);
  }
  private async platformCatalogue(): Promise<PlatformCatalog | null> {
    const c = this.credential;
    assert(c, 'Sign in to connect your models');
    const response = await fetch(c.base_url + '/api/user/self/platform', {
      headers: this.accountHeaders(),
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
    });
    if (response.status === 404 || response.status === 405) return null;
    assert(response.ok, 'Cannot load platform capabilities');
    const raw = await response.text();
    assert(raw.length <= 4 * 1024 * 1024, 'Platform response too large');
    return parsePlatformCatalog(data(JSON.parse(raw)));
  }
  private accountHeaders(): Record<string, string> {
    const c = this.credential!;
    return {
      'New-Api-User': String(c.user_id),
      ...(c.cookie ? { Cookie: c.cookie } : {}),
      ...(c.access_token ? { Authorization: `Bearer ${c.access_token}` } : {}),
    };
  }
  canvasLogin(options: { interactive?: boolean } = {}) {
    return this.serial.run(async () => {
      if (!this.credential) {
        const saved = await this.secrets.read('newapi-account');
        assert(saved, 'Sign in to connect Canvas');
        this.credential = JSON.parse(saved);
      }
      const c = this.credential!;
      const catalog = await this.platformCatalogue();
      // The original DLOWAPI gateway predates platform tickets. Only an explicit
      // workspace visit can use the standalone site, never a Pi tool request.
      if (
        options.interactive &&
        catalog === null &&
        ['https://www.dlowapi.me', 'https://dlowapi.me'].includes(c.base_url)
      ) {
        return { mode: 'web' as const, origin: 'https://canvas.dlowapi.me', userId: c.user_id };
      }
      assert(
        catalog?.canvas_url,
        'Canvas connection is not available. Update the platform service or sign in.',
      );
      const verifier = hash(uuid() + uuid());
      const issued = data(
        await fetchJson(c.base_url + '/api/user/self/platform/canvas-ticket', {
          method: 'POST',
          headers: { ...this.accountHeaders(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ challenge: hash(verifier) }),
        }),
      );
      assert(
        issued?.canvas_url === catalog.canvas_url &&
          typeof issued.ticket === 'string' &&
          /^[a-f0-9]{64}$/.test(issued.ticket),
        'Invalid Canvas connection ticket',
      );
      const response = await fetch(catalog.canvas_url + '/api/auth/platform', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticket: issued.ticket, verifier }),
        redirect: 'error',
        signal: AbortSignal.timeout(30000),
      });
      assert(response.ok, 'Could not connect Canvas. Retry the connection.');
      const raw = await response.text();
      assert(raw.length <= 1048576, 'Invalid Canvas response');
      const result = data(JSON.parse(raw));
      assert(
        result?.user?.newapi_user_id === c.user_id && result.configured === true,
        'Canvas account identity did not match',
      );
      const cookie = response.headers
        .getSetCookie()
        .map((value) => value.split(';')[0])
        .find((value) => value.startsWith('ai_canvas_session='));
      assert(cookie && cookie.length < 8192, 'Canvas did not establish a session');
      return {
        mode: 'platform' as const,
        origin: catalog.canvas_url,
        cookie: cookie.slice('ai_canvas_session='.length),
        userId: c.user_id,
      };
    });
  }
  private async disconnectModels(settings: SettingsStore) {
    const ids: string[] = JSON.parse(settings.store.get('newapi-managed-providers') ?? '[]');
    if (!ids.length) return;
    const state = settings.get();
    const managed = state.modelProviders!.filter((p) => ids.includes(p.id));
    const configured = managed.filter((p) => p.hasApiKey);
    for (const p of managed) {
      p.enabled = false;
      p.hasApiKey = false;
    }
    const chosen = state.modelProviders!.find(
      (p) => p.enabled && p.models.length && !ids.includes(p.id),
    );
    if (chosen) {
      const m = chosen.models[0];
      state.provider = {
        ...m,
        model: m.id,
        providerId: chosen.id,
        providerName: providerLabel(chosen),
        serviceId: providerService(chosen).id,
        serviceName: providerService(chosen).name,
        groupName: providerGroupName(chosen),
        baseUrl: chosen.baseUrl,
        api: chosen.api,
        keyStorage: chosen.keyStorage,
        enabled: true,
        hasApiKey: chosen.hasApiKey,
      };
    } else state.provider = { ...state.provider, enabled: false, hasApiKey: false };
    // Existing validated settings, with credential hints cleared after removal.
    // save() intentionally preserves hints during ordinary edits.
    settings.store.set('settings', JSON.stringify(state));
    for (const p of configured)
      await settings.credentials.removeProvider({
        baseUrl: p.baseUrl,
        keyStorage: p.keyStorage,
        providerId: p.id,
      });
  }
  setupAgent(settings: SettingsStore) {
    return this.provisionAgent(settings);
  }
  private provisionAgent(settings: SettingsStore, restored?: Credential) {
    return this.serial
      .run(async () => {
        if (
          restored &&
          (restored !== this.credential ||
            this.browserFlow ||
            settings.store.get('newapi-session-saved') !== '1')
        )
          return this.view;
        if (!this.credential) {
          const saved = await this.secrets.read('newapi-account');
          assert(saved, 'Sign in to connect your models');
          this.credential = JSON.parse(saved);
        }
        const c = this.credential!;
        if (this.view.status !== 'signed_in') this.view = await this.fetchView(c);
        const reconnecting = settings.store.get('newapi-session-saved') !== '1';
        settings.store.set('newapi-session-saved', '1');
        const identity = hash(`${c.base_url}\n${c.user_id}`);
        if (settings.store.get('newapi-managed-account') !== identity)
          await this.disconnectModels(settings);
        const headers: Record<string, string> = { 'New-Api-User': String(c.user_id) };
        if (c.cookie) headers.Cookie = c.cookie;
        if (c.access_token) headers.Authorization = `Bearer ${c.access_token}`;
        const request = async (path: string, body?: unknown) =>
          data(
            await fetchJson(c.base_url + path, {
              method: body === undefined ? 'GET' : 'POST',
              headers: { ...headers, 'Content-Type': 'application/json' },
              ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            }),
          );
        const platform = await this.platformCatalogue();
        // The routing catalogue is authoritative: the account directory may
        // include groups excluded from the site's universal-key routing queue.
        const routing = await request('/api/token/routing/preview', {
          routing_policy: 'economy',
          request_path: '/v1/chat/completions',
        });
        assert(
          routing?.routing_policy === 'economy' &&
            routing.routing_max_ratio == null &&
            Array.isArray(routing.models) &&
            routing.models.length <= 10000 &&
            routing.models.every(
              (id: unknown) => typeof id === 'string' && id.length > 0 && id.length <= 200,
            ),
          'Invalid universal model catalogue',
        );
        const legacyEndpoints = new Map<string, string[]>();
        if (!platform) {
          try {
            const pricing = await fetchJson(c.base_url + '/api/pricing', { headers });
            for (const m of pricing.data ?? [])
              if (typeof m.model_name === 'string' && Array.isArray(m.supported_endpoint_types))
                legacyEndpoints.set(m.model_name, m.supported_endpoint_types);
          } catch {
            /* Older gateways retain the narrow family compatibility filter. */
          }
        }

        const textModels =
          platform &&
          new Set(
            platform.groups.flatMap((g) =>
              g.models.filter((m) => m.capabilities.includes('text')).map((m) => m.id),
            ),
          );
        const ids = [...new Set<string>(routing.models)].filter((id) =>
          textModels ? textModels.has(id) : legacyChatModel(id, legacyEndpoints.get(id)),
        );
        assert(ids.length > 0 && ids.length <= 2000, 'No available models');
        const old = settings.get();
        const serviceId = `${identity.slice(0, 8)}-${identity.slice(8, 12)}-${identity.slice(12, 16)}-${identity.slice(16, 20)}-${identity.slice(20, 32)}`;
        const service = {
          id: serviceId,
          name:
            old.modelProviders?.find((p) => p.service?.id === serviceId)?.service?.name ??
            'DLOWAPI',
          source: 'account' as const,
        };
        const previousIds: string[] = JSON.parse(
          settings.store.get('newapi-managed-providers') ?? '[]',
        );
        const previous =
          settings.store.get('newapi-managed-account') === identity
            ? old.modelProviders!.filter((p) => previousIds.includes(p.id))
            : [];
        const digest = hash(`${c.base_url}\n${c.user_id}\n@universal`);
        const pid = `${digest.slice(0, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}-${digest.slice(16, 20)}-${digest.slice(20, 32)}`;
        const prior = previous.find((p) => p.id === pid);
        const selected = previous.find((p) => p.id === old.provider.providerId);
        const existingModels = new Map(previous.flatMap((p) => p.models).map((m) => [m.id, m]));
        for (const m of selected?.models ?? []) existingModels.set(m.id, m);
        const keys: Record<string, string> = {};
        const savedTokenIds: Record<string, number> = JSON.parse(
          settings.store.get('newapi-token-ids') ?? '{}',
        );
        const tokenName = 'DLOW Agent Universal ' + identity.slice(0, 24);
        const matches = (t: any) =>
          Number.isInteger(t?.id) &&
          t.id > 0 &&
          t.name === tokenName &&
          t.group === '' &&
          t.status === 1 &&
          t.expired_time === -1 &&
          t.unlimited_quota === true &&
          !t.model_limits_enabled &&
          t.routing_policy === 'economy' &&
          t.routing_max_ratio == null &&
          !t.routing_groups?.length &&
          t.fallback_enabled === false &&
          t.cross_group_retry !== true &&
          !t.fallback_groups &&
          !t.fallback_email_notify &&
          t.ip_whitelist_mode === 'inherit';
        const discover = async () => {
          for (let page = 1; page <= 100; page++) {
            const reply = await request('/api/token/?p=' + page + '&page_size=100');
            const items = Array.isArray(reply) ? reply : reply?.items;
            assert(
              Array.isArray(items) && items.length <= 100,
              'Cannot discover saved model credentials',
            );
            const token = items.find(matches);
            if (token) return token;
            if (items.length < 100 || page * 100 >= reply.total) return;
          }
          throw new Error('Too many account credentials to synchronize');
        };
        let token = await discover();
        if (!token) {
          const created = await request('/api/token/', {
            name: tokenName,
            group: '',
            routing_policy: 'economy',
            expired_time: -1,
            unlimited_quota: true,
            remain_quota: 0,
            model_limits_enabled: false,
            fallback_enabled: false,
            cross_group_retry: false,
            ip_whitelist_mode: 'inherit',
          });
          token = matches(created) ? created : await discover();
        }
        assert(matches(token), 'Cannot create universal model credentials');
        if (!(
          prior?.hasApiKey &&
          savedTokenIds[pid] === token.id &&
          prior.baseUrl === c.base_url + '/v1' &&
          prior.keyStorage === 'system'
        )) {
          const reply = await request('/api/token/batch/keys', { ids: [token.id] });
          const key = reply?.keys?.[String(token.id)];
          assert(
            typeof key === 'string' && key.length > 8 && key.length <= 8192,
            'Invalid model credential',
          );
          keys[pid] = key;
        }
        const connection: ModelProvider = {
          id: pid,
          name: 'Universal key',
          service,
          accountGroup: '@universal',
          enabled: reconnecting || !previous.length || previous.some((p) => p.enabled),
          baseUrl: c.base_url + '/v1',
          api: 'openai-completions',
          keyStorage: 'system',
          hasApiKey: true,
          models: ids.map(
            (id) =>
              existingModels.get(id) ?? {
                id,
                name: id,
                maxTokens: 8192,
                contextWindow: 131072,
                reasoning: 'high',
                // Account routes do not reliably advertise multimodal input.
                // Previously saved models keep their individual opt-outs above.
                vision: true,
                autoCompact: true,
                maxTokensField: 'max_tokens',
              },
          ),
        };
        const imported = [connection];
        const current =
          selected && old.provider.hasApiKey
            ? connection.models.find((m) => m.id === old.provider.model)
            : undefined;
        const recommendation = platform?.defaults.text;
        const recommended = recommendation
          ? connection.models.find((m) => m.id === recommendation.model)
          : undefined;
        const selectedModel =
          current ??
          recommended ??
          connection.models.find((m) => m.id === 'gpt-6.1-sol') ??
          connection.models[0];
        const manual = old.modelProviders!.filter(
          (p) =>
            !previousIds.includes(p.id) &&
            !imported.some((i) => i.id === p.id) &&
            !(p.id === 'legacy' && !p.hasApiKey),
        );
        assert(manual.length + imported.length <= 50, 'Too many configured suppliers');
        // Background migration must not take over an active manual supplier.
        const keepManual = restored && manual.some((p) => p.id === old.provider.providerId);
        await settings.save(
          {
            ...old,
            modelProviders: [...manual, ...imported],
            provider: keepManual
              ? old.provider
              : {
                  ...selectedModel,
                  model: selectedModel.id,
                  providerId: connection.id,
                  providerName: providerLabel(connection),
                  baseUrl: connection.baseUrl,
                  api: connection.api,
                  keyStorage: 'system',
                  enabled: connection.enabled,
                },
          },
          undefined,
          undefined,
          keys,
        );
        settings.store.set('newapi-managed-providers', JSON.stringify(imported.map((p) => p.id)));
        settings.store.set('newapi-managed-account', identity);
        settings.store.set('newapi-token-ids', JSON.stringify({ [pid]: token.id }));
        this.view.agentConnection = {
          status: 'ready',
          suppliers: providerServices(imported).length,
          groups: imported.length,
          enabledGroups: imported.filter((group) => group.enabled).length,
          models: new Set(imported.flatMap((p) => p.models.map((m) => m.id))).size,
          model: selectedModel.id,
          supplier: providerService(connection).name,
          groupName: providerGroupName(connection),
        };
        return this.view;
      })
      .catch((error: unknown) => {
        this.view.agentConnection = {
          status: 'error',
          error: 'Could not connect account models. Retry the connection.',
        };
        throw error;
      });
  }
  logout(settings?: SettingsStore) {
    this.cancelBrowserLogin();
    return this.serial.run(async () => {
      if (settings) await this.disconnectModels(settings);
      await this.secrets.remove('newapi-account');
      settings?.store.set('newapi-session-saved', '0');
      this.credential = undefined;
      this.pending = undefined;
      this.view = signedOut();
    });
  }
}
export async function providerUsage(p: ProviderSettings, credentials: Credentials) {
  const base = p.baseUrl.replace(/\/v1\/?$/, '');
  const key = await credentials.load(p);
  let d: any;
  try {
    d = data(
      await fetchJson(`${base}/api/usage/token/`, { headers: { Authorization: `Bearer ${key}` } }),
    );
  } catch {
    return { available: false, source: base };
  }
  if (
    ![d.total_available, d.total_used, d.total_granted].every(Number.isFinite) ||
    typeof d.unlimited_quota !== 'boolean'
  )
    return { available: false, source: base };
  let status;
  try {
    status = data(await fetchJson(`${base}/api/status`));
  } catch {}
  return {
    available: true,
    source: base,
    remainingQuota: d.total_available,
    usedQuota: d.total_used,
    grantedQuota: d.total_granted,
    unlimited: d.unlimited_quota,
    remainingPercent:
      !d.unlimited_quota && d.total_granted > 0
        ? Math.max(0, Math.min(100, (d.total_available / d.total_granted) * 100))
        : null,
    display: quotaDisplay(status),
    fetchedAt: Date.now(),
  };
}
