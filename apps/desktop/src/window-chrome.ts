/** Presentation metadata only; this bridge cannot change permissions or credentials. */
function readCssHex(token: string): string | null {
  const probe = document.createElement('span');
  probe.style.color = `var(${token})`;
  document.documentElement.append(probe);
  const rgb = getComputedStyle(probe)
    .color.match(/[\d.]+/g)
    ?.slice(0, 3)
    .map(Number);
  probe.remove();
  if (!rgb || rgb.length !== 3) return null;
  return '#' + rgb.map((n) => Math.round(n).toString(16).padStart(2, '0')).join('');
}

export function initializeWindowChrome(): void {
  if (!window.dlowDesktop || document.documentElement.dataset.view === 'pet') return;
  if (/Mac/.test(navigator.platform)) document.documentElement.dataset.nativeChrome = 'mac';
  else if (/Win/.test(navigator.platform)) document.documentElement.dataset.nativeChrome = 'win';
  let frame = 0;
  let previous = '';
  const sync = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const color = readCssHex('--bg-panel');
      const symbolColor = readCssHex('--text');
      if (!color) return;
      const key = `${color}|${symbolColor ?? ''}`;
      if (key === previous) return;
      previous = key;
      void window.dlowDesktop!
        .invoke('set_window_surface', symbolColor ? { color, symbolColor } : { color })
        .catch(() => {});
    });
  };
  new MutationObserver(sync).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class', 'data-theme', 'data-palette'],
  });
  sync();
}
