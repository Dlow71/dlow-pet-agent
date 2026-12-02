import updaterPackage from 'electron-updater';
import { assert } from './util';

export type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'available'
  | 'current'
  | 'downloading'
  | 'ready'
  | 'installing'
  | 'error';

export type UpdateMode = 'auto' | 'manual-download' | 'disabled';

export interface UpdateStatus {
  phase: UpdatePhase;
  currentVersion: string;
  version?: string | null;
  notes?: string | null;
  downloaded: number;
  total?: number | null;
  error?: string | null;
  mode: UpdateMode;
  downloadUrl?: string | null;
  checkedAt?: number | null;
}

export interface AutoUpdaterLike {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  channel: string | null;
  allowDowngrade: boolean;
  setFeedURL(options: { provider: 'generic'; url: string; channel?: string }): void;
  on(event: string, listener: (...args: any[]) => void): any;
  checkForUpdates(): Promise<any>;
  downloadUpdate(): Promise<any>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
}

export interface UpdatesOptions {
  version: string;
  enabled: boolean;
  feedUrl?: string | null;
  mode?: UpdateMode;
  platform?: NodeJS.Platform;
  allowInsecureLocal?: boolean;
  changed: (status: UpdateStatus) => void;
  beforeInstall: () => void;
  openExternal?: (url: string) => Promise<void>;
  fetcher?: typeof fetch;
  updater?: AutoUpdaterLike;
  initialDelayMs?: number;
  pollIntervalMs?: number;
}

export interface ParsedManifest {
  version: string;
  notes: string | null;
  files: string[];
  path: string | null;
  preferredDownloadUrl: string | null;
}

const DEFAULT_INITIAL_DELAY_MS = 15_000;
const DEFAULT_POLL_INTERVAL_MS = 4 * 60 * 60 * 1000;
const RESUME_MIN_INTERVAL_MS = 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 15_000;

function isLoopbackHost(hostname: string): boolean {
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1' || hostname === '[::1]';
}

export function normalizeFeedUrl(raw?: string | null, allowInsecureLocal = false): string | null {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) return null;
  try {
    const parsed = new URL(value);
    const allowedProtocol =
      parsed.protocol === 'https:' ||
      (allowInsecureLocal && parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname));
    if (!allowedProtocol || parsed.username || parsed.password) return null;
    if (!parsed.pathname.endsWith('/')) parsed.pathname += '/';
    parsed.search = '';
    parsed.hash = '';
    return parsed.href;
  } catch {
    return null;
  }
}

export function normalizeExternalDownloadUrl(
  raw?: string | null,
  allowInsecureLocal = false,
): string | null {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) return null;
  try {
    const parsed = new URL(value);
    const allowedProtocol =
      parsed.protocol === 'https:' ||
      (allowInsecureLocal && parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname));
    if (!allowedProtocol || parsed.username || parsed.password) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function parseSemverParts(raw: string): { core: [number, number, number]; prerelease: string[] } | null {
  const match = raw.trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!match) return null;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemverParts(a);
  const pb = parseSemverParts(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa.core[i] !== pb.core[i]) return pa.core[i] > pb.core[i] ? 1 : -1;
  }
  if (!pa.prerelease.length && !pb.prerelease.length) return 0;
  if (!pa.prerelease.length) return 1;
  if (!pb.prerelease.length) return -1;
  const max = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < max; i++) {
    const left = pa.prerelease[i];
    const right = pb.prerelease[i];
    if (left === undefined) return -1;
    if (right === undefined) return 1;
    if (left === right) continue;
    const leftNum = /^\d+$/.test(left);
    const rightNum = /^\d+$/.test(right);
    if (leftNum && rightNum) return Number(left) > Number(right) ? 1 : -1;
    if (leftNum !== rightNum) return leftNum ? -1 : 1;
    return left > right ? 1 : -1;
  }
  return 0;
}

function stripHtmlTags(text: string): string {
  return text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<\/li>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function normalizeReleaseNotes(raw: unknown): string | null {
  if (typeof raw === 'string') {
    const cleaned = stripHtmlTags(raw);
    return cleaned || null;
  }
  if (Array.isArray(raw)) {
    const parts = raw
      .map((item) => {
        if (!item || typeof item !== 'object') return '';
        const note = typeof (item as any).note === 'string' ? stripHtmlTags((item as any).note) : '';
        return note;
      })
      .filter(Boolean);
    return parts.length ? parts.join('\n\n') : null;
  }
  return null;
}

function unquoteYamlScalar(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    const inner = trimmed.slice(1, -1);
    return trimmed.startsWith('"')
      ? inner.replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\')
      : inner.replace(/''/g, "'");
  }
  return trimmed;
}

export function parseUpdateManifestYaml(
  yamlText: string,
  baseUrl: string,
  allowInsecureLocal = false,
): ParsedManifest | null {
  const lines = yamlText.replace(/\r\n/g, '\n').split('\n');
  let version = '';
  let pathValue: string | null = null;
  let notes: string | null = null;
  const rawUrls: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const topMatch = line.match(/^([A-Za-z0-9_]+):\s*(.*)$/);
    if (topMatch) {
      const [, key, rest] = topMatch;
      if (key === 'version') {
        version = unquoteYamlScalar(rest);
      } else if (key === 'path') {
        pathValue = unquoteYamlScalar(rest) || null;
      } else if (key === 'releaseNotes') {
        const scalar = rest.trim();
        if (scalar === '|' || scalar === '|-' || scalar === '>' || scalar === '>-') {
          const block: string[] = [];
          let indent = -1;
          for (let j = i + 1; j < lines.length; j++) {
            const next = lines[j];
            if (!next.trim()) {
              block.push('');
              i = j;
              continue;
            }
            const leading = next.match(/^(\s+)/)?.[1].length ?? 0;
            if (leading === 0) break;
            if (indent < 0) indent = leading;
            block.push(next.slice(Math.min(indent, leading)));
            i = j;
          }
          notes = normalizeReleaseNotes(
            scalar.startsWith('>') ? block.join(' ').replace(/\s+/g, ' ') : block.join('\n'),
          );
        } else if (scalar) {
          notes = normalizeReleaseNotes(unquoteYamlScalar(scalar));
        }
      }
      continue;
    }
    const fileUrlMatch = line.match(/^\s+(?:-\s+)?url:\s*(.+)$/);
    if (fileUrlMatch) {
      const url = unquoteYamlScalar(fileUrlMatch[1]);
      if (url) rawUrls.push(url);
    }
  }

  if (!version) return null;

  const resolveCandidate = (candidate: string | null): string | null => {
    if (!candidate) return null;
    try {
      const resolved = new URL(candidate, baseUrl).href;
      return normalizeExternalDownloadUrl(resolved, allowInsecureLocal);
    } catch {
      return null;
    }
  };

  const resolvedFiles = rawUrls
    .map((item) => resolveCandidate(item))
    .filter((item): item is string => Boolean(item));
  const resolvedPath = resolveCandidate(pathValue);
  if (resolvedPath && !resolvedFiles.includes(resolvedPath)) resolvedFiles.push(resolvedPath);

  const preferredDownloadUrl =
    resolvedFiles.find((url) => /\.dmg(?:$|[?#])/i.test(url)) ??
    resolvedFiles.find((url) => /\.exe(?:$|[?#])/i.test(url)) ??
    resolvedFiles.find((url) => /\.zip(?:$|[?#])/i.test(url)) ??
    resolvedFiles[0] ??
    null;

  return {
    version,
    notes,
    files: resolvedFiles,
    path: resolvedPath,
    preferredDownloadUrl,
  };
}

export class Updates {
  status: UpdateStatus;
  readonly version: string;
  readonly enabled: boolean;
  readonly mode: UpdateMode;
  readonly feedUrl: string | null;
  readonly platform: NodeJS.Platform;
  private readonly allowInsecureLocal: boolean;
  private readonly changed: (status: UpdateStatus) => void;
  private readonly beforeInstall: () => void;
  private readonly openExternal?: (url: string) => Promise<void>;
  private readonly fetcher: typeof fetch;
  private readonly updater?: AutoUpdaterLike;
  private readonly initialDelayMs: number;
  private readonly pollIntervalMs: number;
  private silentCheck = false;
  private checkInFlight = false;
  private initialTimer?: ReturnType<typeof setTimeout>;
  private pollTimer?: ReturnType<typeof setInterval>;

  constructor(options: UpdatesOptions) {
    this.version = options.version;
    this.platform = options.platform ?? process.platform;
    this.allowInsecureLocal = options.allowInsecureLocal === true;
    this.feedUrl = normalizeFeedUrl(options.feedUrl, this.allowInsecureLocal);
    this.mode =
      options.mode ?? (!options.enabled || !this.feedUrl ? 'disabled' : 'auto');
    this.enabled = this.mode !== 'disabled' && Boolean(this.feedUrl);
    this.changed = options.changed;
    this.beforeInstall = options.beforeInstall;
    this.openExternal = options.openExternal;
    this.fetcher = options.fetcher ?? fetch;
    this.updater =
      options.updater ??
      (this.enabled && this.mode === 'auto'
        ? (updaterPackage.autoUpdater as unknown as AutoUpdaterLike)
        : undefined);
    this.initialDelayMs = options.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS;
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;

    this.status = {
      phase: 'idle',
      currentVersion: this.version,
      downloaded: 0,
      total: null,
      error: null,
      mode: this.enabled ? this.mode : 'disabled',
      downloadUrl: null,
      checkedAt: null,
    };

    if (this.enabled && this.mode === 'auto' && this.feedUrl && this.updater) {
      this.updater.autoDownload = false;
      this.updater.autoInstallOnAppQuit = false;
      this.updater.channel = 'electron';
      this.updater.allowDowngrade = false;
      this.updater.setFeedURL({
        provider: 'generic',
        url: this.feedUrl,
        channel: 'electron',
      });
      this.updater.on('checking-for-update', () => {
        if (!this.silentCheck) this.set({ phase: 'checking', error: null });
      });
      this.updater.on('update-available', (info: any) => {
        this.silentCheck = false;
        this.checkInFlight = false;
        this.set({
          phase: 'available',
          version: typeof info?.version === 'string' ? info.version : null,
          notes: normalizeReleaseNotes(info?.releaseNotes),
          downloaded: 0,
          total: null,
          error: null,
          checkedAt: Date.now(),
        });
      });
      this.updater.on('update-not-available', () => {
        const wasSilent = this.silentCheck;
        this.silentCheck = false;
        this.checkInFlight = false;
        if (wasSilent) {
          this.status.checkedAt = Date.now();
          if (this.status.phase === 'checking') this.set({ phase: 'idle', error: null });
          return;
        }
        this.set({
          phase: 'current',
          version: null,
          notes: null,
          error: null,
          checkedAt: Date.now(),
        });
      });
      this.updater.on('download-progress', (progress: any) => {
        this.set({
          phase: 'downloading',
          downloaded: Number(progress?.transferred ?? 0),
          total: typeof progress?.total === 'number' ? progress.total : null,
          error: null,
        });
      });
      this.updater.on('update-downloaded', () => {
        this.set({ phase: 'ready', error: null });
      });
      this.updater.on('error', () => {
        const wasSilent = this.silentCheck;
        this.silentCheck = false;
        this.checkInFlight = false;
        if (wasSilent) {
          if (this.status.phase === 'checking') this.set({ phase: 'idle', error: null });
          return;
        }
        this.set({
          phase: 'error',
          error: 'Cannot verify or download this update. Try again later.',
        });
      });
    }
  }

  private currentPhase(): UpdatePhase {
    return this.status.phase;
  }

  private set(value: Partial<UpdateStatus>) {
    Object.assign(this.status, value);
    this.changed({ ...this.status });
  }

  startBackgroundChecks() {
    if (!this.enabled) return;
    this.dispose();
    this.initialTimer = setTimeout(() => {
      void this.check(true);
    }, this.initialDelayMs);
    this.initialTimer.unref?.();
    this.pollTimer = setInterval(() => {
      void this.check(true);
    }, this.pollIntervalMs);
    this.pollTimer.unref?.();
  }

  onResume() {
    if (!this.enabled) return;
    if (['available', 'downloading', 'ready', 'installing', 'checking'].includes(this.status.phase)) {
      return;
    }
    const lastChecked = this.status.checkedAt ?? 0;
    if (Date.now() - lastChecked >= RESUME_MIN_INTERVAL_MS) {
      void this.check(true);
    }
  }

  dispose() {
    if (this.initialTimer) {
      clearTimeout(this.initialTimer);
      this.initialTimer = undefined;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = undefined;
    }
  }

  private async checkManualManifest(silent: boolean): Promise<UpdateStatus> {
    if (!this.feedUrl) return { ...this.status };
    const manifestName = this.platform === 'darwin' ? 'electron-mac.yml' : 'electron.yml';
    const url = new URL(manifestName, this.feedUrl);
    url.searchParams.set('noCache', Date.now().toString(32));
    if (!silent) this.set({ phase: 'checking', error: null });

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await this.fetcher(url.href, {
        headers: { 'Cache-Control': 'no-cache' },
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = await response.text();
      const manifest = parseUpdateManifestYaml(body, this.feedUrl, this.allowInsecureLocal);
      if (!manifest) throw new Error('Invalid update manifest');

      if (compareSemver(manifest.version, this.version) > 0 && manifest.preferredDownloadUrl) {
        this.set({
          phase: 'available',
          version: manifest.version,
          notes: manifest.notes,
          downloadUrl: manifest.preferredDownloadUrl,
          downloaded: 0,
          total: null,
          error: null,
          checkedAt: Date.now(),
        });
      } else if (silent) {
        this.status.checkedAt = Date.now();
        if (this.status.phase === 'checking') this.set({ phase: 'idle', error: null });
      } else {
        this.set({
          phase: 'current',
          version: null,
          notes: null,
          downloadUrl: null,
          error: null,
          checkedAt: Date.now(),
        });
      }
    } catch {
      if (silent) {
        if (this.status.phase === 'checking') this.set({ phase: 'idle', error: null });
      } else {
        this.set({
          phase: 'error',
          error: 'Cannot verify or download this update. Try again later.',
        });
      }
    } finally {
      clearTimeout(timeout);
    }
    return { ...this.status };
  }

  async check(silent = false): Promise<UpdateStatus> {
    if (!this.enabled) return { ...this.status };
    if (this.checkInFlight) return { ...this.status };
    if (silent && ['available', 'downloading', 'ready', 'installing'].includes(this.status.phase)) {
      return { ...this.status };
    }
    assert(
      !['checking', 'downloading', 'installing'].includes(this.status.phase),
      'An update operation is running',
    );
    this.checkInFlight = true;
    this.silentCheck = silent;
    try {
      if (this.mode === 'manual-download') {
        return await this.checkManualManifest(silent);
      }
      assert(this.updater, 'Updater is unavailable');
      await this.updater.checkForUpdates();
    } catch {
      if (!silent && this.currentPhase() !== 'error') {
        this.set({
          phase: 'error',
          error: 'Cannot verify or download this update. Try again later.',
        });
      } else if (silent && this.currentPhase() === 'checking') {
        this.set({ phase: 'idle', error: null });
      }
    } finally {
      this.checkInFlight = false;
      this.silentCheck = false;
    }
    return { ...this.status };
  }

  async action(name: string): Promise<UpdateStatus> {
    if (name === 'get_update_status') return { ...this.status };
    if (!this.enabled) {
      this.set({
        phase: 'error',
        error:
          '此 Electron 预览版请通过新安装包手动升级。/ Install a newer Electron preview manually.',
      });
      return { ...this.status };
    }
    if (name === 'check_update') {
      return this.check(false);
    }
    if (name === 'download_update') {
      assert(this.status.phase === 'available', 'No update is available');
      if (this.mode === 'manual-download') {
        const target = normalizeExternalDownloadUrl(this.status.downloadUrl, this.allowInsecureLocal);
        assert(target, 'The update download must use HTTPS.');
        assert(this.openExternal, 'Cannot open external update download');
        await this.openExternal(target);
        return { ...this.status };
      }
      this.set({ phase: 'downloading', downloaded: 0, total: null, error: null });
      try {
        assert(this.updater, 'Updater is unavailable');
        await this.updater.downloadUpdate();
      } catch {
        if (this.currentPhase() !== 'error') {
          this.set({
            phase: 'error',
            error: 'Cannot verify or download this update. Try again later.',
          });
        }
      }
      return { ...this.status };
    }
    if (name === 'install_update') {
      if (this.mode === 'manual-download') {
        throw new Error('Open the downloaded installer to update this application');
      }
      assert(this.status.phase === 'ready', 'Download an update first');
      assert(this.updater, 'Updater is unavailable');
      this.beforeInstall();
      this.set({ phase: 'installing', error: null });
      this.updater.quitAndInstall(false, true);
      return { ...this.status };
    }
    throw new Error('Unknown update action');
  }
}
