import { useSyncExternalStore } from 'react';
import { syncChatFontSize } from 'pi-web/components';
import swell from './assets/waven-swell.webp';
import light from './assets/waven-light.webp';
import shallows from './assets/waven-shallows.webp';
import oceanBackdropUrl from './assets/sunlit-bay.webp';
import rippleBackdropUrl from './assets/ocean-sunlight-light.webp';

// Display preferences only. Model settings and credentials remain behind the host API.
const STORAGE_KEY = 'dlow-appearance-v1';
const CUSTOM_BACKDROP_KEY = 'dlow-backdrop-image-v1';
export const BUILTIN_BACKDROPS = { ocean: oceanBackdropUrl, ripples: rippleBackdropUrl, swell, light, shallows };

export const FONT_FAMILIES = {
  system:
    '"Inter Variable", "PingFang SC", "Noto Sans SC Variable", "Noto Sans SC", "HarmonyOS Sans SC", "MiSans", "Source Han Sans SC", "Segoe UI Variable", "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", system-ui, sans-serif',
  serif:
    '"Iowan Old Style", "Palatino Linotype", "Songti SC", "Noto Serif SC", "Source Han Serif SC", "SimSun", Georgia, serif',
  mono:
    '"JetBrains Mono Variable", "JetBrains Mono", "Cascadia Code", "SFMono-Regular", Consolas, "PingFang SC", "Noto Sans SC Variable", "Microsoft YaHei UI", ui-monospace, monospace',
} as const;

export type BackdropMode = keyof typeof BUILTIN_BACKDROPS | 'none' | 'custom';
export type BackdropStrength = 'soft' | 'balanced' | 'vivid';

export interface AppearancePreferences {
  palette: 'monochrome' | 'blue';
  font: keyof typeof FONT_FAMILIES;
  uiFontSize: number;
  chatFontSize: number;
  backdrop: BackdropMode;
  backdropStrength: BackdropStrength;
  backdropOpacity: number;
}

export const DEFAULT_APPEARANCE: AppearancePreferences = {
  palette: 'blue',
  font: 'system',
  uiFontSize: 15,
  chatFontSize: 15,
  backdrop: 'ocean',
  backdropStrength: 'balanced',
  backdropOpacity: 52,
};

function validSize(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
    ? value
    : fallback;
}

function validBackdrop(value: unknown): BackdropMode {
  if (value === 'classic') return 'ripples';
  if (value === 'none' || value === 'custom') return value;
  return typeof value === 'string' && Object.hasOwn(BUILTIN_BACKDROPS, value)
    ? value as keyof typeof BUILTIN_BACKDROPS : DEFAULT_APPEARANCE.backdrop;
}

function validStrength(value: unknown): BackdropStrength {
  return value === 'soft' || value === 'balanced' || value === 'vivid'
    ? value
    : DEFAULT_APPEARANCE.backdropStrength;
}

function normalize(value: unknown): AppearancePreferences {
  const source =
    value && typeof value === 'object' ? (value as Partial<AppearancePreferences>) : {};
  return {
    palette: source.palette === 'monochrome' ? 'monochrome' : 'blue',
    font: source.font && Object.hasOwn(FONT_FAMILIES, source.font) ? source.font : 'system',
    uiFontSize: validSize(source.uiFontSize, 13, 18, DEFAULT_APPEARANCE.uiFontSize),
    chatFontSize: validSize(source.chatFontSize, 13, 24, DEFAULT_APPEARANCE.chatFontSize),
    backdrop: validBackdrop(source.backdrop),
    backdropStrength: validStrength(source.backdropStrength),
    backdropOpacity: validSize(source.backdropOpacity, 0, 100, ({ soft: 34, balanced: 52, vivid: 68 })[validStrength(source.backdropStrength)]),
  };
}

function readPreferences(): AppearancePreferences {
  try {
    return normalize(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null'));
  } catch {
    return { ...DEFAULT_APPEARANCE };
  }
}

function readCustomBackdrop(): string | null {
  try {
    const raw = localStorage.getItem(CUSTOM_BACKDROP_KEY);
    return raw && raw.startsWith('data:image/') ? raw : null;
  } catch {
    return null;
  }
}

function apply(preferences: AppearancePreferences, customBackdrop: string | null): void {
  const root = document.documentElement;
  root.dataset.palette = preferences.palette;
  const effectiveBackdrop: BackdropMode =
    preferences.backdrop === 'custom' && !customBackdrop ? 'ocean' : preferences.backdrop;
  root.dataset.backdrop = effectiveBackdrop;
  root.dataset.backdropStrength = preferences.backdropStrength;
  root.style.setProperty('--canvas-backdrop-opacity', String(preferences.backdropOpacity / 100));
  if (effectiveBackdrop === 'none') {
    root.style.setProperty('--canvas-backdrop-image', 'none');
  } else if (effectiveBackdrop === 'custom' && customBackdrop) {
    root.style.setProperty('--canvas-backdrop-image', `url("${customBackdrop}")`);
  } else {
    root.style.setProperty('--canvas-backdrop-image', `url("${BUILTIN_BACKDROPS[effectiveBackdrop === 'custom' ? 'ocean' : effectiveBackdrop]}")`);
  }
  root.style.setProperty('--font-sans', FONT_FAMILIES[preferences.font]);
  root.style.setProperty('--ui-font-size', `${preferences.uiFontSize}px`);
  syncChatFontSize(preferences.chatFontSize);
  root.style.setProperty('--chat-font-size-offset', `${preferences.chatFontSize - 14}px`);
}

let state: {
  preferences: AppearancePreferences;
  customBackdrop: string | null;
  storageError: boolean;
} = {
  preferences: { ...DEFAULT_APPEARANCE },
  customBackdrop: null,
  storageError: false,
};
const listeners = new Set<() => void>();
let initialized = false;

export function initializeAppearance(): void {
  if (initialized) return;
  initialized = true;
  state = {
    preferences: readPreferences(),
    customBackdrop: readCustomBackdrop(),
    storageError: false,
  };
  apply(state.preferences, state.customBackdrop);
  window.addEventListener('storage', (event) => {
    if (
      event.key !== STORAGE_KEY &&
      event.key !== CUSTOM_BACKDROP_KEY &&
      event.key !== null
    ) {
      return;
    }
    state = {
      preferences: readPreferences(),
      customBackdrop: readCustomBackdrop(),
      storageError: false,
    };
    apply(state.preferences, state.customBackdrop);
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
  state = { ...state, preferences, storageError };
  // Dragging the strength slider must not reparse a custom image or resync fonts.
  if ('backdropOpacity' in patch && Object.keys(patch).length === 1) {
    document.documentElement.style.setProperty(
      '--canvas-backdrop-opacity', String(preferences.backdropOpacity / 100),
    );
  } else {
    apply(preferences, state.customBackdrop);
  }
  listeners.forEach((listener) => listener());
}

function compressBackdropFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) {
      reject(new Error('invalid_image'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('read_failed'));
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!dataUrl) {
        reject(new Error('read_failed'));
        return;
      }
      const img = new Image();
      img.onerror = () => reject(new Error('decode_failed'));
      img.onload = () => {
        const maxWidth = 1920;
        const maxHeight = 1200;
        const scale = Math.min(1, maxWidth / Math.max(1, img.naturalWidth), maxHeight / Math.max(1, img.naturalHeight));
        const width = Math.max(1, Math.round(img.naturalWidth * scale));
        const height = Math.max(1, Math.round(img.naturalHeight * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(dataUrl);
          return;
        }
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        const compressed = canvas.toDataURL('image/jpeg', 0.84);
        resolve(compressed.startsWith('data:image/') ? compressed : dataUrl);
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });
}

async function setCustomBackdropFile(file: File): Promise<void> {
  const compressed = await compressBackdropFile(file);
  let storageError = false;
  try {
    localStorage.setItem(CUSTOM_BACKDROP_KEY, compressed);
  } catch {
    storageError = true;
  }
  const preferences = normalize({ ...state.preferences, backdrop: 'custom' });
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
  } catch {
    storageError = true;
  }
  state = { preferences, customBackdrop: compressed, storageError };
  apply(preferences, compressed);
  listeners.forEach((listener) => listener());
}

function clearCustomBackdrop(): void {
  try {
    localStorage.removeItem(CUSTOM_BACKDROP_KEY);
  } catch {
    /* ignore storage cleanup errors */
  }
  const nextBackdrop: BackdropMode =
    state.preferences.backdrop === 'custom' ? 'ocean' : state.preferences.backdrop;
  const preferences = normalize({ ...state.preferences, backdrop: nextBackdrop });
  let storageError = false;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
  } catch {
    storageError = true;
  }
  state = { preferences, customBackdrop: null, storageError };
  apply(preferences, null);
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
  return { ...snapshot, updateAppearance, setCustomBackdropFile, clearCustomBackdrop };
}
