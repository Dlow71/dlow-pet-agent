/** Presentation metadata only; this bridge cannot change permissions or credentials. */
export function initializeWindowChrome(): void {
  if (!window.dlowDesktop || document.documentElement.dataset.view === 'pet') return;
  if (/Mac/.test(navigator.platform)) document.documentElement.dataset.nativeChrome = 'mac';
  let frame = 0;
  let previous = '';
  const sync = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--bg-panel)';
      document.documentElement.append(probe);
      const rgb = getComputedStyle(probe)
        .color.match(/[\d.]+/g)
        ?.slice(0, 3)
        .map(Number);
      probe.remove();
      if (!rgb || rgb.length !== 3) return;
      const color = '#' + rgb.map((n) => Math.round(n).toString(16).padStart(2, '0')).join('');
      if (color === previous) return;
      previous = color;
      void window.dlowDesktop!.invoke('set_window_surface', { color }).catch(() => {});
    });
  };
  new MutationObserver(sync).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class', 'data-theme', 'data-palette'],
  });
  sync();
}
