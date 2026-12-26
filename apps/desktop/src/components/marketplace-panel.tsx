import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BookOpen, ClipboardList, GitBranch, Layers, Moon, Package as PackageIcon, Plus, Sparkles, Users } from 'lucide-react';
import type { RuntimeCommandView } from '@dlow-pet/contracts';
import type { Host } from '../use-host';
import { McpPanel } from './mcp-panel';
import { SkillsPanel } from './skills-panel';
import './marketplace.css';
type Package = { id: string; name: string; version: string; description: string; source: string; category?: string; downloads?: number; enabled: boolean; compatibility: string; permissions: string[]; diagnostics: string[]; changelog: string; resources: Record<string, string[]>; disabled: string[] };
const sections = ['Discover plugins', 'Installed plugins', 'MCP services', 'Skills and prompts'] as const;
const pluginPresentation: Record<string, { title: string; icon: typeof PackageIcon; tone: string }> = {
  'dlow-plan-mode': { title: 'Plan mode', icon: ClipboardList, tone: 'sea' },
  'dlow-git-checkpoint': { title: 'Git checkpoint', icon: GitBranch, tone: 'mist' },
  'dlow-expert-panel': { title: 'Expert panel', icon: Users, tone: 'sun' },
  'dlow-skill-learner': { title: 'Skill learner', icon: BookOpen, tone: 'sage' },
  'dlow-plugin-forge': { title: 'Plugin forge', icon: Sparkles, tone: 'mist' },
  'pi-native-swarm': { title: 'Multi-agent swarm', icon: Users, tone: 'sea' },
  'pi-team-mode': { title: 'Team mode', icon: Layers, tone: 'sage' },
  'pi-sleep-agent': { title: 'Sleep agent', icon: Moon, tone: 'sun' },
};
export function MarketplacePanel({ host, onUseSkill }: { host: Host; onUseSkill: (name: string) => void }) {
  const { t } = useTranslation();
  const [section, setSection] = useState<(typeof sections)[number]>('Discover plugins');
  const [query, setQuery] = useState(''), [online, setOnline] = useState(false), [category, setCategory] = useState('All categories');
  const [packages, setPackages] = useState<Package[]>([]), [installed, setInstalled] = useState<Package[]>([]), [diagnostic, setDiagnostic] = useState('');
  const [pending, setPending] = useState(false), [source, setSource] = useState(''), [checksum, setChecksum] = useState(''), [curatedUrl, setCuratedUrl] = useState('');
  const [prompts, setPrompts] = useState<RuntimeCommandView[]>([]);
  const busy = pending || ['starting', 'running'].includes(host.state?.run?.status ?? '');
  const failure = (error: unknown) => host.setError(t((error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': /, '').replace(/^Error: /, '')));
  async function refresh() {
    const result = await host.act<{ packages: Package[]; installed: Package[]; diagnostic: string; curatedUrl: string }>('marketplace', { action: 'discover', query, online });
    if (result) { setPackages(result.packages); setInstalled(result.installed); setDiagnostic(result.diagnostic); setCuratedUrl(result.curatedUrl); }
  }
  async function action(args: Record<string, unknown>) {
    if (['install', 'update'].includes(String(args.action)) && !confirm(t('Plugins run JavaScript with your account permissions. Install only packages you trust. Continue?'))) return;
    setPending(true); try { await host.act('marketplace', { ...args, confirmed: true }); await refresh(); const result = await host.act<{ commands: typeof prompts }>('list_commands'); setPrompts(result?.commands ?? []); } catch (error) { failure(error); } finally { setPending(false); }
  }
  useEffect(() => { setPending(true); void refresh().catch(failure).finally(() => setPending(false)); }, []);
  useEffect(() => {
    if (section !== 'Skills and prompts' || busy) return;
    let active = true;
    void host.act<{ commands: RuntimeCommandView[] }>('list_commands').then(result => {
      if (active) setPrompts(result?.commands ?? []);
    }).catch(failure);
    return () => { active = false; };
  }, [section, busy]);
  const pluginEntries = prompts.filter(p => p.plugin && p.source !== 'prompt');
  const visiblePackages = packages.filter(p => category === 'All categories' || p.category === category);
  return <section className="marketplace-panel"><header className="page-heading"><div><div className="eyebrow">{t('Plugins')}</div><h1>{t('Give your ideas more possibilities.')}</h1><p>{t('Discover extensions, connect services and add reusable skills.')}</p></div><button className="button primary" disabled={busy} onClick={() => onUseSkill('/forge-plugin')}><Sparkles size={15} aria-hidden="true" />{t('Forge with AI')}</button></header>
    <nav className="marketplace-tabs" aria-label={t('Plugin sections')}>{sections.map(item => <button className="button" key={item} onClick={() => setSection(item)} aria-pressed={section === item}>{t(item)}</button>)}</nav>
    {pending && <p role="status">{t(host.state?.marketplaceProgress || 'Working…')}</p>}
    {section === 'Discover plugins' && <><form className="marketplace-search" onSubmit={e => { e.preventDefault(); setPending(true); void refresh().catch(failure).finally(() => setPending(false)); }}><input aria-label={t('Search plugins')} placeholder={t('Search plugins')} value={query} onChange={e => setQuery(e.target.value)} /><label><input type="checkbox" checked={online} onChange={e => setOnline(e.target.checked)} />{t('Search npm community')}</label><button className="button" disabled={busy}>{t('Search')}</button><select aria-label={t('Category')} value={category} onChange={e => setCategory(e.target.value)}>{['All categories', 'Planning', 'Development', 'Community'].map(c => <option key={c} value={c}>{t(c)}</option>)}</select></form>
      <div className="marketplace-grid">{visiblePackages.map((p, index) => {
        const presentation = pluginPresentation[p.name];
        const Icon = presentation?.icon ?? PackageIcon;
        const isInstalled = installed.some(i => i.name === p.name);
        return <article className="marketplace-card marketplace-discovery-card" key={`${p.name}-${index}`}>
          <div className="marketplace-card-top"><span className={`marketplace-plugin-icon tone-${presentation?.tone ?? 'sea'}`}><Icon size={19} aria-hidden="true" /></span><span className="marketplace-version">{p.version}</span></div>
          <div className="marketplace-card-title"><h2>{presentation ? t(presentation.title) : p.name}</h2>{presentation && <p className="marketplace-package-name">{p.name}</p>}</div>
          <p className="marketplace-description">{t(p.description)}</p>
          <footer className="marketplace-card-footer"><span>{t(p.category ?? 'Community')}{p.downloads != null && ` · ${t('Popularity')}: ${p.downloads}`}</span><button className="button small" disabled={busy || isInstalled} onClick={() => void action({ action: 'install', source: p.source })}>{!isInstalled && <Plus size={13} aria-hidden="true" />}{t(isInstalled ? 'Installed' : 'Install plugin')}</button></footer>
        </article>;
      })}</div>
      {!pending && !visiblePackages.length && <p className="marketplace-empty">{t('No matching plugins. Try another search or category.')}</p>}
      <details><summary>{t('Import a local package')}</summary><form className="mcp-edit" onSubmit={e => { e.preventDefault(); void action({ action: 'install', source, digest: checksum ? { sha256: checksum } : undefined }); }}><label>{t('Folder, .tgz path or npm:package')}<input required value={source} onChange={e => setSource(e.target.value)} /></label><label>{t('SHA-256 required for .tgz files')}<input value={checksum} onChange={e => setChecksum(e.target.value)} /></label><button className="button" disabled={busy}>{t('Import')}</button></form></details>
      <details><summary>{t('Curated index URL')}</summary><form className="marketplace-search" onSubmit={e => { e.preventDefault(); void action({ action: 'curated_url', url: curatedUrl }); }}><input type="url" value={curatedUrl} onChange={e => setCuratedUrl(e.target.value)} aria-label={t('Curated index URL')} /><button className="button" disabled={busy}>{t('Save')}</button></form></details>{diagnostic && <p role="alert">{diagnostic}</p>}</>}
    {section === 'Installed plugins' && <div className="marketplace-grid">{!installed.length && <p>{t('No plugins installed yet.')}</p>}{installed.map(p => <article className="marketplace-card" key={p.id}><header><strong>{p.name}</strong><span>{p.version}</span></header><p>{t(p.description)}</p><span className="marketplace-badge">{t(({ 'desktop-full': 'Desktop compatible', 'desktop-partial': 'Partial desktop support', 'tui-only': 'Terminal only' } as Record<string, string>)[p.compatibility] ?? p.compatibility)}</span><p>{p.permissions.map(permission => t(permission)).join(' · ')}</p><div className="mcp-row-actions"><button className="button" disabled={busy} onClick={() => void action({ action: 'toggle', id: p.id, value: !p.enabled })}>{t(p.enabled ? 'Disable' : 'Enable')}</button><button className="button" disabled={busy || !/^(curated:|npm:)/.test(p.source)} onClick={() => void action({ action: 'update', id: p.id })}>{t('Update')}</button><button className="button" disabled={busy} onClick={() => { if (confirm(t('Uninstall this plugin?'))) void action({ action: 'uninstall', id: p.id }); }}>{t('Uninstall')}</button></div><details><summary>{t('Package resources')}</summary>{Object.entries(p.resources).flatMap(([type, paths]) => paths.map(path => <label className="marketplace-resource" key={`${type}-${path}`}><input type="checkbox" disabled={busy || !p.enabled} checked={!p.disabled.includes(path)} onChange={e => void action({ action: 'resource', id: p.id, resource: path, value: e.target.checked })} />{t(type)} · {path}</label>))}</details><details><summary>{t('Changelog')}</summary><pre>{p.changelog || t('No changelog provided.')}</pre></details>{!!p.diagnostics.length && <details><summary>{t('Extension diagnostics')}</summary>{p.diagnostics.map(d => <p key={d}>{t(d)}</p>)}</details>}</article>)}</div>}
    {section === 'MCP services' && <McpPanel host={host} />}
    {section === 'Skills and prompts' && <>
      {pluginEntries.length > 0 && (
        <>
          <h2>{t('Plugin commands and skills')}</h2>
          <div className="marketplace-grid">
            {pluginEntries.map(entry => (
              <article className="marketplace-card" key={entry.name}>
                <strong>/{entry.name}</strong>
                <p>{t(entry.description)}</p>
                <button className="button" disabled={busy} onClick={() => onUseSkill('/' + entry.name)}>
                  {t(entry.source === 'skill' ? 'Use skill' : 'Use command')}
                </button>
              </article>
            ))}
          </div>
        </>
      )}
      <SkillsPanel host={host} onUse={onUseSkill} /><h2>{t('Prompt templates')}</h2>{!prompts.some(p => p.source === 'prompt') && <p>{t('No prompt templates loaded.')}</p>}{prompts.filter(p => p.source === 'prompt').map(p => <article className="marketplace-card" key={p.name}><strong>/{p.name}</strong><p>{t(p.description)}</p><button className="button" onClick={() => onUseSkill('/' + p.name)}>{t('Use prompt')}</button></article>)}</>}
  </section>;
}
