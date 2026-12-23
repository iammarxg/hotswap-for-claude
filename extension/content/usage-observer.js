// Runs inside claude.ai, next to Claude's own code. It reads one thing: the
// usage windows Claude sends along with an answer, which is the only source for
// free accounts. Nothing is blocked, changed or stored here.
(() => {
  const FLAG = '__hotSwapUsageObserverInstalled';
  if (window[FLAG]) return;
  Object.defineProperty(window, FLAG, { value: true });

  const ANSWER = /^\/api\/organizations\/([\w-]{1,100})\/.*completion$/;
  const NAMES = { session: ['5h', 'five_hour', 'session'], weekly: ['7d', 'seven_day', 'weekly_all', 'weekly'] };

  const pick = (source, names) => Array.isArray(source)
    ? source.find(item => names.includes(item?.kind) || names.includes(item?.window_type))
    : names.map(name => source?.[name]).find(item => item && typeof item === 'object');

  function read(item, full) {
    if (!item || typeof item !== 'object') return null;
    const used = full ? 100 : typeof item.utilization === 'number' ? item.utilization * 100 : typeof item.percent === 'number' ? item.percent : null;
    if (used === null || !Number.isFinite(used)) return null;
    const at = item.resets_at ?? item.resetsAt;
    // Claude sends seconds here, while everything else counts in milliseconds.
    const time = typeof at === 'number' ? (at < 1e11 ? at * 1000 : at) : typeof at === 'string' ? Date.parse(at) : NaN;
    return { percentage: Math.min(100, Math.max(0, Math.round(used * 10) / 10)), resetsAt: Number.isFinite(time) ? time : null };
  }

  function windowsOf(limit, refused) {
    const source = limit?.windows || limit;
    const items = Object.entries(NAMES).map(([key, names]) => [key, names, pick(source, names)]);
    const isFull = item => item?.status === 'exceeded_limit', named = limit?.representativeClaim || limit?.representative_claim;
    // A refused message says which window is full, or at least which one counts.
    const known = !refused || items.some(([, , item]) => isFull(item));
    const claimed = !known && items.some(([, names, item]) => item && names.includes(named));
    const result = Object.fromEntries(items.map(([key, names, item]) => [key, read(item, isFull(item) || (!known && (!claimed || names.includes(named))))]));
    return result.session || result.weekly ? result : null;
  }

  function tell(orgId, limit, refused) {
    const windows = windowsOf(limit, refused);
    if (windows) window.postMessage({ type: 'HotSwapUsage', orgId, windows }, window.location.origin);
  }

  async function readAnswer(response, orgId) {
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let rest = '';
    const take = event => {
      if (!event.includes('message_limit')) return;
      for (const line of event.split('\n')) {
        if (!line.startsWith('data:')) continue;
        try { const data = JSON.parse(line.slice(5)); if (data?.message_limit || data?.type === 'message_limit') tell(orgId, data.message_limit || data, false); } catch { /* not ours to judge */ }
      }
    };
    for (;;) {
      const { done, value } = await reader.read();
      rest += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const events = rest.split(/\r?\n\r?\n/);
      rest = done ? '' : events.pop();
      events.forEach(take);
      if (done) return;
    }
  }

  async function readRefusal(response, orgId) {
    const { error } = await response.json();
    let limit = error?.message_limit;
    if (!limit && typeof error?.message === 'string' && error.message.startsWith('{')) { const inner = JSON.parse(error.message); limit = inner?.message_limit || inner; }
    if (limit) tell(orgId, limit, true);
  }

  const original = window.fetch;
  window.fetch = async function (...args) {
    const response = await original.apply(this, args);
    try {
      const input = args[0], url = new URL(typeof input === 'string' ? input : input?.url || input?.href || '', window.location.origin);
      const orgId = url.hostname.endsWith('claude.ai') && ANSWER.exec(url.pathname)?.[1];
      if (orgId && response.ok && response.body && /event-stream/i.test(response.headers.get('content-type') || '')) readAnswer(response.clone(), orgId).catch(() => {});
      else if (orgId && response.status === 429) readRefusal(response.clone(), orgId).catch(() => {});
    } catch { /* Claude's own request must never notice this. */ }
    return response;
  };
})();
