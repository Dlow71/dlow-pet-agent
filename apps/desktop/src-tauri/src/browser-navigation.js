// Declarative new-window links stay in this surface. No product IPC is exposed.
// Handling the target before the engine creates a popup also works on child WebViews.
document.addEventListener('click', (event) => {
  if (event.defaultPrevented || event.button !== 0) return;
  const anchor = event.composedPath().find((node) => node instanceof HTMLAnchorElement);
  if (!anchor || anchor.hasAttribute('download')) return;
  const target = anchor.target || document.querySelector('base[target]')?.target;
  if (target && !['_self', '_parent', '_top'].includes(target.toLowerCase())) {
    anchor.target = '_self';
  }
}, true);
