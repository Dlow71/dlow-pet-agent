import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowLeft,
  Boxes,
  Cpu,
  BookOpen,
  Palette,
  PanelLeft,
  Search,
  Settings2,
  ShieldCheck,
  UserRound,
  X,
} from 'lucide-react';
import type { Host } from '../use-host';
import { AppearancePanel } from './appearance-panel';
import { AccountPanel } from './product-panels';
import { SettingsPage, type SettingsCategory } from './settings-page';
import './settings-workspace.css';
import { SkillsPanel } from './skills-panel';
import { ModelManagement } from './model-management';
import { McpPanel } from './mcp-panel';
import { ThemeToggle } from './theme-toggle';

const categories = [
  {
    id: 'mcp',
    label: 'MCP services',
    group: 'Services',
    icon: Boxes,
    keywords: ['MCP', 'Codemode', 'Tool Search', 'OAuth'],
  },
  {
    id: 'skills',
    label: 'Skills',
    group: 'Services',
    icon: BookOpen,
    keywords: ['Import folder', 'Import ZIP', 'Auto match', 'Manual only'],
  },
  {
    id: 'general',
    label: 'General',
    group: 'App',
    icon: Settings2,
    keywords: [
      'Language',
      'Desktop controls',
      'AI runtime',
      'Application updates',
      'Check for updates',
    ],
  },
  {
    id: 'appearance',
    label: 'Appearance',
    group: 'App',
    icon: Palette,
    keywords: [
      'Color theme',
      'Color palette',
      'Interface font',
      'Interface font size',
      'Conversation font size',
      'Reduce motion',
    ],
  },
  {
    id: 'model',
    label: 'Model service',
    group: 'Services',
    icon: Cpu,
    keywords: [
      'Base URL',
      'Model ID',
      'API key',
      'API protocol',
      'Reasoning effort',
      'Context window (tokens)',
      'Maximum output tokens',
      'Temperature (optional)',
      'Model accepts images',
      'Automatically compact long context',
    ],
  },
  {
    id: 'tools',
    label: 'Built-in tools',
    group: 'Services',
    icon: ShieldCheck,
    keywords: [
      'Office files',
      'Dedicated browser',
      'Codex Computer Use',
      'Computer Use installation',
    ],
  },
  {
    id: 'account',
    label: 'Account',
    group: 'Account',
    icon: UserRound,
    keywords: [
      'Browser login',
      'Password login',
      'Account access token',
      'Wallet',
      'Subscriptions',
    ],
  },
] as const;

export function SettingsWorkspace({
  host,
  category,
  onCategoryChange,
  onClose,
  onChat,
  onSaved,
  onUseSkill,
}: {
  host: Host;
  category: SettingsCategory;
  onCategoryChange: (category: SettingsCategory) => void;
  onClose: () => void;
  onChat: () => void;
  onSaved: () => void;
  onUseSkill: (name: string) => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  // Mount on first visit, then keep unsaved provider edits in memory across categories.
  const [visitedModel, setVisitedModel] = useState(category === 'model');
  const scroll = useRef<HTMLElement>(null);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const menuClose = useRef<HTMLButtonElement>(null);
  const navigation = useRef<HTMLElement>(null);
  const restoreMenuFocus = useRef(false);
  const closeMenu = () => {
    restoreMenuFocus.current = true;
    setMenuOpen(false);
  };
  useLayoutEffect(() => {
    // The toolbar becomes interactive in the closing commit. Return focus
    // before paint so a later frame cannot steal it from the next input.
    if (!menuOpen) {
      if (restoreMenuFocus.current) menuTrigger.current?.focus({ preventScroll: true });
      restoreMenuFocus.current = false;
      return;
    }
    const narrow = window.matchMedia('(max-width: 760px)');
    const onResize = () => {
      if (narrow.matches) return;
      // On expansion both mobile controls disappear. Keep an active search
      // in place, otherwise hand off the hidden close button to the category.
      if (document.activeElement === menuClose.current || document.activeElement === document.body) {
        const panel = navigation.current;
        const selected = panel?.querySelector<HTMLButtonElement>('button[aria-current="page"]');
        (selected ?? panel?.querySelector('input'))?.focus();
      }
      setMenuOpen(false);
    };
    if (narrow.matches) menuClose.current?.focus();
    else onResize();
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing) {
        event.preventDefault();
        closeMenu();
      }
    };
    narrow.addEventListener('change', onResize);
    window.addEventListener('keydown', keyboard);
    return () => {
      narrow.removeEventListener('change', onResize);
      window.removeEventListener('keydown', keyboard);
    };
  }, [menuOpen]);
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [category]);
  const normalized = query.trim().toLocaleLowerCase();
  const matches = normalized
    ? categories.filter((item) =>
        [item.label, ...item.keywords].some((label) =>
          `${label} ${t(label)}`.toLocaleLowerCase().includes(normalized),
        ),
      )
    : categories;
  const select = (next: SettingsCategory) => {
    if (next === 'model') setVisitedModel(true);
    onCategoryChange(next);
    if (menuOpen) closeMenu();
    setQuery('');
  };
  return (
    <div className={`settings-workspace ${menuOpen ? 'settings-menu-open' : ''}`}>
      {menuOpen && (
        <button
          className="settings-menu-backdrop"
          tabIndex={-1}
          aria-label={t('Close settings categories')}
          onClick={closeMenu}
        />
      )}
      <aside id="settings-navigation" className="settings-navigation" ref={navigation}>
        <div className="settings-navigation-heading">
          <button
            type="button"
            className="settings-return"
            aria-label={t('Back to workbench')}
            title={t('Back to workbench')}
            onClick={onClose}
          >
            <ArrowLeft size={16} />
          </button>
          <h1>{t('Settings')}</h1>
          <button
            ref={menuClose}
            className="icon-button settings-menu-close"
            aria-label={t('Close settings categories')}
            onClick={closeMenu}
          >
            <X size={18} />
          </button>
        </div>
        <label className="settings-search">
          <Search size={17} aria-hidden="true" />
          <input
            type="search"
            aria-label={t('Search settings')}
            placeholder={t('Search settings')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <nav aria-label={t('Settings categories')}>
          {(['App', 'Services', 'Account'] as const).map((group) => {
            const items = matches.filter((item) => item.group === group);
            if (!items.length) return null;
            return (
              <div className="settings-category-group" key={group}>
                <div className="settings-group-label">{t(group)}</div>
                {items.map((item) => (
                  <button
                    key={item.id}
                    className={`settings-category ${item.id === category ? 'selected' : ''}`}
                    aria-current={item.id === category ? 'page' : undefined}
                    onClick={() => select(item.id)}
                  >
                    <item.icon size={17} aria-hidden="true" />
                    <span>{t(item.label)}</span>
                  </button>
                ))}
              </div>
            );
          })}
          {!matches.length && <p className="settings-search-empty">{t('No matching settings')}</p>}
        </nav>
        <div className="settings-navigation-footer">
          <img src="/brand.png" alt="" />
          <span>Waven</span>
          <small>v{host.state?.appVersion ?? '0.3.0'}</small>
        </div>
      </aside>
      <div className="settings-main" inert={menuOpen}>
        <header className="settings-toolbar">
          <div className="settings-mobile-header">
            <button className="icon-button" aria-label={t('Back to workbench')} onClick={onClose}>
              <ArrowLeft size={19} />
            </button>
            <span>{t('Settings')}</span>
            <button
              className="icon-button"
              aria-label={t('Open settings categories')}
              aria-expanded={menuOpen}
              ref={menuTrigger}
              aria-controls="settings-navigation"
              onClick={() => setMenuOpen((open) => !open)}
            >
              <PanelLeft size={19} />
            </button>
          </div>
          <ThemeToggle />
        </header>
        <main
          ref={scroll}
          className={`settings-scroll page page-${category === 'appearance' ? 'appearance' : 'settings'}`}
          aria-label={t(categories.find((item) => item.id === category)!.label)}
        >
          <SettingsPage host={host} category={category} onSaved={onSaved} />
          {(visitedModel || category === 'model') && (
            <div hidden={category !== 'model'}>
              <ModelManagement host={host} onSaved={onSaved} />
            </div>
          )}
          {category === 'appearance' && <AppearancePanel host={host} />}
          {category === 'skills' && <SkillsPanel host={host} onUse={onUseSkill} />}
          {category === 'mcp' && <McpPanel host={host} />}
          {category === 'account' && (
            <div className="preferences-content settings-account">
              <AccountPanel host={host} onChat={onChat} />
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
