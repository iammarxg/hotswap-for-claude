// Passes usage from the page to HotSwap. The page is untrusted, so only two
// small windows with plain numbers get through.
(() => {
  const clean = item => item && typeof item === 'object' && Number.isFinite(item.percentage)
    ? { percentage: item.percentage, resetsAt: Number.isFinite(item.resetsAt) ? item.resetsAt : null } : null;
  const listen = event => {
    if (event.source !== window || event.origin !== window.location.origin || event.data?.type !== 'HotSwapUsage') return;
    // After an update this copy has lost its connection; a reload brings a new one.
    if (!chrome.runtime?.id) return window.removeEventListener('message', listen);
    const { orgId, windows } = event.data, session = clean(windows?.session), weekly = clean(windows?.weekly);
    if (typeof orgId !== 'string' || !/^[\w-]{1,100}$/.test(orgId) || (!session && !weekly)) return;
    chrome.runtime.sendMessage({ cmd: 'usage.stream', orgId, windows: { session, weekly } }).catch(() => {});
  };
  window.addEventListener('message', listen);
})();
