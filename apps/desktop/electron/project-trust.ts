import { pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { existsSync, realpathSync } from 'node:fs';
import type { Store } from './store';

/** Only the Host writes the native Pi trust store and its SQLite audit record. */
export class ProjectTrust {
  private sdk?: Promise<any>;
  constructor(private store: Store, private resources: string) {}
  private async nativeStore() {
    this.sdk ??= import(pathToFileURL(join(this.resources, 'pi-host-sdk.mjs')).href);
    const { ProjectTrustStore } = await this.sdk;
    return new ProjectTrustStore(join(this.store.dataDir, 'pi-agent')) as { get(root: string): boolean | null; set(root: string, decision: boolean): void };
  }
  // Match the Runtime's fs.promises.realpath, including Windows 8.3 aliases.
  async decision(root: string) { return (await this.nativeStore()).get(realpathSync.native(root)); }
  async set(root: string, decision: boolean) {
    root = realpathSync.native(root);
    (await this.nativeStore()).set(root, decision);
    this.store.run('INSERT INTO project_trust VALUES(?,?,?) ON CONFLICT(root) DO UPDATE SET decision=excluded.decision,updated_at=excluded.updated_at', root, Number(decision), Date.now());
  }
  resourcesAt(root: string) {
    const paths = ['extensions', 'settings.json', 'mcp.json', 'skills', 'prompts', 'themes', 'SYSTEM.md', 'APPEND_SYSTEM.md'].map(name => join(root, '.pi', name)).filter(existsSync);
    let path = root;
    while (true) {
      const skills = join(path, '.agents', 'skills');
      if (existsSync(skills)) paths.push(skills);
      if (dirname(path) === path) break;
      path = dirname(path);
    }
    return paths;
  }
}
