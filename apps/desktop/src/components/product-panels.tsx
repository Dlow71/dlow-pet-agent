import { officeFormat } from '../../../../packages/contracts/src/office';
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowUpRight,
  Check,
  Download,
  Eye,
  FilePenLine,
  FileText,
  Globe,
  LoaderCircle,
  LockKeyhole,
  LogOut,
  RefreshCw,
  ShieldCheck,
  Wallet,
  X,
} from 'lucide-react';
import type { AccountView, Asset } from '@dlow-pet/contracts';
import { native, webWorkbench } from '../host';
import type { Host } from '../use-host';
import { ImagePreview, isImageAsset } from './image-preview';
import brand from '../assets/brand.png';
import './account-login.css';

export function quotaText(
  quota: number,
  display: AccountView['display'],
  language: string,
): string {
  if (
    display.quotaPerUnit &&
    display.quotaPerUnit > 0 &&
    Number.isFinite(display.rate) &&
    display.rate > 0
  ) {
    const value = (quota / display.quotaPerUnit) * display.rate;
    if (Number.isFinite(value))
      return `${display.symbol}${new Intl.NumberFormat(language, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value)}`;
  }
  return `${new Intl.NumberFormat(language, { maximumFractionDigits: 0 }).format(quota)} quota`;
}

export function FileCards({
  host,
  assets,
  onPreview,
}: {
  host: Host;
  assets: Asset[];
  onPreview: (asset: Asset) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="file-cards">
      {assets.map((asset) => {
        const editable =
          native && host.state?.settings.capabilities.office && officeFormat(asset.name);
        const label = t(editable ? 'Office editor' : asset.extension==='pdf' ? 'Review PDF' : 'Preview text');
        return (
          <article className="file-card" key={asset.id}>
            <span className={`file-format ${asset.extension}`}>
              <FileText size={21} />
              <small>{asset.extension.toUpperCase()}</small>
            </span>
            <div className="file-card-info">
              <strong title={asset.name}>{asset.name}</strong>
              <span>
                {t(asset.hasOriginal ? 'Revised copy' : asset.kind === 'artifact' ? 'Generated output' : 'Selected file')} ·{' '}
                {(asset.size / 1024).toFixed(1)} KB
              </span>
            </div>
            <div className="file-card-actions">
              <button aria-label={label} title={label} onClick={() => onPreview(asset)}>
                {editable ? <FilePenLine size={16} /> : <Eye size={16} />}
              </button>
              <button
                aria-label={t('Export file')}
                title={t('Export file')}
                onClick={() => {
                  void host.act('export_asset', { id: asset.id }).catch(() => {});
                }}
              >
                <Download size={16} />
              </button>
              <button
                aria-label={t('Open in default app')}
                title={t('Open in default app')}
                onClick={() => {
                  void host.act('open_asset', { id: asset.id }).catch(() => {});
                }}
              >
                <ArrowUpRight size={16} />
              </button>
            </div>
          </article>
        );
      })}
    </div>
  );
}

type FilePreviewProps = {
  host: Host;
  asset: Asset;
  onClose: () => void;
};

export function FilePreview(props: FilePreviewProps) {
  return isImageAsset(props.asset) ? (
    <ImagePreview key={props.asset.id} {...props} />
  ) : (
    <DocumentPreview {...props} />
  );
}

function DocumentPreview({ host, asset, onClose }: FilePreviewProps) {
  const { t } = useTranslation();
  const [data, setData] = useState<{
    type: string;
    src?: string;
    blocks: Record<string, unknown>[];
    nextCursor: number | null;
  }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const read = async (cursor = 0) => {
    setBusy(true);
    try {
      const result = await host.act<typeof data>('preview_asset', { id: asset.id, cursor });
      if (result)
        setData((previous) =>
          cursor && previous
            ? { ...result, blocks: [...previous.blocks, ...result.blocks] }
            : result,
        );
    } catch (error) {
      setError(String(error));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void read();
  }, [asset.id]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  return (
    <div className="modal-backdrop">
      <section
        className="modal file-preview"
        role="dialog"
        aria-modal="true"
        aria-labelledby="file-preview-title"
      >
        <div className="section-heading">
          <div>
            <span className="eyebrow">
              {t(
                ['png', 'jpg', 'jpeg', 'webp'].includes(asset.extension)
                  ? 'Image preview'
                  : 'Local text preview',
              )}
            </span>
            <h2 id="file-preview-title">{asset.name}</h2>
          </div>
          <button className="icon-button" aria-label={t('Close')} onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        {!['png', 'jpg', 'jpeg', 'webp'].includes(asset.extension) && (
          <p className="fine-print">
            {t('Preview and file processing work without installing Office.')}
          </p>
        )}
        <div className="file-preview-content">
          {error ? (
            <p role="alert">{error}</p>
          ) : data?.type === 'image' ? (
            <img className="image-file-preview" src={data.src} alt={asset.name} />
          ) : data?.type === 'xlsx' ? (
            <table>
              <thead>
                <tr>
                  <th>{t('Sheet')}</th>
                  <th>{t('Cell')}</th>
                  <th>{t('Value')}</th>
                </tr>
              </thead>
              <tbody>
                {data.blocks.map((block, index) => (
                  <tr key={index}>
                    <td>{String(block.sheet ?? '')}</td>
                    <td>{String(block.cell ?? '')}</td>
                    <td>{String(block.formula ? `=${block.formula}` : (block.value ?? ''))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            data?.blocks.map((block, index) => (
              <p className="document-paragraph" key={index}>
                {String(block.text ?? '')}
              </p>
            ))
          )}
          {busy && (
            <div className="preview-loading">
              <LoaderCircle className="spin" size={18} />
              {t('Reading file…')}
            </div>
          )}
        </div>
        <div className="modal-actions">
          {data?.nextCursor != null && (
            <button className="button" disabled={busy} onClick={() => void read(data.nextCursor!)}>
              {t('Read more')}
            </button>
          )}
          <button
            className="button primary"
            onClick={() => {
              void host.act('export_asset', { id: asset.id }).catch(() => {});
            }}
          >
            <Download size={15} />
            {t('Export file')}
          </button>
        </div>
      </section>
    </div>
  );
}

export function ApprovalCards({ host }: { host: Host }) {
  const { t } = useTranslation();
  return (
    <>
      {host.state!.approvals.map((approval) => (
        <section className="approval-card" key={approval.id} role="alert">
          <div className="approval-icon">
            <ShieldCheck size={21} />
          </div>
          <div className="approval-body">
            <h3>{t('This task needs your permission')}</h3>
            <p>{approval.summary}</p>
            {approval.plugin && (
              <details className="approval-package" open>
                <summary>{t('Review plugin files and code')}</summary>
                <p>
                  {approval.plugin.compatibility} ·{' '}
                  {approval.plugin.permissions.map((p) => t(p)).join(' · ')}
                </p>
                <ul>
                  {approval.plugin.files.map((file) => (
                    <li key={file}>{file}</li>
                  ))}
                </ul>
                <pre>{approval.plugin.preview}</pre>
              </details>
            )}
            <small>
              {t(
                approval.once
                  ? 'Permission applies to this action only.'
                  : 'Permission applies to this task and site only.',
              )}
            </small>
            <div>
              <button
                className="button"
                onClick={() => {
                  void host
                    .act('resolve_approval', { id: approval.id, allow: false })
                    .catch(() => {});
                }}
              >
                {t('Deny')}
              </button>
              <button
                className="button primary"
                onClick={() => {
                  void host
                    .act('resolve_approval', { id: approval.id, allow: true })
                    .catch(() => {});
                }}
              >
                <Check size={14} />
                {t(approval.once ? 'Allow this action' : 'Allow this task')}
              </button>
            </div>
          </div>
        </section>
      ))}
    </>
  );
}

export function AccountPanel({ host, onChat }: { host: Host; onChat: () => void }) {
  const { t, i18n } = useTranslation();
  const view = host.state!.account;
  const [method, setMethod] = useState<'browser' | 'password' | 'token'>('browser');
  const [base, setBase] = useState(view.baseUrl || 'https://www.dlowapi.me');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [userId, setUserId] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const available = native || webWorkbench;
  const browserLogin = view.browserLogin;
  const browserWaiting = browserLogin?.phase === 'waiting';
  useEffect(() => {
    if (browserLogin?.phase === 'error') setMethod('password');
  }, [browserLogin?.phase]);
  const cancelBrowser = async (next: 'browser' | 'password' | 'token') => {
    if (busy) return;
    setBusy(true);
    try {
      await host.act('account_browser_cancel');
      setMethod(next);
    } catch {
      // Keep the current attempt available for retry if cancellation failed.
    } finally {
      setBusy(false);
    }
  };
  const chooseMethod = (next: 'browser' | 'password' | 'token') => {
    if (browserWaiting && next !== 'browser') void cancelBrowser(next);
    else setMethod(next);
  };
  const refresh = async () => {
    setBusy(true);
    try {
      await host.act('account_refresh');
    } catch {
    } finally {
      setBusy(false);
    }
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !available || browserWaiting) return;
    setBusy(true);
    try {
      if (view.status === 'needs_2fa') await host.act('account_verify', { code });
      else if (method === 'browser') await host.act('account_browser_login', { baseUrl: base });
      else if (method === 'password')
        await host.act('account_login', { baseUrl: base, username, password });
      else
        await host.act('account_connect', {
          baseUrl: base,
          userId: Number(userId),
          accessToken: token,
        });
    } catch {
    } finally {
      setBusy(false);
      setPassword('');
      setToken('');
      setCode('');
    }
  };
  const date = (value: number) =>
    new Intl.DateTimeFormat(i18n.language === 'zh' ? 'zh-CN' : 'en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(value);
  const serverField = (
    <label className="field">
      {t('Account server')}
      <input
        type="url"
        value={base}
        required
        disabled={browserWaiting}
        onInvalid={(event) => {
          const details = event.currentTarget.closest('details');
          if (details) details.open = true;
        }}
        onChange={(event) => setBase(event.target.value)}
      />
    </label>
  );
  return (
    <div className="account-panel">
      <div className="page-heading">
        <div>
          <div className="eyebrow">DLOWAPI ACCOUNT</div>
          <h1>{t('Your account, at a glance.')}</h1>
          <p>
            {t(
              'Sign in to connect your available models automatically. Local features stay available without an account.',
            )}
          </p>
        </div>
        {view.status === 'signed_in' && (
          <button className="button" disabled={busy} onClick={() => void refresh()}>
            {busy ? <LoaderCircle size={15} className="spin" /> : <RefreshCw size={15} />}{' '}
            {t('Refresh')}
          </button>
        )}
      </div>
      {view.status === 'signed_in' ? (
        <>
          <section className="account-agent-connection" role="status">
            {view.agentConnection?.status === 'ready' ? (
              <>
                <strong>{t(view.agentConnection.enabledGroups === 0 ? 'Models connected' : 'Ready to chat')}</strong>
                <p>
                  {[
                    t(view.agentConnection.suppliers === 1 ? '1 provider' : '{{count}} providers', { count: view.agentConnection.suppliers }),
                    t((view.agentConnection.groups ?? view.agentConnection.suppliers) === 1 ? '1 group' : '{{count}} groups', { count: view.agentConnection.groups ?? view.agentConnection.suppliers }),
                    t(view.agentConnection.models === 1 ? '1 model' : '{{count}} models', { count: view.agentConnection.models }),
                  ].join(' · ')}
                </p>
                <p>
                  {[view.agentConnection.supplier, view.agentConnection.groupName && t(view.agentConnection.groupName), view.agentConnection.model].filter(Boolean).join(' · ')}
                </p>
                <p>{t('One universal key connects your available models. The service routes requests across eligible groups.')}</p>
                {view.agentConnection.enabledGroups === 0 && <p>{t('All groups are disabled. Enable a group in model settings to chat.')}</p>}
              </>
            ) : (
              <>
                <strong>{t('Connect account models')}</strong>
                <p>
                  {t(
                    'One universal key connects your available models. The service routes requests across eligible groups.',
                  )}
                </p>
              </>
            )}
            {view.agentConnection?.status === 'error' && (
              <p role="alert">{t(view.agentConnection.error!)}</p>
            )}
            <div className="account-connection-actions">
              {view.agentConnection?.status === 'ready' && (
                <button type="button" className="button primary" disabled={busy || view.agentConnection.enabledGroups === 0} onClick={onChat}>
                  {t('Start chatting')} <ArrowUpRight size={15} />
                </button>
              )}
              <button
                type="button"
                className={`button ${view.agentConnection?.status === 'ready' ? '' : 'primary'}`}
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await host.act('account_setup_agent');
                  } catch {
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {busy && <LoaderCircle size={14} className="spin" />}
                {t(view.agentConnection?.status === 'ready' ? 'Sync models' : 'Connect models')}
              </button>
            </div>
          </section>
          {view.error && (
            <div className="account-service-error" role="alert">
              <strong>{t('Refresh failed. Showing the last saved account data.')}</strong>
              <p>{view.error}</p>
            </div>
          )}
          <section className="account-wallet">
            <div>
              <span className="wallet-label">
                <Wallet size={18} />
                {t('Account wallet')}
              </span>
              <strong>
                {quotaText(view.wallet?.remainingQuota ?? 0, view.display, i18n.language)}
              </strong>
              <p>
                <Globe size={12} />
                {view.baseUrl}
              </p>
            </div>
            <div className="account-identity">
              <span className="account-avatar">
                {(
                  view.user?.displayName ||
                  view.user?.username ||
                  String(view.user?.id ?? 'A')
                ).slice(0, 1)}
              </span>
              <strong>{view.user?.displayName || view.user?.username}</strong>
              <small>ID {view.user?.id}</small>
              <button
                disabled={busy}
                onClick={() => {
                  void host.act('account_logout').catch(() => {});
                }}
              >
                <LogOut size={12} />
                {t('Sign out')}
              </button>
            </div>
          </section>
          <div className="account-refresh-time">
            <ShieldCheck size={13} />
            {t('Data from your account service')} · {view.fetchedAt ? date(view.fetchedAt) : '—'}
          </div>
          <section className="subscription-section">
            <div className="section-heading">
              <h2>{t('My subscriptions')}</h2>
              <span className="soft-label">{t('Each allowance is shown separately')}</span>
            </div>
            {view.subscriptionError ? (
              <div className="account-service-error" role="alert">
                <strong>{t('Subscription usage is unavailable')}</strong>
                <p>{view.subscriptionError}</p>
              </div>
            ) : view.subscriptions.length ? (
              <div className="subscription-grid">
                {view.subscriptions.map((subscription) => {
                  const active =
                    subscription.status === 'active' &&
                    (!subscription.endsAt || subscription.endsAt > Date.now());
                  return (
                    <article
                      className={`subscription-card ${active ? '' : 'expired'}`}
                      key={subscription.id}
                    >
                      <div className="section-heading">
                        <h3>{subscription.title}</h3>
                        <span className="soft-label">
                          {t(
                            active
                              ? 'Active'
                              : subscription.status === 'cancelled'
                                ? 'Cancelled'
                                : 'Expired',
                          )}
                        </span>
                      </div>
                      <div className="subscription-remaining">
                        <strong>
                          {subscription.unlimited
                            ? t('Unlimited')
                            : quotaText(
                                subscription.remainingQuota ?? 0,
                                view.display,
                                i18n.language,
                              )}
                        </strong>
                        <span>{t(active ? 'Remaining allowance' : 'Unused allowance')}</span>
                      </div>
                      {!subscription.unlimited && (
                        <>
                          <div className="allowance-progress">
                            <span style={{ width: `${subscription.remainingPercent ?? 0}%` }} />
                          </div>
                          <p className="allowance-ratio">
                            {t('Remaining')} {Number(subscription.remainingPercent ?? 0).toFixed(1)}
                            %{' '}
                            <span>
                              {t('Total')}{' '}
                              {quotaText(subscription.totalQuota, view.display, i18n.language)}
                            </span>
                          </p>
                        </>
                      )}
                      <footer>
                        <span>
                          {t('Expires')} {subscription.endsAt ? date(subscription.endsAt) : '—'}
                        </span>
                        {subscription.nextResetAt && (
                          <span>
                            {t('Next reset')} {date(subscription.nextResetAt)}
                          </span>
                        )}
                        {subscription.resetPeriod === 'never' && (
                          <span>{t('No allowance reset during this subscription')}</span>
                        )}
                      </footer>
                    </article>
                  );
                })}
              </div>
            ) : (
              <div className="card account-empty">
                {t('No subscriptions were returned by your account service.')}
              </div>
            )}
          </section>
        </>
      ) : (
        <section
          className={`card account-login${method === 'browser' && view.status !== 'needs_2fa' ? ' browser-preferred' : ''}`}
        >
          <form onSubmit={(event) => void submit(event)}>
            {browserLogin?.phase === 'error' && (
              <div className="account-service-error" role="alert">
                {t(
                  browserLogin.error ||
                    'Browser sign-in did not finish. Try again or use password login.',
                )}
              </div>
            )}
            {view.status === 'error' && view.error !== browserLogin?.error && (
              <div className="account-service-error" role="alert">
                {view.error}
              </div>
            )}
            {view.status === 'needs_2fa' ? (
              <>
                <h3>{t('Verify your account')}</h3>
                <label className="field">
                  {t('Verification or recovery code')}
                  <input
                    required
                    autoComplete="one-time-code"
                    value={code}
                    onChange={(event) => setCode(event.target.value)}
                  />
                </label>
              </>
            ) : (
              <>
                <div className="login-methods">
                  <button
                    type="button"
                    className={method === 'browser' ? 'selected' : ''}
                    aria-pressed={method === 'browser'}
                    disabled={busy}
                    onClick={() => chooseMethod('browser')}
                  >
                    {t('Browser login')}
                  </button>
                  <button
                    type="button"
                    className={method === 'password' ? 'selected' : ''}
                    aria-pressed={method === 'password'}
                    disabled={busy}
                    onClick={() => chooseMethod('password')}
                  >
                    {t('Password login')}
                  </button>
                  <button
                    type="button"
                    className={method === 'token' ? 'selected' : ''}
                    aria-pressed={method === 'token'}
                    disabled={busy}
                    onClick={() => chooseMethod('token')}
                  >
                    {t('Account access token')}
                  </button>
                </div>
                {method === 'browser' ? (
                  <>
                    <div
                      className={`account-browser-signin${browserWaiting ? ' waiting' : ''}`}
                      role="status"
                      aria-live="polite"
                    >
                      <div className="account-browser-emblem">
                        <img src={brand} alt="DLOWAPI" />
                        <span>
                          {browserWaiting ? (
                            <LoaderCircle size={18} className="spin" />
                          ) : (
                            <Globe size={18} />
                          )}
                        </span>
                      </div>
                      <h3>
                        {t(
                          browserWaiting
                            ? 'Complete sign-in in your browser'
                            : 'Your DLOWAPI, ready here.',
                        )}
                      </h3>
                      <p>
                        {t(
                          browserWaiting
                            ? 'Confirm your account in the browser. We will bring you back when you are connected.'
                            : 'Continue in your browser and bring your account and models into your desktop workspace.',
                        )}
                      </p>
                      <span className="account-browser-security">
                        <ShieldCheck size={14} />
                        {t('Your password stays in your browser.')}
                      </span>
                    </div>
                  </>
                ) : (
                  serverField
                )}
                {method === 'password' ? (
                  <>
                    <label className="field">
                      {t('Username')}
                      <input
                        autoComplete="username"
                        value={username}
                        required
                        onChange={(event) => setUsername(event.target.value)}
                      />
                    </label>
                    <label className="field">
                      {t('Password')}
                      <input
                        type="password"
                        autoComplete="current-password"
                        value={password}
                        required
                        onChange={(event) => setPassword(event.target.value)}
                      />
                    </label>
                  </>
                ) : method === 'token' ? (
                  <>
                    <label className="field">
                      {t('User ID')}
                      <input
                        inputMode="numeric"
                        type="number"
                        min="1"
                        value={userId}
                        required
                        onChange={(event) => setUserId(event.target.value)}
                      />
                    </label>
                    <label className="field">
                      {t('Account access token')}
                      <input
                        type="password"
                        autoComplete="off"
                        value={token}
                        required
                        onChange={(event) => setToken(event.target.value)}
                      />
                      <small>{t('Use an account access token, not a model API key.')}</small>
                    </label>
                  </>
                ) : null}
              </>
            )}
            <button
              className="button primary account-signin-primary"
              type="submit"
              disabled={busy || !available || browserWaiting}
            >
              {busy || browserWaiting ? (
                <LoaderCircle size={15} className="spin" />
              ) : method === 'browser' ? (
                <Globe size={15} />
              ) : (
                <LockKeyhole size={15} />
              )}{' '}
              {t(
                view.status === 'needs_2fa'
                  ? 'Verify'
                  : browserWaiting
                    ? 'Waiting for your browser…'
                    : method === 'browser'
                      ? 'Continue with DLOWAPI'
                      : 'Sign in',
              )}
            </button>
            {browserWaiting && (
              <button
                className="text-button"
                type="button"
                disabled={busy}
                onClick={() => void cancelBrowser('browser')}
              >
                {t('Cancel browser sign-in')}
              </button>
            )}
            {method === 'browser' && view.status !== 'needs_2fa' && (
              <details className="account-browser-server">
                <summary>{t('Account server')}</summary>
                {serverField}
              </details>
            )}
            {view.status !== 'needs_2fa' && (
              <button
                className="text-button"
                type="button"
                disabled={!available || busy}
                onClick={() => void refresh()}
              >
                {t('Restore saved account session')}
              </button>
            )}
            <small className="account-login-note">
              {t('Choose browser sign-in, or use your account password or access token.')}
            </small>
          </form>
          <div className="account-login-intro">
            <span className="setting-icon">
              <LockKeyhole size={23} />
            </span>
            <h2>{t('Connect when you want to.')}</h2>
            <p>
              {t(
                'Your model API key and account login are kept separate. Account login is not required to use the app.',
              )}
            </p>
            <div>
              <ShieldCheck size={15} />
              {t('Credentials stay in your system credential store.')}
            </div>
          </div>
        </section>
      )}
      <KeyUsage host={host} />
    </div>
  );
}

function KeyUsage({ host }: { host: Host }) {
  const { t, i18n } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [value, setValue] = useState<{
    available: boolean;
    source: string;
    remainingQuota: number;
    usedQuota: number;
    grantedQuota: number;
    unlimited: boolean;
    remainingPercent: number | null;
    display: AccountView['display'];
    fetchedAt: number;
  }>();
  return (
    <section className="card key-usage">
      <div className="section-heading">
        <h2>
          <ShieldCheck size={17} />
          {t('Model Key limit')}
        </h2>
        <button
          className="button small"
          disabled={busy || !host.state?.settings.provider.hasApiKey || (!native && !webWorkbench)}
          onClick={() => {
            setBusy(true);
            void host
              .act<typeof value>('provider_usage')
              .then((result) => setValue(result))
              .catch(() => {})
              .finally(() => setBusy(false));
          }}
        >
          {busy ? <LoaderCircle size={13} className="spin" /> : <RefreshCw size={13} />}{' '}
          {t('Check Key limit')}
        </button>
      </div>
      <p>{t('Key limits are separate from your account wallet and subscriptions.')}</p>
      {value &&
        (value.available ? (
          <div className="key-limit-result">
            <strong>
              {value.unlimited
                ? t('This Key has no configured limit')
                : quotaText(value.remainingQuota, value.display, i18n.language)}
            </strong>
            {!value.unlimited && value.remainingPercent != null && (
              <span>
                {t('Remaining')} {value.remainingPercent.toFixed(1)}%
              </span>
            )}
            <small>{value.source}</small>
          </div>
        ) : (
          <p>{t('This model service does not expose a readable Key limit.')}</p>
        ))}
    </section>
  );
}
