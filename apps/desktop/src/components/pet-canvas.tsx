import { useEffect, useRef } from 'react';
import { SpriteRenderer } from '@dlow-pet/pet-renderer';
import type { SkinManifest } from '@dlow-pet/contracts';
import manifest from '../../../../assets/skins/white-bear/manifest.json';

export function PetCanvas({
  size = 160,
  still = false,
  className = '',
}: {
  size?: number;
  still?: boolean;
  className?: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const renderer = useRef<SpriteRenderer>(undefined);
  useEffect(() => {
    if (!canvas.current) return;
    const player = new SpriteRenderer(canvas.current, manifest as SkinManifest);
    renderer.current = player;
    let alive = true;
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const visibility = () => player.setPaused(still || document.hidden || media.matches);
    void player.load().then(() => {
      if (alive) visibility();
    });
    const resize = new ResizeObserver(() => player.resize());
    resize.observe(canvas.current);
    document.addEventListener('visibilitychange', visibility);
    media.addEventListener('change', visibility);
    return () => {
      alive = false;
      player.dispose();
      resize.disconnect();
      document.removeEventListener('visibilitychange', visibility);
      media.removeEventListener('change', visibility);
    };
  }, [still]);
  return (
    <canvas
      ref={canvas}
      className={`pet-canvas ${className}`}
      style={{ width: size, height: (size * 488) / 320 }}
      role="img"
      aria-label="White bear companion"
    />
  );
}
