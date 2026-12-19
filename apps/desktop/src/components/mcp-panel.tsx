import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { McpServerStatusView } from '@dlow-pet/contracts';
import type { Host } from '../use-host';
import { Boxes, FileJson, Plus, RefreshCw } from 'lucide-react';
import { command } from '../host';
import './extension-ui.css';
type Config = {
  name: string;
  command?: string;
  args?: string[];
  url?: string;
  exposure: string;
  enabled: boolean;
};
export function McpPanel({ host }: { host: Host }) {
  const { t } = useTranslation();
  const [configs, setConfigs] = useState<Config[]>([]);
  const [servers, setServers] = useState<McpServerStatusView[]>([]);
  const [diagnostics, setDiagnostics] = useState('');
  const [working, setWorking] = useState(false);
  const [editing, setEditing] = useState<Config>();
  const [argsText, setArgsText] = useState('[]');
  const [importing, setImporting] = useState(false);
  const [json, setJson] = useState('');
  const running = ['starting', 'running'].includes(host.state?.run?.status ?? '');
  const busy = working || running;
  const [loaded, setLoaded] = useState(false);
  const refresh = async () => {
    // The read-only config lookup does not change the host snapshot.
    const config = await command<Config[]>('mcp_config');
    setConfigs(config ?? []);
    const status = await host.act<{ servers: McpServerStatusView[]; diagnostics: string }>(
      'mcp_status',
    );
    setServers(status?.servers ?? []);
    setDiagnostics(status?.diagnostics ?? '');
    setLoaded(true);
  };
  const action = async (name?: string, args?: Record<string, unknown>) => {
    if (busy) return false;
    setWorking(true);
    try {
      if (name) await host.act(name, args);
      await refresh();
      return true;
    } catch (error) {
      host.setError(String(error));
      return false;
    } finally {
      setWorking(false);
    }
  };
  useEffect(() => {
    if (!running && !loaded) void action();
  }, [running]);
  const statusByName = new Map(servers.map(server => [server.name, server]));
  const rows = new Map(configs.map(config => [config.name, config]));
  for (const { name, exposure, state } of servers) {
    if (!rows.has(name)) rows.set(name, { name, exposure, enabled: state !== 'disabled' });
  }
  return (
    <section
      className="preferences-content mcp-panel"
      aria-label={t('MCP services')}
      aria-busy={working}
    >
      <div className="page-heading">
        <div>
          <h1>{t('MCP services')}</h1>
          <p>{t('Connect tools and data from your local apps and services.')}</p>
        </div>
      </div>
      <div className="mcp-toolbar">
        <button
          className="button primary"
          disabled={busy || !!editing}
          onClick={() => {
            setImporting(false);
            setEditing({ name: '', command: '', exposure: 'codemode', enabled: true });
            setArgsText('[]');
          }}
        >
          <Plus size={16} />
          {t('Add MCP server')}
        </button>
        <button
          className="button"
          disabled={busy || !!editing}
          aria-expanded={importing}
          onClick={() => setImporting((v) => !v)}
        >
          <FileJson size={16} />
          {t('Import MCP JSON')}
        </button>
        <button className="button" disabled={busy} onClick={() => void action()}>
          <RefreshCw size={15} className={working ? 'spin' : ''} />
          {t('Refresh')}
        </button>
      </div>
      {importing && (
        <form
          className="mcp-edit"
          onSubmit={(e) => {
            e.preventDefault();
            void action('mcp_config', { action: 'import', json }).then((ok) => {
              if (ok) {
                setImporting(false);
                setJson('');
              }
            });
          }}
        >
          <label>
            {t('Paste Claude Desktop, Cursor or VS Code MCP configuration')}
            <textarea
              aria-label={t('MCP JSON')}
              value={json}
              onChange={(e) => setJson(e.target.value)}
              required
            />
          </label>
          <button className="button" disabled={busy}>
            {t('Import')}
          </button>
        </form>
      )}
      {editing && (
        <form
          className="mcp-edit"
          onSubmit={(e) => {
            e.preventDefault();
            let args: string[] | undefined;
            if (editing.url === undefined) {
              try {
                const parsed: unknown = JSON.parse(argsText);
                if (Array.isArray(parsed) && parsed.every(value => typeof value === 'string'))
                  args = parsed;
              } catch { /* Show the same validation error for invalid JSON and invalid types. */ }
              if (!args) {
                host.setError(t('Arguments must be a JSON array of strings.'));
                return;
              }
            }
            void action('mcp_config', {
              action: 'save',
              server: editing.name,
              config: {
                command: editing.url ? undefined : editing.command,
                args,
                url: editing.url || undefined,
                exposure: editing.exposure,
                enabled: editing.enabled,
              },
            }).then((ok) => {
              if (ok) setEditing(undefined);
            });
          }}
        >
          <label>
            {t('Server name')}
            <input
              value={editing.name}
              required
              pattern="[a-zA-Z0-9_.-]+"
              onChange={(e) => setEditing({ ...editing, name: e.target.value })}
            />
          </label>
          <label>
            {t('Transport')}
            <select
              value={editing.url !== undefined ? 'http' : 'stdio'}
              onChange={(e) =>
                setEditing({ ...editing, url: e.target.value === 'http' ? '' : undefined })
              }
            >
              <option value="stdio">stdio</option>
              <option value="http">Streamable HTTP</option>
            </select>
          </label>
          {editing.url !== undefined ? (
            <label>
              {t('Server URL')}
              <input
                type="url"
                required
                value={editing.url}
                onChange={(e) => setEditing({ ...editing, url: e.target.value })}
              />
            </label>
          ) : (
            <>
              <label>
                {t('Command')}
                <input
                  required
                  value={editing.command ?? ''}
                  onChange={(e) => setEditing({ ...editing, command: e.target.value })}
                />
              </label>
              <label>
                {t('Arguments (JSON array)')}
                <input value={argsText} onChange={(e) => setArgsText(e.target.value)} />
              </label>
            </>
          )}
          <div className="mcp-row-actions">
            <button className="button primary" disabled={busy}>
              {t('Save')}
            </button>
            <button type="button" className="button" onClick={() => setEditing(undefined)}>
              {t('Cancel')}
            </button>
          </div>
        </form>
      )}
      {!rows.size && !editing && !importing && (
        <div className="mcp-empty" role="status">
          <Boxes size={28} />
          {t(
            working
              ? 'Loading MCP services…'
              : running
                ? 'Wait for the current task before saving settings.'
                : loaded
                  ? 'No MCP servers configured.'
                  : 'Unable to load MCP services.',
          )}
        </div>
      )}
      {[...rows.values()].map((config) => {
        const status = statusByName.get(config.name);
        return (
          <article className="mcp-server" key={config.name}>
            <header>
              <strong>{config.name}</strong>
              <span>{status ? t(status.state) : t('Not connected')}</span>
            </header>
            <p>{t('{{count}} tools', { count: status?.toolCount ?? 0 })}</p>
            {status?.error && <p role="alert">{status.error}</p>}
            <div className="mcp-row-actions">
              <label>
                {t('Exposure')}{' '}
                <select
                  disabled={busy}
                  value={config.exposure}
                  onChange={(e) =>
                    void action('mcp_action', {
                      action: 'set_exposure',
                      server: config.name,
                      value: e.target.value,
                    })
                  }
                >
                  {['direct', 'deferred', 'codemode', 'hidden'].map((mode) => (
                    <option key={mode} value={mode}>
                      {t(mode)}
                    </option>
                  ))}
                </select>
              </label>
              <button
                className="button"
                disabled={busy}
                onClick={() =>
                  void action('mcp_action', {
                    action: 'toggle',
                    server: config.name,
                    value: !config.enabled,
                  })
                }
              >
                {t(config.enabled ? 'Disable' : 'Enable')}
              </button>
              {['reconnect', 'login', 'logout'].map((operation) => (
                <button
                  className="button"
                  key={operation}
                  disabled={busy}
                  onClick={() =>
                    void action('mcp_action', { action: operation, server: config.name })
                  }
                >
                  {t(operation)}
                </button>
              ))}
              <button
                className="button"
                disabled={busy || !!editing || importing}
                onClick={() => {
                  setEditing(config);
                  setArgsText(JSON.stringify(config.args ?? []));
                }}
              >
                {t('Edit')}
              </button>
              <button
                className="button"
                disabled={busy}
                onClick={() => {
                  if (confirm(t('Remove this MCP server?')))
                    void action('mcp_config', { action: 'delete', server: config.name });
                }}
              >
                {t('Remove')}
              </button>
            </div>
            {!!status?.tools.length && (
              <details>
                <summary>{t('Tools')}</summary>
                <pre>{status.tools.join('\n')}</pre>
              </details>
            )}
          </article>
        );
      })}
      {diagnostics && (
        <details>
          <summary>{t('Connection diagnostics')}</summary>
          <pre>{diagnostics}</pre>
        </details>
      )}
      {!!host.state?.extensionUi?.diagnostics.length && (
        <details>
          <summary>{t('Extension diagnostics')}</summary>
          {host.state.extensionUi.diagnostics.map((d, i) => (
            <p key={i}>
              {d.code === 'tui_only_feature'
                ? t('This extension feature requires a terminal UI.') + ' '
                : ''}
              {d.message}
            </p>
          ))}
        </details>
      )}
    </section>
  );
}
