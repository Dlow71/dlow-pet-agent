import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  BookOpen,
  Check,
  FileArchive,
  FolderOpen,
  LoaderCircle,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { HostSnapshot, SkillEntry } from '@dlow-pet/contracts';
import { native, webWorkbench } from '../host';
import type { Host } from '../use-host';
import './skills-panel.css';
import './automations.css';

export function skillUnavailable(skill: SkillEntry, state: HostSnapshot): string | null {
  if (skill.issue)
    return skill.issue === 'skill_missing'
      ? 'Skill folder is missing or invalid. Reload skills after fixing it.'
      : skill.issue === 'skill_shadowed'
        ? 'Another skill with this name takes precedence.'
        : skill.issue === 'skill_not_available'
          ? 'This skill is outside the current search paths or failed validation.'
          : skill.issue === 'scripts_not_supported'
            ? 'Refresh this skill to check command support.'
            : 'This skill needs dependencies not supported by this app.';
  const workspace = state.sessions.find(
    (session) => session.id === state.activeSessionId,
  )?.workspace;
  for (const requirement of skill.requirements) {
    if (requirement === 'office' && !state.settings.capabilities.office)
      return 'Enable Office files in Built-in tools first.';
    if (requirement === 'browser' && !state.settings.capabilities.browser)
      return 'Enable the browser in Built-in tools first.';
    if (
      requirement === 'commands' &&
      state.settings.accessMode !== 'full' &&
      !(workspace ? workspace.commands : state.settings.capabilities.local !== false)
    )
      return workspace
        ? 'Enable local commands for this project first.'
        : 'Enable Local files and commands in Built-in tools first.';
    if (requirement === 'computer' && !state.settings.capabilities.computer)
      return 'Enable Computer Use in Built-in tools first.';
  }
  return null;
}

export function SkillsPanel({ host, onUse }: { host: Host; onUse: (name: string) => void }) {
  const { t } = useTranslation();
  const state = host.state!;
  const [removed, setRemoved] = useState(false);
  const [query, setQuery] = useState('');
  const [pending, setPending] = useState('');
  const [notice, setNotice] = useState('');
  const [preview, setPreview] = useState<{ skill: SkillEntry; text: string }>();
  const [viewed, setViewed] = useState<string[]>([]);
  const dialog = useRef<HTMLElement>(null);
  const connected = native || webWorkbench;
  const busy = state.run?.status === 'running' || state.run?.status === 'starting';
  useEffect(() => {
    if (connected && !busy) void host.act('refresh_skills').catch(() => {});
  }, [connected, busy, state.activeSessionId]);
  const term = query.trim().toLocaleLowerCase();
  const skills = (state.skills ?? []).filter(
    (skill) =>
      !!skill.archived === removed &&
      !skill.pendingReview &&
      (!term ||
        `${skill.name} ${skill.description} ${t(skill.name)} ${t(skill.description)}`
          .toLocaleLowerCase()
          .includes(term)),
  );
  useEffect(() => {
    if (!preview) return;
    const previous = document.activeElement as HTMLElement;
    dialog.current?.querySelector<HTMLButtonElement>('button')?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setPreview(undefined);
      }
      if (event.key === 'Tab') {
        event.preventDefault();
        dialog.current?.querySelector<HTMLButtonElement>('button')?.focus();
      }
    };
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('keydown', key);
      previous?.focus();
    };
  }, [preview]);
  const action = async (skill: SkillEntry, kind: string, mode?: string) => {
    setPending(skill.id);
    setNotice('');
    try {
      const result = await host.act<{ text?: string }>('skill_action', {
        id: skill.id,
        action: kind,
        mode: mode ?? null,
      });
      if (kind === 'content') { setPreview({ skill, text: result?.text ?? '' }); setViewed(v => [...v, skill.id]); }
      else if (kind !== 'open')
        setNotice(
          t(
            kind === 'refresh'
              ? 'Skill refreshed. Changes apply to the next task.'
              : 'Skill settings saved',
          ),
        );
    } catch {
    } finally {
      setPending('');
    }
  };
  const importSkill = async (kind: string) => {
    setPending('import');
    setNotice('');
    try {
      const result = await host.act<SkillEntry>('choose_skill', { kind });
      if (result) {
        setRemoved(false);
        setQuery('');
        setNotice(t('Skill imported. Review its requirements before using it.'));
      }
    } catch {
    } finally {
      setPending('');
    }
  };
  return (
    <div className="preferences-content skills-panel">
      <div className="page-heading">
        <div>
          <h1>{t('Skills')}</h1>
          <p>{t('Give the assistant reusable workflows, references and templates.')}</p>
        </div>
      </div>
      {!!state.skills?.some(s => s.pendingReview) && <section className="pending-learned"><h2>{t('Pending Learned Skills')}</h2><p>{t('Review the full text before enabling. Drafts are off and do not affect conversations.')}</p>{state.skills.filter(s => s.pendingReview).map(skill => <article key={skill.id}><strong>{skill.name}</strong><p>{skill.learnedSummary || skill.description}</p><div className="automation-actions"><button className="button" disabled={busy || !!pending} onClick={() => void action(skill, 'content')}>{t('Preview full text')}</button>{(['approve_auto', 'approve_manual', 'discard'] as const).map(decision => <button className="button" disabled={busy || !!pending || decision !== 'discard' && !viewed.includes(skill.id)} key={decision} onClick={async () => { setPending(skill.id); try { await host.act('review_learned_skill', { id: skill.id, decision }); } catch {} finally { setPending(''); } }}>{t(({ approve_auto: 'Approve automatic use', approve_manual: 'Manual use only', discard: 'Discard' })[decision])}</button>)}</div></article>)}</section>}
      <div className="skills-import-row">
        <button
          className="button small"
          disabled={!connected || !!pending || busy}
          onClick={async () => {
            setPending('reload');
            try {
              await host.act('refresh_skills');
              setNotice(t('Skills reloaded'));
            } catch {
            } finally {
              setPending('');
            }
          }}
        >
          <RefreshCw size={15} />
          {t('Reload skills')}
        </button>
        <button
          className="button small"
          disabled={!connected || busy || !!pending}
          onClick={() => void importSkill('folder')}
        >
          <Plus size={15} />
          {t('Import folder')}
        </button>
        <button
          className="button small"
          disabled={!connected || busy || !!pending}
          onClick={() => void importSkill('zip')}
        >
          <FileArchive size={15} />
          {t('Import ZIP')}
        </button>
        {pending === 'import' && <LoaderCircle size={16} className="spin" />}
      </div>
      <p className="skills-help">
        {t(
          'Ask the assistant to install a skill from a link or name. It can find, install and use skills in this conversation.',
        )}
      </p>
      <p className="skills-help">
        {t(
          'Imports are copied into this app. Edit the installed folder, then refresh to apply changes. Skills use existing tools and permissions.',
        )}
      </p>
      {!connected && <p className="skills-help">{t('Use the desktop app to manage skills.')}</p>}
      <div className="skills-library-tools">
        <div className="skills-tabs" aria-label={t('Skill library')}>
          <button aria-pressed={!removed} onClick={() => setRemoved(false)}>
            {t('Installed')}
          </button>
          <button aria-pressed={removed} onClick={() => setRemoved(true)}>
            {t('Removed')}
          </button>
        </div>
        <input
          type="search"
          aria-label={t('Search skills')}
          placeholder={t('Search skills')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      <div role="status" className="skills-notice">
        {notice && (
          <>
            <Check size={14} />
            {notice}
          </>
        )}
      </div>
      <div className="skills-list">
        {skills.map((skill) => {
          const unavailable = skillUnavailable(skill, state);
          const disabled = !connected || !!pending || busy;
          return (
            <article className="skill-card" key={skill.id}>
              <div className="skill-card-heading">
                <div className="skill-card-title">
                  <BookOpen size={18} />
                  <h2>{t(skill.name)}</h2>
                  <span className="skill-origin">
                    {t(skill.source === 'bundled' ? 'Built-in' : 'Local')}
                  </span>
                </div>
                {!removed && (
                  <select
                    aria-label={t('Usage mode for {{name}}', { name: skill.name })}
                    value={skill.mode}
                    disabled={disabled}
                    onChange={(event) => void action(skill, 'mode', event.target.value)}
                  >
                    <option value="auto" disabled={skill.manualOnly}>
                      {t('Auto match')}
                    </option>
                    <option value="manual">{t('Manual only')}</option>
                    <option value="off">{t('Disabled')}</option>
                  </select>
                )}
              </div>
              <p className="skill-description">{t(skill.description)}</p>
              <div className="skill-meta">
                <span title={skill.hash}>v{skill.version}</span>
                <code>/skill:{skill.name}</code>
                {skill.requirements.map((requirement) => (
                  <span key={requirement}>
                    {t(
                      requirement === 'office'
                        ? 'Office files'
                        : requirement === 'browser'
                          ? 'Dedicated browser'
                          : requirement === 'commands'
                            ? 'Local commands'
                            : requirement,
                    )}
                  </span>
                ))}
              </div>
              {skill.compatibility && <p className="skills-help">{skill.compatibility}</p>}
              {unavailable && <p className="skill-unavailable">{t(unavailable)}</p>}
              <div className="skill-actions">
                {!removed && (
                  <button
                    className="text-button"
                    disabled={disabled || !!unavailable || skill.mode === 'off'}
                    onClick={() => onUse(skill.name)}
                  >
                    {t('Use skill')}
                  </button>
                )}
                <button
                  className="text-button"
                  disabled={!connected || !!pending}
                  onClick={() => void action(skill, 'content')}
                >
                  {t('View instructions')}
                </button>
                {skill.source === 'local' && !removed && (
                  <>
                    <button
                      className="text-button"
                      disabled={!connected || !!pending}
                      onClick={() => void action(skill, 'open')}
                    >
                      <FolderOpen size={13} />
                      {t('Open folder')}
                    </button>
                    <button
                      className="text-button"
                      disabled={disabled}
                      onClick={() => void action(skill, 'refresh')}
                    >
                      <RefreshCw size={13} />
                      {t('Refresh skill')}
                    </button>
                  </>
                )}
                {skill.source === 'local' && (
                  <button
                    className="text-button skill-remove"
                    disabled={disabled}
                    onClick={() => void action(skill, removed ? 'restore' : 'remove')}
                  >
                    {removed ? <RotateCcw size={13} /> : <Trash2 size={13} />}
                    {t(removed ? 'Restore' : 'Remove')}
                  </button>
                )}
                {pending === skill.id && <LoaderCircle size={14} className="spin" />}
              </div>
            </article>
          );
        })}
        {!skills.length && (
          <div className="skills-empty">
            <BookOpen size={26} />
            <p>{t(removed ? 'No removed skills' : 'No matching skills')}</p>
          </div>
        )}
      </div>
      {preview &&
        createPortal(
          <div className="skill-preview-backdrop" onClick={() => setPreview(undefined)}>
            <section
              ref={dialog}
              className="skill-preview"
              role="dialog"
              aria-modal="true"
              aria-label={t('Skill instructions')}
              onClick={(event) => event.stopPropagation()}
            >
              <header>
                <div>
                  <h2>{t(preview.skill.name)}</h2>
                  <small>v{preview.skill.version}</small>
                </div>
                <button
                  className="icon-button"
                  aria-label={t('Close')}
                  onClick={() => setPreview(undefined)}
                >
                  <X size={19} />
                </button>
              </header>
              <pre>{preview.text}</pre>
            </section>
          </div>,
          document.body,
        )}
    </div>
  );
}
