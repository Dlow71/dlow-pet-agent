import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronRight,
  Circle,
  Copy,
  FilePenLine,
  FileSearch,
  GitFork,
  Globe,
  LoaderCircle,
  Pencil,
  Plus,
  Image,
  FileText,
  Search,
  Terminal,
  TriangleAlert,
  Wrench,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ChatMessage } from '@dlow-pet/contracts';
import { MarkdownBody } from 'pi-web/components';
import type { Host } from '../use-host';
import { ToolBadge } from './tool-progress';
import { ReviewShortcut, ToolDocument, toolDocument, type OpenDocument } from './tool-documents';

const toolLabels: Record<string, [string, typeof Wrench]> = {
  read: ['Read file', FileSearch],
  read_file: ['Read document', FileSearch],
  read_feedback: ['Read feedback', FileSearch],
  load_capability: ['Load tools', Wrench],
  create_office: ['Create document', FilePenLine],
  edit_office: ['Edit a copy', FilePenLine],
  write_text_file: ['Save text file', FilePenLine],
  codemode: ['Run local script', Terminal],
  read_workspace_file: ['Read file', FileSearch],
  write: ['Write file', FilePenLine],
  edit: ['Edit file', FilePenLine],
  bash: ['Run command', Terminal],
  powershell: ['Run command', Terminal],
  browser_open: ['Open page', Globe],
  browser_inspect: ['Read page', Globe],
  browser_wait: ['Wait for page text', Globe],
  browser_click: ['Click on page', Globe],
  browser_scroll: ['Scroll page', Globe],
  browser_fill: ['Fill or select', Globe],
  browser_tab: ['Select browser tab', Globe],
  browser_download: ['Save download', Globe],
  browser_close: ['Close assistant browser', Globe],
  browser_navigate: ['Open page', Globe],
  web_search: ['Search the web', Search],
  search: ['Search', Search],
  create_reminder: ['Save reminder', Wrench],
};

function durationOf(message: ChatMessage): number | undefined {
  const tool = message.tool;
  return (
    tool?.durationMs ??
    (tool?.startedAt != null && tool.completedAt != null
      ? Math.max(0, tool.completedAt - tool.startedAt)
      : undefined)
  );
}

function ToolGroup({
  onDocument,
  messages,
  live,
  run,
}: {
  onDocument?: OpenDocument;
  messages: ChatMessage[];
  live: Host['tool'];
  run: NonNullable<Host['state']>['run'];
}) {
  const { t } = useTranslation();
  const statusOf = (message: ChatMessage) => {
    const status = message.tool?.status ?? (message.status === 'failed' ? 'failed' : 'unknown');
    return status === 'running' &&
      (!run ||
        !['starting', 'running'].includes(run.status) ||
        (message.tool?.runId && message.tool.runId !== run.id))
      ? 'interrupted'
      : status;
  };
  const running = messages.filter((message) => statusOf(message) === 'running').length;
  const failed = messages.filter(
    (message) => message.tool?.status === 'failed' || message.status === 'failed',
  ).length;
  const done = messages.filter((message) => message.tool?.status === 'completed').length;
  const evidence = messages
    .map((m) => m.tool?.evidence)
    .filter(Boolean)
    .at(-1);
  const evidenceLabel = (value: typeof evidence) =>
    value === 'observed'
      ? t('Expected text appeared')
      : value === 'downloaded'
        ? t('File integrity verified')
        : t('Action sent, outcome unconfirmed');
  const timed = messages.every((message) => durationOf(message) != null);
  const duration = timed
    ? messages.reduce((sum, message) => sum + durationOf(message)!, 0)
    : undefined;
  const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} ${t('sec')}`;
  return (
    <div className="tool-bundle">
      <details className="tool-group" data-running={running > 0} data-failed={failed > 0}>
        <summary>
          {running ? (
            <LoaderCircle size={15} className="spin" />
          ) : failed ? (
            <TriangleAlert size={15} />
          ) : (
            <Wrench size={15} />
          )}
          <span className="tool-group-title">
            {t('{{count}} tool calls', { count: messages.length })}
          </span>
          {running > 0 && (
            <span className="tool-group-status">
              {t('{{running}} running · {{done}} completed', { running, done })}
            </span>
          )}
          {failed > 0 && (
            <span className="tool-group-failure">{t('{{count}} failed', { count: failed })}</span>
          )}
          {!running && evidence && (
            <span className="tool-group-status">{evidenceLabel(evidence)}</span>
          )}
          {duration != null && <time title={t('Total tool time')}>{seconds(duration)}</time>}
          <ChevronRight size={14} className="tool-group-chevron" />
        </summary>
        <div className="tool-steps">
          {messages.map((message) => {
            const tool = message.tool;
            const status = statusOf(message);
            const [label, Icon] = toolLabels[tool?.name ?? ''] ?? [
              tool?.name ?? 'Local tool',
              Wrench,
            ];
            const output =
              status === 'running' && live && live.callId === tool?.callId && live.output
                ? live.output
                : message.text;
            const record = onDocument && toolDocument(message, t);
            const snippet = record?.summary ?? output.trimStart().slice(0, 120).split('\n', 1)[0];
            const elapsed = durationOf(message);
            return (
              <details className="tool-step" data-status={status} key={message.id}>
                <summary>
                  <span className="tool-step-status">
                    {status === 'running' ? (
                      <LoaderCircle size={13} className="spin" />
                    ) : status === 'failed' ? (
                      <TriangleAlert size={13} />
                    ) : tool?.evidence === 'dispatched' ? (
                      <Circle size={11} />
                    ) : status === 'completed' ? (
                      <Check size={13} />
                    ) : (
                      <Circle size={11} />
                    )}
                  </span>
                  <Icon size={14} />
                  <strong title={tool?.name}>{t(label)}</strong>
                  <ToolBadge tool={tool} />
                  <span className="tool-step-snippet">
                    {(tool?.evidence && evidenceLabel(tool.evidence)) ||
                      snippet ||
                      t(
                        status === 'running'
                          ? 'Working…'
                          : status === 'interrupted'
                            ? 'Interrupted'
                            : 'Saved output',
                      )}
                  </span>
                  {elapsed != null && <time>{seconds(elapsed)}</time>}
                  <ChevronRight size={12} />
                </summary>
                {tool?.script && (
                  <details className="tool-script">
                    <summary>{t('Script')}</summary>
                    <pre>{tool.script}</pre>
                  </details>
                )}
                {tool?.category === 'codemode' && (
                  <span className="tool-category">{t('Output')}</span>
                )}
                {record && onDocument ? (
                  <ToolDocument record={record} output={output} open={onDocument} />
                ) : (
                  <pre>
                    {output || t(status === 'running' ? 'Waiting for output…' : 'No text output')}
                  </pre>
                )}
              </details>
            );
          })}
        </div>
      </details>
      {onDocument && <ReviewShortcut messages={messages} open={onDocument} />}
    </div>
  );
}

export const ConversationMessages = memo(function ConversationMessages({
  messages,
  sessionId,
  act,
  setError,
  live,
  run,
  cwd,
  onOpenLink,
  onDocument,
  onEdit,
}: {
  messages: ChatMessage[];
  sessionId: string;
  act: Host['act'];
  setError: Host['setError'];
  live: Host['tool'];
  run: NonNullable<Host['state']>['run'];
  cwd?: string;
  onOpenLink: (href: string, options?: { external: boolean }) => void;
  onDocument?: OpenDocument;
  onEdit?: (text: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const [copied, setCopied] = useState('');
  const [forking, setForking] = useState(false);
  const busy = forking || ['starting', 'running'].includes(run?.status ?? '');
  const clock = useMemo(
    () =>
      new Intl.DateTimeFormat(i18n.language === 'zh' ? 'zh-CN' : 'en-US', {
        hour: '2-digit',
        minute: '2-digit',
      }),
    [i18n.language],
  );
  const fork = useCallback(
    async (message: ChatMessage) => {
      if (!message.entryId || busy) return;
      setForking(true);
      try {
        await act('session_fork', { sessionId, entryId: message.entryId });
      } catch {
        /* Host displays the error and preserves the current conversation. */
      } finally {
        setForking(false);
      }
    },
    [busy, act, sessionId],
  );
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => setCopied(''), [sessionId]);
  const visible = messages.filter(
    (message) => message.text || message.role === 'tool' || message.status === 'streaming',
  );
  const groups: ChatMessage[][] = [];
  for (const message of visible) {
    const previous = groups.at(-1);
    if (message.role === 'tool' && previous?.[0].role === 'tool') previous.push(message);
    else groups.push([message]);
  }
  const copy = useCallback(
    async (message: ChatMessage) => {
      try {
        await navigator.clipboard.writeText(message.text);
        setCopied(message.id);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(''), 1800);
      } catch {
        setError(t('Could not copy the message.'));
      }
    },
    [setError, t],
  );
  return groups.map((group) => {
    const message = group[0];
    if (message.role === 'tool')
      return (
        <ToolGroup
          key={message.id}
          messages={group}
          live={live}
          run={run}
          onDocument={onDocument}
        />
      );
    return (
      <MessageRow
        key={message.id}
        message={message}
        cwd={cwd}
        copied={copied === message.id}
        clock={clock}
        busy={busy}
        fork={fork}
        copy={copy}
        onOpenLink={onOpenLink}
        onDocument={onDocument}
        onEdit={onEdit}
      />
    );
  });
});

const MessageRow = memo(function MessageRow({
  message,
  cwd,
  copied,
  clock,
  busy,
  fork,
  copy,
  onOpenLink,
  onDocument,
  onEdit,
}: {
  message: ChatMessage;
  cwd?: string;
  copied: boolean;
  clock: Intl.DateTimeFormat;
  busy: boolean;
  fork: (message: ChatMessage) => void;
  copy: (message: ChatMessage) => void;
  onOpenLink: (href: string, options?: { external: boolean }) => void;
  onDocument?: OpenDocument;
  onEdit?: (text: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <article
      className={`message message-${message.role} ${message.status === 'failed' ? 'message-error' : ''}`}
    >
      <div className="message-content">
        {message.role === 'user' && !!message.attachments?.length && (
          <div className="message-files">
            {message.attachments.map(({ id, name, extension,layoutOnly }, i) => {
              const Icon = /^(png|jpe?g|webp|gif)$/i.test(extension) ? Image : FileText;
              const link = { source: { assetId: id }, name };
              return (
                <div className="message-file" key={id + '-' + i}>
                  <button
                    type="button"
                    title={name}
                    disabled={!onDocument}
                    onClick={() => onDocument?.(link)}
                  >
                    <Icon size={15} />
                    <bdi>{name}</bdi>
                    {layoutOnly && <small>{t('Layout only')}</small>}
                  </button>
                  {onDocument && (
                    <button
                      type="button"
                      title={t('Attach again')}
                      aria-label={t('Attach {{name}} again', { name })}
                      onClick={() => onDocument(link, true,layoutOnly)}
                    >
                      <Plus size={14} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
        <div className="message-text">
          {message.role === 'assistant' && message.text ? (
            <MarkdownBody
              className="desktop-chat-markdown"
              isStreaming={message.status === 'streaming'}
              cwd={cwd}
              onOpenLink={onOpenLink}
            >
              {message.text}
            </MarkdownBody>
          ) : (
            message.text || (
              <span className="thinking-dots" aria-label={t('Thinking…')}>
                •••
              </span>
            )
          )}
        </div>
        {message.text && message.status !== 'streaming' && (
          <div className="message-actions">
            {message.entryId && (
              <button
                type="button"
                aria-label={t('Fork from here')}
                title={t('Fork from here')}
                disabled={busy}
                onClick={() => void fork(message)}
              >
                <GitFork size={14} />
              </button>
            )}
            <button
              type="button"
              aria-label={t(copied ? 'Copied' : 'Copy message')}
              title={t(copied ? 'Copied' : 'Copy message')}
              onClick={() => void copy(message)}
            >
              {copied ? <Check size={14} /> : <Copy size={14} />}
            </button>
            {message.role === 'user' && onEdit && (
              <button
                type="button"
                aria-label={t('Edit message')}
                title={t('Edit message')}
                onClick={() => onEdit(message.text)}
              >
                <Pencil size={14} />
              </button>
            )}
            <time dateTime={new Date(message.createdAt).toISOString()}>
              {clock.format(message.createdAt)}
            </time>
          </div>
        )}
      </div>
    </article>
  );
});
