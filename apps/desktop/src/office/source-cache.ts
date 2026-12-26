import type { Piece } from './document';

// Never store Office binaries or cross an editor session. The host rechecks the
// actual bytes on every lookup, including changes that retain the same mtime.
export class SourceCache {
  private entries = new Map<string, { base: string; pieces: Piece[]; size: number }>();
  private used = 0;
  constructor(private readonly budget = 8 * 1024 * 1024) {}
  get(key: string) {
    const cached = this.entries.get(key);
    if (cached) {
      this.entries.delete(key);
      this.entries.set(key, cached);
    }
    return cached;
  }
  put(key: string, base: string, pieces: Piece[]) {
    const previous = this.entries.get(key);
    if (previous) {
      this.used -= previous.size;
      this.entries.delete(key);
    }
    let size = 0;
    for (const p of pieces) {
      size += 480 + 2 * (p.key.length + p.label.length + p.text.length + (p.display?.length ?? 0));
      if (size > this.budget) return;
    }
    while (this.entries.size >= 12 || this.used + size > this.budget) {
      const oldest = this.entries.keys().next().value!;
      this.used -= this.entries.get(oldest)!.size;
      this.entries.delete(oldest);
    }
    this.entries.set(key, { base, pieces, size });
    this.used += size;
  }
}
