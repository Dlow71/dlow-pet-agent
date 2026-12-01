import type { AccountView, ProviderSettings } from '../../../packages/contracts/src/index';
import { Keychain, type SecretStore, Credentials } from './credentials';
import { accountBase, assert, Serial, text } from './util';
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
  private async finish(c: Credential) {
    const view = await this.fetchView(c);
    await this.secrets.save('newapi-account', JSON.stringify(c));
    this.credential = c;
    this.view = view;
    this.pending = undefined;
    return view;
  }
  private async loginRequest(base: string, path: string, payload: unknown, cookie = '') {
    let response: Response;
    try {
      response = await fetch(`${base}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
        body: JSON.stringify(payload),
        redirect: 'error',
        signal: AbortSignal.timeout(12000),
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
  login(baseUrl: string, username: string, password: string) {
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
  refresh() {
    return this.serial.run(async () => {
      if (!this.credential) {
        const saved = await this.secrets.read('newapi-account');
        assert(saved, 'No saved account session; sign in first');
        this.credential = JSON.parse(saved);
      }
      try {
        return (this.view = await this.fetchView(this.credential!));
      } catch (e) {
        this.view.error = 'Cannot refresh account usage; check your connection or sign in again';
        throw e;
      }
    });
  }
  logout() {
    return this.serial.run(async () => {
      await this.secrets.remove('newapi-account');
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
