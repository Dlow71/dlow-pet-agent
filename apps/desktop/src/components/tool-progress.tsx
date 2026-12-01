import { CheckCircle2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Host } from '../use-host';

export function ToolProgress({ host }: { host: Host }) {
  const { t } = useTranslation();
  return host.contextNotice?.sessionId === host.state?.activeSessionId ? (
    <p className="context-notice">
      <CheckCircle2 size={13} />
      {t('Context compacted. Full conversation history is preserved.')}
    </p>
  ) : null;
}
