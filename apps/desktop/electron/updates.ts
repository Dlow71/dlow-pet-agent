import updaterPackage from 'electron-updater';
import { assert } from './util';
import { hasDownloadSpace, type InstallerDownload } from './windows-update-cache';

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
  setFeedURL(options: {
    provider: 'generic';
    url: string;
    channel?: string;
    useMultipleRangeRequest?: boolean;
  }): void;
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
  windowsCacheDir?: string;
  arch?: NodeJS.Architecture;
  allowInsecureLocal?: boolean;
  changed: (status: UpdateStatus) => void;
  beforeInstall: () => void | Promise<void>;
  installFailed?: () => void;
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
  arch: NodeJS.Architecture = process.arch,
  platform?: NodeJS.Platform,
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

  const compatible = resolvedFiles.filter((url) => {
    const filename = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '');
    const target = filename.match(/(?:^|[-_.])(arm64|aarch64|x64|x86_64|ia32|universal)(?=[-_.]|$)/i)?.[1].toLowerCase();
    const matchesArch = !target || target === 'universal' ||
      (target === 'aarch64' ? 'arm64' : target === 'x86_64' ? 'x64' : target) === arch;
    return matchesArch && (platform === 'darwin' ? /\.(dmg|zip)$/i.test(filename) :
      platform === 'win32' ? /\.exe$/i.test(filename) : true);
  });
  const preferredDownloadUrl =
    compatible.find((url) => /\.dmg(?:$|[?#])/i.test(url)) ??
    compatible.find((url) => /\.exe(?:$|[?#])/i.test(url)) ??
    compatible.find((url) => /\.zip(?:$|[?#])/i.test(url)) ??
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
  readonly arch: NodeJS.Architecture;
  private readonly allowInsecureLocal: boolean;
  private readonly changed: (status: UpdateStatus) => void;
  private readonly beforeInstall: () => void | Promise<void>;
  private readonly installFailed?: () => void;
  private readonly openExternal?: (url: string) => Promise<void>;
  private readonly fetcher: typeof fetch;
  private readonly updater?: AutoUpdaterLike;
  private readonly initialDelayMs: number;
  private readonly pollIntervalMs: number;
  private silentCheck = false;
  private checkInFlight = false;
  private checkPromise?: Promise<UpdateStatus>;
  private checkSucceeded = false;
  private actionPending = false;
  private installationPending = false;
  private candidateIdentity: string | null = null;
  private downloadedIdentity: string | null = null;
  private readonly windowsCacheDir?: string;
  private installer?: InstallerDownload;
  private initialTimer?: ReturnType<typeof setTimeout>;
  private pollTimer?: ReturnType<typeof setInterval>;

  constructor(options: UpdatesOptions) {
    this.version = options.version;
    this.platform = options.platform ?? process.platform;
    if (this.platform === 'win32') this.windowsCacheDir = options.windowsCacheDir;
    this.arch = options.arch ?? process.arch;
    this.allowInsecureLocal = options.allowInsecureLocal === true;
    this.feedUrl = normalizeFeedUrl(options.feedUrl, this.allowInsecureLocal);
    this.mode =
      options.mode ?? (!options.enabled || !this.feedUrl ? 'disabled' : 'auto');
    this.enabled = options.enabled && this.mode !== 'disabled' && Boolean(this.feedUrl);
    this.changed = options.changed;
    this.beforeInstall = options.beforeInstall;
    this.installFailed = options.installFailed;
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
        // CNB serves single byte ranges but not multipart/byteranges.
        ...(this.platform === 'win32' ? { useMultipleRangeRequest: false } : {}),
      });
      this.updater.on('update-available', (info: any) => {
        this.checkSucceeded = true;
        this.installer = Array.isArray(info?.files)
          ? info.files.find((file: any) => /\.exe(?:[?#]|$)/i.test(file?.url))
          : undefined;
        // Compare package contents, so changing a mirror does not invalidate a
        // downloaded package, while replacing bytes under the same version does.
        this.candidateIdentity = JSON.stringify([
          info?.version,
          Array.isArray(info?.files)
            ? info.files.map((file: any) => [file.sha512 ?? file.sha2, file.size]).sort()
            : [info?.sha512 ?? info?.sha2],
        ]);
        this.set({
          phase: this.downloadedIdentity === this.candidateIdentity ? 'ready' : 'available',
          version: typeof info?.version === 'string' ? info.version : null,
          notes: normalizeReleaseNotes(info?.releaseNotes),
          downloaded: 0,
          total: null,
          error: null,
          checkedAt: Date.now(),
        });
      });
      this.updater.on('update-not-available', () => {
        this.markCurrent(this.silentCheck);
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
        this.downloadedIdentity = this.candidateIdentity;
        this.set({ phase: 'ready', error: null });
      });
      this.updater.on('error', () => {
        if (this.installationPending) return this.cancelInstall();
        if (this.checkInFlight) { this.checkSucceeded = false; return; }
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

  private markCurrent(silent: boolean) {
    this.checkSucceeded = true;
    this.candidateIdentity = null;
    this.installer = undefined;
    this.downloadedIdentity = null;
    this.set({ phase: silent ? 'idle' : 'current', version: null, notes: null,
      downloadUrl: null, downloaded: 0, total: null, error: null, checkedAt: Date.now() });
  }

  cancelInstall() {
    if (!this.installationPending) return;
    this.installationPending = false;
    this.installFailed?.();
    this.set({ phase: 'ready', error: 'The update could not be installed. Please try again.' });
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
    if (['downloading', 'installing', 'checking'].includes(this.status.phase)) {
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
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await this.fetcher(url.href, {
        headers: { 'Cache-Control': 'no-cache' },
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = await response.text();
      const manifest = parseUpdateManifestYaml(body, this.feedUrl, this.allowInsecureLocal, this.arch, this.platform);
      if (!manifest) throw new Error('Invalid update manifest');

      if (compareSemver(manifest.version, this.version) > 0) {
        if (!manifest.preferredDownloadUrl) throw new Error('No compatible update installer');
        this.checkSucceeded = true;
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
      } else {
        this.markCurrent(silent);
      }
    } finally {
      clearTimeout(timeout);
    }
    return { ...this.status };
  }

  async check(silent = false): Promise<UpdateStatus> {
    if (!this.enabled) return { ...this.status };
    if (this.checkPromise) return this.checkPromise;
    if (['downloading', 'installing'].includes(this.status.phase) || (silent && this.actionPending)) {
      return { ...this.status };
    }
    this.checkInFlight = true;
    this.silentCheck = silent;
    this.checkSucceeded = false;
    const previous = { ...this.status };
    if (!silent) this.set({ phase: 'checking', error: null });
    this.checkPromise = this.performCheck(silent, previous);
    try {
      return await this.checkPromise;
    } finally {
      this.checkPromise = undefined;
      this.checkInFlight = false;
      this.silentCheck = false;
    }
  }

  private async performCheck(silent: boolean, previous: UpdateStatus): Promise<UpdateStatus> {
    try {
      if (this.mode === 'manual-download') {
        await this.checkManualManifest(silent);
      } else {
        assert(this.updater, 'Updater is unavailable');
        await this.updater.checkForUpdates();
      }
      if (!this.checkSucceeded) throw new Error('Update check failed');
    } catch {
      this.checkSucceeded = false;
      if (!silent) {
        this.set({ ...previous, phase: previous.phase === 'ready' ? 'ready' : 'error',
          error: 'Cannot verify or download this update. Try again later.',
        });
      }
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
      if (this.actionPending) return { ...this.status };
      return this.check(false);
    }
    assert(!this.actionPending, 'An update operation is running');
    if (name === 'download_update' || name === 'install_update') {
      const installing = name === 'install_update';
      assert(installing ? this.status.phase === 'ready' :
        ['available', 'error'].includes(this.status.phase) && Boolean(this.status.version),
        installing ? 'Download an update first' : 'No update is available');
      assert(!installing || this.mode !== 'manual-download', 'Open the downloaded installer to update this application');
      const requestedVersion = this.status.version;
      this.actionPending = true;
      try {
        // Re-read the announcement before using a remembered download URL or
        // running a cached installer. A different version needs a new user click.
        await this.check(false);
        if (!this.checkSucceeded || this.status.version !== requestedVersion) return { ...this.status };
        if (installing) {
          if (this.status.phase !== 'ready' || this.downloadedIdentity !== this.candidateIdentity) return { ...this.status };
          assert(this.updater, 'Updater is unavailable');
          try {
            await this.beforeInstall();
          } catch (error) {
            // Keep the verified package ready to retry. Never expose raw OS or SQLite errors.
            const reason = error instanceof Error ? error.message : '';
            this.set({ error: [
              'Save your settings and finish or stop the current task before updating.',
              'Cannot create the update backup. The update was not installed.',
            ].includes(reason) ? reason : 'The update could not be installed. Please try again.' });
            return { ...this.status };
          }
          this.installationPending = true;
          this.set({ phase: 'installing', error: null });
          // NSIS needs both /S and --force-run to replace the installation
          // without the wizard and reopen it after a successful upgrade.
          try { this.updater.quitAndInstall(this.platform === 'win32', true); }
          catch { this.cancelInstall(); }
          return { ...this.status };
        }
        if (this.mode === 'manual-download') {
          const target = normalizeExternalDownloadUrl(this.status.downloadUrl, this.allowInsecureLocal);
          assert(target, 'The update download must use HTTPS.');
          assert(this.openExternal, 'Cannot open external update download');
          await this.openExternal(target);
          return { ...this.status };
        }
        if (this.windowsCacheDir && requestedVersion && this.installer &&
            !(await hasDownloadSpace(this.windowsCacheDir, requestedVersion, this.installer))) {
          this.set({
            phase: 'error',
            error: 'Not enough space for the full installer. Free space on the update cache drive and retry.',
          });
          return { ...this.status };
        }
        this.set({ phase: 'downloading', downloaded: 0, total: null, error: null });
        assert(this.updater, 'Updater is unavailable');
        await this.updater.downloadUpdate();
      } catch {
        if (this.currentPhase() !== 'error' && this.currentPhase() !== 'ready') {
          this.set({
            phase: 'error',
            error: 'Cannot verify or download this update. Try again later.',
          });
        } else if (this.currentPhase() === 'ready') {
          this.set({ error: 'The update could not be installed. Please try again.' });
        }
      } finally {
        this.actionPending = false;
      }
      return { ...this.status };
    }
    throw new Error('Unknown update action');
  }
}
