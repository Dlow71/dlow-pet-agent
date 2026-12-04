import { Moon, Sun } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useTheme } from 'pi-web/components';

/** Uses the shared resolved theme so system changes and appearance settings stay in sync. */
export function ThemeToggle() {
  const { t } = useTranslation();
  const { isDark, setThemePreference } = useTheme();
  const label = t(isDark ? 'Switch to light theme' : 'Switch to dark theme');
  return (
    <button
      type="button"
      className="icon-button theme-toggle"
      aria-label={label}
      title={label}
      onClick={(event) => {
        const bounds = event.currentTarget.getBoundingClientRect();
        setThemePreference(isDark ? 'light' : 'dark', {
          x: bounds.x + bounds.width / 2,
          y: bounds.y + bounds.height / 2,
        });
      }}
    >
      {isDark ? <Sun size={18} aria-hidden="true" /> : <Moon size={18} aria-hidden="true" />}
    </button>
  );
}
