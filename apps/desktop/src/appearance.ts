import { useSyncExternalStore } from 'react';
import { syncChatFontSize } from 'pi-web/components';

// Display preferences only. Model settings and credentials remain behind the host API.
const STORAGE_KEY = 'dlow-appearance-v1';
export const FONT_FAMILIES = {
  system:
    '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif',
  serif: '"Iowan Old Style", "Palatino Linotype", "Songti SC", "SimSun", Georgia, serif',
  mono: '"SFMono-Regular", Consolas, "PingFang SC", "Microsoft YaHei", ui-monospace, monospace',
} as const;

export interface AppearancePreferences {
  palette: 'monochrome' | 'blue';
  font: keyof typeof FONT_FAMILIES;
  uiFontSize: number;
  chatFontSize: number;
}

export const DEFAULT_APPEARANCE: AppearancePreferences = {
  palette: 'monochrome',
  font: 'system',
  uiFontSize: 15,
  chatFontSize: 15,
};

function validSize(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
    ? value
    : fallback;
}

function normalize(value: unknown): AppearancePreferences {
  const source =
    value && typeof value === 'object' ? (value as Partial<AppearancePreferences>) : {};
  return {
    palette: source.palette === 'blue' ? 'blue' : 'monochrome',
    font: source.font && Object.hasOwn(FONT_FAMILIES, source.font) ? source.font : 'system',
    uiFontSize: validSize(source.uiFontSize, 13, 18, DEFAULT_APPEARANCE.uiFontSize),
    chatFontSize: validSize(source.chatFontSize, 13, 24, DEFAULT_APPEARANCE.chatFontSize),
  };
}

function readPreferences(): AppearancePreferences {
  try {
    return normalize(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null'));
  } catch {
    return { ...DEFAULT_APPEARANCE };
  }
}

function apply(preferences: AppearancePreferences): void {
  const root = document.documentElement;
  root.dataset.palette = preferences.palette;
  root.style.setProperty('--font-sans', FONT_FAMILIES[preferences.font]);
  root.style.setProperty('--ui-font-size', `${preferences.uiFontSize}px`);
  syncChatFontSize(preferences.chatFontSize);
  root.style.setProperty('--chat-font-size-offset', `${preferences.chatFontSize - 14}px`);
}

let state = { preferences: { ...DEFAULT_APPEARANCE }, storageError: false };
const listeners = new Set<() => void>();
let initialized = false;

export function initializeAppearance(): void {
  if (initialized) return;
  initialized = true;
  state = { preferences: readPreferences(), storageError: false };
  apply(state.preferences);
  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY && event.key !== null) return;
    state = { preferences: readPreferences(), storageError: false };
    apply(state.preferences);
    listeners.forEach((listener) => listener());
  });
}

function updateAppearance(patch: Partial<AppearancePreferences>): void {
  const preferences = normalize({ ...state.preferences, ...patch });
  let storageError = false;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
  } catch {
    storageError = true;
  }
  state = { preferences, storageError };
  apply(preferences);
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAppearance() {
  const snapshot = useSyncExternalStore(subscribe, () => state);
  return { ...snapshot, updateAppearance };
}
