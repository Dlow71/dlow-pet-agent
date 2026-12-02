import { AsyncEntry } from '@napi-rs/keyring';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ProviderSettings } from '../../../packages/contracts/src/index';
import { accountBase, assert, atomicWrite, hash, privateDir } from './util';

export interface SecretStore {
  read(user: string): Promise<string | null>;
  save(user: string, secret: string): Promise<void>;
  remove(user: string): Promise<void>;
}
export class Keychain implements SecretStore {
  constructor(readonly service = 'com.dlow.pet-agent') {}
  async read(user: string) {
    try {
      return await new AsyncEntry(this.service, user).getPassword();
    } catch {
      throw new Error(
        'Cannot access system credential storage. Re-enter the key or restart to retry authorization.',
      );
    }
  }
  async save(user: string, secret: string) {
    try {
      await new AsyncEntry(this.service, user).setPassword(secret);
    } catch {
      throw new Error('Cannot save in system credential storage');
    }
  }
  async remove(user: string) {
    try {
      await new AsyncEntry(this.service, user).deleteCredential();
    } catch {
      throw new Error('Cannot remove the saved credential');
    }
  }
}
export function credentialBinding(base: string, scope = 'legacy') {
  return hash(accountBase(base) + (scope !== 'legacy' ? `\nprovider:${scope}` : ''));
}
export class Credentials {
  private cache = new Map<string, Promise<string | null>>();
  readonly directory: string;
  constructor(
    dataDir: string,
    readonly system: SecretStore = new Keychain(),
  ) {
    this.directory = join(dataDir, 'credentials');
  }
  private local(): { providers: Record<string, string> } {
    const file = join(this.directory, 'model-keys.json');
    if (existsSync(this.directory)) privateDir(this.directory);
    if (!existsSync(file)) return { providers: {} };
    const s = lstatSync(file);
    assert(s.isFile() && !s.isSymbolicLink() && s.size <= 1048576, 'Invalid local key file');
    try {
      const v = JSON.parse(readFileSync(file, 'utf8'));
      assert(v.providers && typeof v.providers === 'object', 'Invalid keys');
      return v;
    } catch {
      throw new Error('Local key file is damaged; restore it before saving');
    }
  }
  configured(base: string, mode: string, hint: boolean, scope = 'legacy') {
    this.mode(mode);
    return mode === 'local' ? !!this.local().providers[credentialBinding(base, scope)] : hint;
  }
  private mode(mode: string) {
    assert(['local', 'system'].includes(mode), 'Unsupported API key storage');
  }
  async save(base: string, mode: string, key: string, scope = 'legacy') {
    this.mode(mode);
    assert(key.trim() && key.length <= 8192, 'Invalid API key');
    const binding = credentialBinding(base, scope);
    if (mode === 'local') {
      const keys = this.local();
      keys.providers[binding] = key;
      privateDir(this.directory);
      atomicWrite(join(this.directory, 'model-keys.json'), JSON.stringify(keys));
    } else await this.system.save(`model-provider-${binding}`, key);
    this.cache.set(`${mode}:${binding}`, Promise.resolve(key));
  }
  async removeProvider(p: Pick<ProviderSettings, 'baseUrl' | 'keyStorage' | 'providerId'>) {
    const mode = p.keyStorage ?? 'system';
    const binding = credentialBinding(p.baseUrl, p.providerId);
    if (mode === 'local') {
      const keys = this.local();
      delete keys.providers[binding];
      atomicWrite(join(this.directory, 'model-keys.json'), JSON.stringify(keys));
    } else await this.system.remove(`model-provider-${binding}`);
    this.cache.delete(`${mode}:${binding}`);
  }
  async load(p: ProviderSettings): Promise<string> {
    const mode = p.keyStorage ?? 'system';
    this.mode(mode);
    const binding = credentialBinding(p.baseUrl, p.providerId);
    const cacheKey = `${mode}:${binding}`;
    if (!this.cache.has(cacheKey))
      this.cache.set(
        cacheKey,
        mode === 'local'
          ? Promise.resolve(this.local().providers[binding] ?? null)
          : this.system.read(`model-provider-${binding}`),
      );
    const key = await this.cache.get(cacheKey)!;
    assert(key, 'Configure your API key in Settings first');
    return key;
  }
  async redact(value: string) {
    // Only already-requested credentials; never trigger an unused provider's keychain.
    for (const promise of this.cache.values()) { const key = await promise.catch(() => null); if (key) value = value.replaceAll(key, '[redacted]'); }
    return value;
  }
}
