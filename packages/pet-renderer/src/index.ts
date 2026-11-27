import type { SkinManifest } from '@dlow-pet/contracts';

/** A data-only sprite player. A timer wakes only when the next frame is due. */
export class SpriteRenderer {
  private timer?: ReturnType<typeof setTimeout>;
  private image?: HTMLImageElement;
  private frameIndex = 0;
  private disposed = false;
  private paused = false;

  constructor(
    private canvas: HTMLCanvasElement,
    private skin: SkinManifest,
  ) {}

  async load(): Promise<void> {
    const image = new Image();
    image.src = this.skin.atlas;
    await image.decode();
    if (this.disposed) return;
    this.image = image;
    this.draw();
    this.schedule();
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    clearTimeout(this.timer);
    this.frameIndex = 0;
    this.draw();
    if (!paused) this.schedule();
  }

  resize(): void {
    this.draw();
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    this.image = undefined;
  }

  private schedule(): void {
    if (this.disposed || this.paused) return;
    const { durations, frames } = this.skin.animations.idle;
    this.timer = setTimeout(() => {
      this.frameIndex = (this.frameIndex + 1) % frames.length;
      this.draw();
      this.schedule();
    }, durations[this.frameIndex]);
  }

  private draw(): void {
    if (!this.image || this.disposed) return;
    const { canvas, skin } = this;
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.round(rect.width * dpr);
    const height = Math.round(rect.height * dpr);
    if (!width || !height) return;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const frame = skin.animations.idle.frames[this.frameIndex];
    const { crop } = skin;
    const scale = Math.min(width / crop.width, height / crop.height);
    const dw = crop.width * scale;
    const dh = crop.height * scale;
    ctx.clearRect(0, 0, width, height);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(
      this.image,
      (frame % skin.columns) * skin.cellWidth + crop.x,
      Math.floor(frame / skin.columns) * skin.cellHeight + crop.y,
      crop.width,
      crop.height,
      (width - dw) / 2,
      height - dh,
      dw,
      dh,
    );
  }
}
