import { CheckCircle2, Terminal, Wrench } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Host } from '../use-host';

export function ToolProgress({ host }: { host: Host }) {
  const { t } = useTranslation();
  const tool = host.tool;
  const notice =
    host.contextNotice?.sessionId === host.state?.activeSessionId ? (
      <p className="context-notice">
        <CheckCircle2 size={13} />
        {t('Context compacted. Full conversation history is preserved.')}
      </p>
    ) : null;
  if (
    !tool ||
    tool.sessionId !== host.state?.activeSessionId ||
    !['running', 'starting'].includes(host.state?.run?.status ?? '')
  )
    return notice;
  const shell = tool.name === 'bash' || tool.name === 'powershell';
  return (
    <>
      {notice}
      <details className="live-tool-progress" open={shell || undefined}>
        <summary>
          {shell ? <Terminal size={14} /> : <Wrench size={14} />}
          <strong>{tool.name}</strong>
          <code>{String(tool.input.command ?? tool.input.path ?? '')}</code>
          <span>{t(host.activity === 'working' ? 'Working' : 'Completed')}</span>
        </summary>
        {tool.output && <pre>{tool.output}</pre>}
      </details>
    </>
  );
}
