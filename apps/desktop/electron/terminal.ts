import { Worker } from './runtime';
import { assert, id } from './util';
import { join } from 'node:path';
export class Terminals {
  private terminals = new Map<string, number>();
  private worker: Worker;
  constructor(resources: string, dataDir: string, emit: (owner: number, event: any) => void) {
    this.worker = new Worker(resources, join(dataDir, 'terminals'), 'terminal-service.mjs');
    this.worker.onEvent = (e) => {
      const owner = e.payload.owner as number;
      if (this.terminals.get(e.payload.id as string) !== owner) return;
      if (e.payload.type === 'exited') this.terminals.delete(e.payload.id as string);
      emit(owner, e.payload);
    };
    this.worker.onExit = () => {
      for (const [terminalId, owner] of this.terminals)
        emit(owner, { id: terminalId, type: 'exited', success: false });
      this.terminals.clear();
    };
  }
  async open(owner: number, terminalId: string, cwd: string, cols: number, rows: number) {
    id(terminalId);
    assert(
      this.terminals.size < 8 && !this.terminals.has(terminalId),
      'Terminal limit reached or duplicate ID',
    );
    this.terminals.set(terminalId, owner);
    try {
      return await this.worker.request('terminal_open', { owner, id: terminalId, cwd, cols, rows });
    } catch (e) {
      this.terminals.delete(terminalId);
      throw e;
    }
  }
  async action(owner: number, name: string, a: any) {
    assert(
      this.terminals.get(id(a.id)) === owner,
      'Terminal is closed or belongs to another window',
    );
    const result = await this.worker.request(name, { ...a, owner });
    if (name === 'terminal_close') this.terminals.delete(a.id);
    return result;
  }
  closeOwner(owner: number) {
    for (const [terminalId, o] of this.terminals)
      if (o === owner) {
        this.terminals.delete(terminalId);
        void this.worker.request('terminal_close', { id: terminalId, owner }).catch(() => {});
      }
  }
  close() {
    this.worker.stop();
  }
}
