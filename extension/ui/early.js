// Runs before anything is painted.
//
// 1. What ui/state.js shows first is asked for here, while the modules are still
// loading, and whatever changes until they are ready is kept.
(() => {
  const KEYS = { local: ['view', 'settings', 'connections', 'channels', 'lastExport', 'meta'], session: ['exportJob', 'handoff', 'pendingLogin', 'removed'] };
  const early = globalThis.early = { changed: {}, tell: () => {} };
  chrome.storage.onChanged.addListener((changes, area) => {
    const keys = (KEYS[area] || []).filter(key => key in changes), values = Object.fromEntries(keys.map(key => [key, changes[key].newValue]));
    Object.assign(early.changed, values);
    if (keys.length) early.tell(values);
  });
  early.answer = Promise.all(Object.entries(KEYS).map(async ([area, keys]) => { const found = await chrome.storage[area].get(keys); return Object.fromEntries(keys.map(key => [key, found[key]])); }));
})();

// 2. The colours, so a page never flashes the wrong ones. The setting itself
// lives in extension storage, which cannot be read in time; localStorage only
// holds a copy of it.
(() => {
  const root = document.documentElement, light = matchMedia('(prefers-color-scheme: light)');
  const paint = () => {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem('hotswap-look')) || {}; } catch { /* the defaults apply */ }
    root.dataset.theme = saved.theme === 'light' || (saved.theme === 'system' && light.matches) ? 'light' : 'dark';
    root.dataset.palette = saved.palette === 'claude' ? 'claude' : 'mono';
  };
  globalThis.setLook = ({ theme, palette }) => {
    const next = JSON.stringify({ theme, palette });
    if (localStorage.getItem('hotswap-look') !== next) localStorage.setItem('hotswap-look', next);
    paint();
  };
  // The same page is the popup, which has a fixed size, and the side panel.
  const popup = chrome.extension?.getViews?.({ type: 'popup' }).includes(window);
  root.classList.toggle('popup', !!popup);
  // A small screen or a zoomed browser gives the popup less than the 600 px it
  // asks for. It then uses what there is, so the tabs at the bottom stay in view.
  let settled = 0;
  if (popup) addEventListener('resize', () => { clearTimeout(settled); settled = setTimeout(() => { if (innerHeight < root.offsetHeight) root.style.setProperty('--high', `${innerHeight}px`); }, 60); });
  light.addEventListener('change', paint);
  addEventListener('storage', paint);
  paint();
})();
