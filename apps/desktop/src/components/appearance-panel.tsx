import { useTranslation } from 'react-i18next';
import { Check, Monitor, RotateCcw, Type } from 'lucide-react';
import { useTheme } from 'pi-web/components';
import { DEFAULT_APPEARANCE, useAppearance, type AppearancePreferences } from '../appearance';
import type { Host } from '../use-host';

export function AppearancePanel({ host }: { host: Host }) {
  const { t } = useTranslation();
  const { preference, setThemePreference } = useTheme();
  const { preferences, updateAppearance, storageError } = useAppearance();
  return (
    <div className="preferences-content">
      <div className="page-heading">
        <div>
          <h1>{t('Appearance')}</h1>
          <p>{t('Adjust colors and typography to make this space yours.')}</p>
        </div>
      </div>

      <section className="preferences-section" aria-labelledby="appearance-colors">
        <h2 id="appearance-colors">
          <Monitor size={18} />
          {t('Colors')}
        </h2>
        <label className="preference-row">
          <span>
            {t('Color theme')}
            <small>{t('Use a light or dark interface, or follow your system.')}</small>
          </span>
          <select
            aria-label={t('Color theme')}
            value={preference}
            onChange={(event) =>
              setThemePreference(event.target.value as 'auto' | 'light' | 'dark')
            }
          >
            <option value="auto">{t('Follow system')}</option>
            <option value="light">{t('Light')}</option>
            <option value="dark">{t('Dark')}</option>
          </select>
        </label>
        <div className="palette-setting">
          <div className="preference-label">
            {t('Color palette')}
            <small>{t('Both palettes support light and dark themes.')}</small>
          </div>
          <div className="palette-options" role="radiogroup" aria-label={t('Color palette')}>
            {(['monochrome', 'blue'] as const).map((palette) => (
              <label className={`palette-option palette-${palette}`} key={palette}>
                <input
                  type="radio"
                  name="palette"
                  value={palette}
                  checked={preferences.palette === palette}
                  onChange={() => updateAppearance({ palette })}
                />
                <span className="palette-miniature" aria-hidden="true">
                  <span className="miniature-sidebar">
                    <i />
                    <i />
                    <i />
                  </span>
                  <span className="miniature-content">
                    <i />
                    <i />
                    <i />
                    <b />
                  </span>
                </span>
                <span className="palette-caption">
                  {t(palette === 'monochrome' ? 'Black & white' : 'Blue')}
                  {preferences.palette === palette && <Check size={16} aria-hidden="true" />}
                </span>
              </label>
            ))}
          </div>
        </div>
      </section>

      <section className="preferences-section" aria-labelledby="appearance-typography">
        <h2 id="appearance-typography">
          <Type size={18} />
          {t('Typography')}
        </h2>
        <label className="preference-row">
          <span>
            {t('Interface font')}
            <small>
              {t('Applies to the interface and conversations. Code keeps its monospace font.')}
            </small>
          </span>
          <select
            aria-label={t('Interface font')}
            value={preferences.font}
            onChange={(event) =>
              updateAppearance({ font: event.target.value as AppearancePreferences['font'] })
            }
          >
            <option value="system">{t('System default')}</option>
            <option value="serif">{t('Serif')}</option>
            <option value="mono">{t('Monospace')}</option>
          </select>
        </label>
        {(
          [
            {
              key: 'uiFontSize',
              label: 'Interface font size',
              detail: 'Scales navigation, settings and other interface text.',
              max: 18,
            },
            {
              key: 'chatFontSize',
              label: 'Conversation font size',
              detail: 'Adjusts messages and the message input independently.',
              max: 24,
            },
          ] as const
        ).map((item) => (
          <label className="preference-row" key={item.key}>
            <span>
              {t(item.label)}
              <small>{t(item.detail)}</small>
            </span>
            <span className="font-size-control">
              <span aria-hidden="true">A</span>
              <input
                type="range"
                aria-label={t(item.label)}
                min={13}
                max={item.max}
                step={1}
                value={preferences[item.key]}
                aria-valuetext={`${preferences[item.key]} px`}
                onChange={(event) => updateAppearance({ [item.key]: Number(event.target.value) })}
              />
              <span aria-hidden="true">A</span>
              <output>
                {preferences[item.key]}
                <small>px</small>
              </output>
            </span>
          </label>
        ))}
        <div className="typography-preview">
          <div className="preview-caption">{t('Live preview')}</div>
          <p>{t('A clearer space for your next idea.')}</p>
          <span>{t('Ask a question, explore a project, or write something new.')}</span>
          <code>const idea = 'Hello, DLOWAPI';</code>
        </div>
        <div className="appearance-footer">
          <p role="status">
            {t(
              storageError
                ? 'Applied for now, but could not save appearance preferences on this device.'
                : 'Changes apply immediately and are saved on this device.',
            )}
          </p>
          <button
            className="button small"
            onClick={() => {
              setThemePreference('auto');
              updateAppearance(DEFAULT_APPEARANCE);
            }}
          >
            <RotateCcw size={14} />
            {t('Reset colors and fonts')}
          </button>
        </div>
      </section>

      <section className="preferences-section" aria-labelledby="appearance-motion">
        <h2 id="appearance-motion">{t('Motion')}</h2>
        <label className="preference-row">
          <span>
            {t('Reduce motion')}
            <small>{t('Reduce interface animation. Reminders stay active.')}</small>
          </span>
          <input
            className="setting-switch"
            type="checkbox"
            checked={host.state!.settings.reducedMotion}
            onChange={(event) => {
              void host
                .act('save_settings', {
                  settings: { ...host.state!.settings, reducedMotion: event.target.checked },
                  apiKey: null,
                })
                .catch(() => {});
            }}
          />
        </label>
      </section>
    </div>
  );
}
