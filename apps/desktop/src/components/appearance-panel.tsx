import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Image as ImageIcon, Monitor, Move, RotateCcw, Trash2, Type, Upload } from 'lucide-react';
import { useTheme } from 'pi-web/components';
import {
  DEFAULT_APPEARANCE,
  BUILTIN_BACKDROPS,
  useAppearance,
  type AppearancePreferences,
  type BackdropMode,
} from '../appearance';
import type { Host } from '../use-host';

export function AppearancePanel({ host }: { host: Host }) {
  const { t } = useTranslation();
  const { preference, setThemePreference } = useTheme();
  const {
    preferences,
    customBackdrop,
    updateAppearance,
    setCustomBackdropFile,
    clearCustomBackdrop,
    storageError,
  } = useAppearance();
  const backdropFileInput = useRef<HTMLInputElement>(null);
  const [backdropError, setBackdropError] = useState(false);

  const handleBackdropUpload = async (file: File | undefined) => {
    if (!file) return;
    setBackdropError(false);
    try {
      await setCustomBackdropFile(file);
    } catch {
      setBackdropError(true);
    }
  };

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

        <div className="backdrop-setting">
          <div className="preference-label">
            {t('Canvas backdrop')}
            <small>
              {t('Your backdrop stays visible on the welcome screen and throughout conversations.')}
            </small>
          </div>
          <div className="backdrop-options" role="radiogroup" aria-label={t('Canvas backdrop')}>
            {(
              [
                { id: 'ocean', label: 'Sunlit bay' },
                { id: 'swell', label: 'Sunlit waves' },
                { id: 'light', label: 'Shimmer' },
                { id: 'shallows', label: 'Azure shallows' },
                { id: 'ripples', label: 'Ocean sunlight' },
                { id: 'none', label: 'Clean porcelain' },
                { id: 'custom', label: 'Custom image' },
              ] as const
            ).map((option) => {
              const checked = preferences.backdrop === option.id;
              return (
                <label
                  className={`backdrop-option backdrop-${option.id} ${checked ? 'selected' : ''}`}
                  key={option.id}
                >
                  <input
                    type="radio"
                    name="backdrop"
                    value={option.id}
                    checked={checked}
                    onChange={() => {
                      if (option.id === 'custom' && !customBackdrop) {
                        backdropFileInput.current?.click();
                      } else {
                        updateAppearance({ backdrop: option.id as BackdropMode });
                      }
                    }}
                  />
                  <span
                    className="backdrop-preview"
                    aria-hidden="true"
                    style={
                      option.id !== 'custom' && option.id !== 'none'
                        ? { backgroundImage: `url("${BUILTIN_BACKDROPS[option.id]}")` }
                        : option.id === 'custom' && customBackdrop
                          ? { backgroundImage: `url("${customBackdrop}")` }
                          : undefined
                    }
                  >
                    {option.id === 'custom' && !customBackdrop && <ImageIcon size={18} strokeWidth={1.6} />}
                  </span>
                  <span className="backdrop-caption">
                    <span>{t(option.label)}</span>
                    {checked && <Check size={15} aria-hidden="true" />}
                  </span>
                </label>
              );
            })}
          </div>
          <div className="backdrop-actions">
            <input
              ref={backdropFileInput}
              type="file"
              accept="image/*"
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                void handleBackdropUpload(file);
              }}
            />
            <button
              type="button"
              className="button small"
              onClick={() => backdropFileInput.current?.click()}
            >
              <Upload size={14} />
              {t(customBackdrop ? 'Change custom image' : 'Upload custom image')}
            </button>
            {customBackdrop && (
              <button
                type="button"
                className="button small"
                onClick={() => {
                  setBackdropError(false);
                  clearCustomBackdrop();
                }}
              >
                <Trash2 size={14} />
                {t('Remove custom image')}
              </button>
            )}
          </div>
          {backdropError && (
            <p className="backdrop-error" role="alert">
              {t('Could not load that image. Please choose a JPG, PNG, or WebP file.')}
            </p>
          )}
          {preferences.backdrop !== 'none' && (
            <label className="preference-row backdrop-strength-row">
              <span>
                {t('Backdrop opacity')}
                <small>{t('0% hides the image. Increase it for a clearer backdrop; your choice also applies during conversations.')}</small>
              </span>
              <span className="font-size-control">
                <input type="range" min={0} max={100} step={1}
                  aria-label={t('Backdrop opacity')}
                  aria-valuetext={`${preferences.backdropOpacity}%`}
                  value={preferences.backdropOpacity}
                  onChange={(event) => updateAppearance({ backdropOpacity: Number(event.target.value) })} />
                <output>{preferences.backdropOpacity}<small>%</small></output>
              </span>
            </label>
          )}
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
          <code>const idea = 'Hello, Waven';</code>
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
              setBackdropError(false);
              setThemePreference('auto');
              clearCustomBackdrop();
              updateAppearance(DEFAULT_APPEARANCE);
            }}
          >
            <RotateCcw size={14} />
            {t('Reset colors and fonts')}
          </button>
        </div>
      </section>

      <section className="preferences-section" aria-labelledby="appearance-motion">
        <h2 id="appearance-motion"><Move size={17} aria-hidden="true" />{t('Motion')}</h2>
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
