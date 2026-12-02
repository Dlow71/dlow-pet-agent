import { useState } from 'react';
import { CheckCircle2, ShieldCheck, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Host } from '../use-host';
import type { ChatMessage } from '@dlow-pet/contracts';
import './tool-progress.css';

const categories = { coding: 'Coding tools', office: 'Office', browser: 'Browser', canvas: 'Canvas', mcp: 'MCP tool', codemode: 'Codemode script', subagent: 'Collaborating agents', extension: 'Extension tool', builtin: 'Built-in tool' };
export function ToolBadge({ tool }: { tool: ChatMessage['tool'] }) {
  const { t } = useTranslation();
  const category = tool?.category ?? (tool?.name.startsWith('mcp__') ? 'mcp' : tool?.name === 'codemode' ? 'codemode' : 'extension');
  const source = tool?.source ?? (category === 'mcp' ? tool?.name.split('__')[1] : undefined);
  return <span className="tool-category" data-category={category}>{t(categories[category])}{source && <span title={source}>{source}</span>}</span>;
}

export function EngineStatus({ host }: { host: Host }) {
  const { t } = useTranslation();
  const [refreshing, setRefreshing] = useState(false);
  const state = host.state!, engine = state.engine;
  const busy = refreshing || ['starting', 'running'].includes(state.run?.status ?? '');
  const refresh = async () => { setRefreshing(true); try { await host.act('mcp_status'); } catch { /* Host displays the error. */ } finally { setRefreshing(false); } };
  return <details className="engine-status">
    <summary aria-label={t('Engine and security')} title={t('Engine and security')}><ShieldCheck size={14} /><span>{t('Engine and security')}</span></summary>
    <div className="engine-status-popover">
      <strong>{t('Engine and security')}</strong>
      <dl>
        <div><dt>Pi SDK</dt><dd>{engine?.sdkVersion ?? t('Not loaded')}</dd></div>
        <div><dt>Host Model Proxy</dt><dd>{t(state.modelProxyActive ? 'Key isolation active' : 'Waiting for a model request')}</dd></div>
        <div><dt>{t('Loaded extensions')}</dt><dd>{engine?.extensionCount ?? '—'}</dd></div>
        <div><dt>{t('Connected MCP servers')}</dt><dd>{engine?.mcpServerCount ?? '—'}</dd></div>
        <div><dt>{t('MCP tools')}</dt><dd>{engine?.mcpToolCount ?? '—'}</dd></div>
        <div><dt>{t('Registered tools')}</dt><dd>{engine?.toolCount ?? '—'}</dd></div>
      </dl>
      <button className="button subtle" disabled={busy} onClick={() => void refresh()}><RefreshCw size={13} className={refreshing ? 'spin' : ''} />{t('Refresh engine status')}</button>
    </div>
  </details>;
}

export function ToolProgress({ host }: { host: Host }) {
  const { t } = useTranslation();
  return host.contextNotice?.sessionId === host.state?.activeSessionId ? (
    <p className="context-notice">
      <CheckCircle2 size={13} />
      {t('Context compacted. Full conversation history is preserved.')}
    </p>
  ) : null;
}
