import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bell,
  Ellipsis,
  Files,
  FolderCode,
  Home,
  Moon,
  Sun,
  Palette,
  Puzzle,
  Settings2,
  UserRound,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Host } from '../use-host';
import { EngineStatus } from './tool-progress';
import { FloatingPanel } from './floating-panel';

const destinations = [
  { id: 'overview', label: 'Overview', icon: Home },
  { id: 'marketplace', label: 'Plugins', icon: Puzzle },
  { id: 'appearance', label: 'Appearance', icon: Palette },
  { id: 'settings', label: 'Settings', icon: Settings2 },
] as const;

export function SidebarTools(props: {
  active: string;
  pending: number;
  host: Host;
  dark: boolean;
  onThemeChange: () => void;
  onNavigate: (
    tab: 'overview' | 'marketplace' | 'appearance' | 'settings' | 'account' | 'reminders',
  ) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => content.current?.querySelector('button')?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);
  return (
    <nav className="rail-utilities sidebar-tools" aria-label={t('Tools and settings')}>
      <button
        className={`rail-button ${props.active === 'reminders' ? 'active' : ''}`}
        aria-label={t('Reminders')}
        title={t('Tasks and reminders')}
        onClick={() => props.onNavigate('reminders')}
      >
        <Bell size={18} />
        <span>{t('Tasks')}</span>
        {props.pending > 0 && <span className="sidebar-task-count">{props.pending}</span>}
      </button>
      <button
        className={`rail-button ${props.active === 'account' ? 'active' : ''}`}
        aria-label={t('Account')}
        onClick={() => props.onNavigate('account')}
      >
        <UserRound size={18} />
        <span>{t('Account')}</span>
      </button>
      <button
        ref={anchor}
        className={`rail-button ${open ? 'active' : ''}`}
        aria-label={t('More tools')}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Ellipsis size={19} />
        <span>{t('More')}</span>
      </button>
      <FloatingPanel
        open={open}
        anchor={anchor}
        above
        onClose={() => setOpen(false)}
        label={t('More tools')}
        width={280}
        className="sidebar-tools-popover"
      >
        <div ref={content} className="sidebar-tools-list">
          {destinations.map((item) => (
            <button
              key={item.id}
              onClick={() => {
                setOpen(false);
                props.onNavigate(item.id);
              }}
            >
              <item.icon size={17} />
              <span>{t(item.label)}</span>
            </button>
          ))}
          <button
            onClick={() => {
              setOpen(false);
              props.onThemeChange();
            }}
          >
            {props.dark ? <Sun size={17} /> : <Moon size={17} />}
            <span>{t(props.dark ? 'Switch to light theme' : 'Switch to dark theme')}</span>
          </button>
          <EngineStatus host={props.host} />
        </div>
      </FloatingPanel>
    </nav>
  );
}

export function ConversationResources(props: {
  active: string;
  hasWorkspace: boolean;
  assetCount: number;
  onNavigate: (tab: 'chat' | 'workspace' | 'files') => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => content.current?.querySelector('button')?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);
  if (!['chat', 'workspace', 'files'].includes(props.active)) return null;
  const available = props.hasWorkspace || props.assetCount > 0 || props.active !== 'chat';
  if (!available) return null;
  return (
    <div className="conversation-resources" role="group" aria-label={t('Conversation resources')}>
      {props.active !== 'chat' && (
        <button
          type="button"
          className="icon-button"
          aria-label={t('Back to conversation')}
          title={t('Back to conversation')}
          onClick={() => props.onNavigate('chat')}
        >
          <ArrowLeft size={18} />
        </button>
      )}
      {available && (
        <button
          ref={anchor}
          type="button"
          className={`icon-button conversation-resources-trigger ${open ? 'active' : ''}`}
          aria-label={t('Conversation resources')}
          title={t('Conversation resources')}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <Files size={18} strokeWidth={1.65} />
          {props.assetCount > 0 && <span className="resource-count">{props.assetCount}</span>}
        </button>
      )}
      <FloatingPanel
        open={open && available}
        anchor={anchor}
        above={false}
        onClose={() => setOpen(false)}
        label={t('Conversation resources')}
        width={220}
      >
        <div ref={content} className="sidebar-tools-list">
          <button
            onClick={() => {
              setOpen(false);
              props.onNavigate('workspace');
            }}
          >
            <FolderCode size={17} />
            <span>{t('Project files')}</span>
          </button>
          <button
            onClick={() => {
              setOpen(false);
              props.onNavigate('files');
            }}
          >
            <Files size={17} />
            <span>{t('Attachments and outputs')}</span>
            {props.assetCount > 0 && <small>{props.assetCount}</small>}
          </button>
        </div>
      </FloatingPanel>
    </div>
  );
}
