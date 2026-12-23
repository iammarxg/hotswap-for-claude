// Claude usage windows. Pure functions: no browser access, so every rule here
// is unit tested. Percentages are "used", never "left".
export const MINUTE = 60000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
const SESSION_LENGTH = 5 * HOUR;
const WEEK_LENGTH = 7 * DAY;
const SAME_WINDOW = 15000;

const text = (value, max = 60) => typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;
const title = value => String(value).replace(/[_-]+/g, ' ').trim().replace(/^\w/, c => c.toUpperCase());
const slug = value => String(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// Claude mixes ISO strings, epoch seconds and epoch milliseconds.
export function toTime(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value < 1e11 ? Math.round(value * 1000) : Math.round(value);
  if (typeof value === 'string' && value) {
    const time = Date.parse(value);
    if (Number.isFinite(time)) return time;
  }
  return null;
}

export function toPercent(...values) {
  const value = values.find(item => typeof item === 'number' && Number.isFinite(item));
  return value === undefined ? null : Math.min(100, Math.max(0, Math.round(value * 10) / 10));
}

function limit(key, label, percent, resetsAt, extra = {}) {
  return { key, label, percent, resetsAt, ...extra };
}

function fromEntry(entry) {
  const percent = toPercent(entry?.percent_precise, entry?.percent, entry?.utilization_precise, entry?.utilization);
  if (percent === null || typeof entry.kind !== 'string') return null;
  const resetsAt = toTime(entry.resets_at);
  const extra = entry.is_active === true ? { binding: true } : {};
  if (entry.kind === 'session') return limit('session', 'Session', percent, resetsAt, extra);
  if (entry.kind === 'weekly_all') return limit('weekly', 'Weekly', percent, resetsAt, extra);
  const scope = text(entry.scope?.model?.display_name) || text(entry.scope?.display_name) || text(entry.scope?.name) || text(entry.display_name) || text(entry.group);
  if (entry.kind === 'weekly_scoped') return scope && limit(`weekly:${slug(scope)}`, `${scope} weekly`, percent, resetsAt, { ...extra, scoped: true });
  // New kinds appear without notice. Show them instead of dropping them.
  return limit(`other:${slug(entry.kind)}`, scope ? `${scope} ${title(entry.kind).toLowerCase()}` : title(entry.kind), percent, resetsAt, { ...extra, scoped: true });
}

function fromWindows(body) {
  const names = { five_hour: ['session', 'Session'], seven_day: ['weekly', 'Weekly'], seven_day_sonnet: ['weekly:sonnet', 'Sonnet weekly'], seven_day_opus: ['weekly:opus', 'Opus weekly'] };
  return Object.entries(names).flatMap(([field, [key, label]]) => {
    const percent = toPercent(body?.[field]?.utilization_precise, body?.[field]?.utilization);
    return percent === null ? [] : [limit(key, label, percent, toTime(body[field].resets_at), key.includes(':') ? { scoped: true } : {})];
  });
}

const money = (amount, exponent = 2) => typeof amount === 'number' && Number.isFinite(amount) ? amount / 10 ** (Number.isInteger(exponent) && exponent >= 0 && exponent <= 6 ? exponent : 2) : null;

function extraUsage(body) {
  const spend = body?.spend, extra = body?.extra_usage;
  if (spend && typeof spend === 'object' && (spend.enabled || spend.used)) {
    return { enabled: spend.enabled !== false, used: money(spend.used?.amount_minor, spend.used?.exponent), limit: money(spend.limit?.amount_minor, spend.limit?.exponent), currency: text(spend.used?.currency || spend.limit?.currency, 8) || 'USD', percent: toPercent(spend.percent) };
  }
  if (extra && typeof extra === 'object' && extra.is_enabled) {
    return { enabled: true, used: money(extra.used_credits, extra.decimal_places), limit: money(extra.monthly_limit, extra.decimal_places), currency: text(extra.currency, 8) || 'USD', percent: toPercent(extra.utilization) };
  }
  return null;
}

// GET /api/organizations/{org}/usage
export function parseUsage(body, now = Date.now()) {
  let limits = Array.isArray(body?.limits) ? body.limits.map(fromEntry).filter(Boolean) : [];
  if (!limits.length) limits = fromWindows(body);
  const seen = new Set();
  limits = limits.filter(item => !seen.has(item.key) && seen.add(item.key)).slice(0, 20);
  const rows = Array.isArray(body?.seven_day_breakdown?.rows) ? body.seven_day_breakdown.rows : [];
  const breakdown = rows.flatMap(row => {
    const percent = toPercent(row?.percent);
    return percent === null || !text(row.key) ? [] : [{ key: slug(row.key), label: text(row.display_name) || title(row.key), percent }];
  }).slice(0, 12);
  const runsOutAt = toTime(body?.pace?.runs_out_at);
  return { capturedAt: now, source: 'api', limits, breakdown, extra: extraUsage(body), pace: runsOutAt ? { runsOutAt } : null };
}

export const isEmptyUsage = usage => !usage?.limits?.length;

// Page messages are untrusted: accept only the two known windows and clamp them.
export function parseStreamUsage(windows, now = Date.now()) {
  const limits = [];
  for (const [key, label] of [['session', 'Session'], ['weekly', 'Weekly']]) {
    const item = windows?.[key];
    const percent = toPercent(item?.percentage);
    if (percent === null) continue;
    const resetsAt = toTime(item.resetsAt);
    if (resetsAt && (resetsAt < now - DAY || resetsAt > now + 32 * DAY)) continue;
    limits.push(limit(key, label, percent, resetsAt));
  }
  return limits.length ? { capturedAt: now, source: 'stream', limits, breakdown: [], extra: null, pace: null } : null;
}

// Inside one window usage only grows, so a lower rounded value is jitter.
export function mergeStreamUsage(previous, incoming) {
  if (!incoming) return previous || null;
  if (!previous) return incoming;
  const old = new Map(previous.limits.map(item => [item.key, item]));
  for (const item of incoming.limits) {
    const before = old.get(item.key);
    const same = before && Math.abs((before.resetsAt || 0) - (item.resetsAt || 0)) < SAME_WINDOW;
    old.set(item.key, same && item.percent < before.percent ? before : item);
  }
  return { ...incoming, limits: [...old.values()] };
}

// 1.x stored {session,weekly,sonnetWeekly,opusWeekly,fableWeekly} on the profile.
export function fromLegacyUsage(value) {
  if (!value || typeof value !== 'object' || !value.limits || typeof value.limits !== 'object') return null;
  const names = { session: ['session', 'Session'], weekly: ['weekly', 'Weekly'], sonnetWeekly: ['weekly:sonnet', 'Sonnet weekly'], opusWeekly: ['weekly:opus', 'Opus weekly'], fableWeekly: ['weekly:fable', 'Fable weekly'] };
  const limits = Object.entries(names).flatMap(([field, [key, label]]) => {
    const percent = toPercent(value.limits[field]?.percentage);
    return percent === null ? [] : [limit(key, label, percent, toTime(value.limits[field].resetsAt), key.includes(':') ? { scoped: true } : {})];
  });
  return limits.length ? { capturedAt: toTime(value.capturedAt) || 0, source: 'api', limits, breakdown: [], extra: null, pace: null } : null;
}

// A window whose reset time has passed is empty again, whatever was cached.
export function current(item, now = Date.now()) {
  return item?.resetsAt && item.resetsAt <= now ? { ...item, percent: 0, resetsAt: null, elapsed: true } : item;
}

export function currentLimits(usage, now = Date.now()) {
  return (usage?.limits || []).map(item => current(item, now));
}

export const findLimit = (usage, key, now = Date.now()) => current(usage?.limits?.find(item => item.key === key), now) || null;

// Room is what is left before Claude stops answering: the tighter of the
// session and weekly windows. Model-scoped windows only block one model.
export function roomOf(usage, now = Date.now()) {
  const blocking = currentLimits(usage, now).filter(item => !item.scoped);
  if (!blocking.length) return null;
  const room = 100 - Math.max(...blocking.map(item => item.percent));
  const full = blocking.filter(item => item.percent >= 100 && item.resetsAt);
  return { room: Math.max(0, Math.round(room * 10) / 10), availableAt: room <= 0 && full.length ? Math.max(...full.map(item => item.resetsAt)) : null };
}

// Most room first; when everything is used up, the one that frees up soonest.
export function compareRoom(a, b, now = Date.now()) {
  const left = roomOf(a, now), right = roomOf(b, now);
  if (!left || !right) return left ? -1 : right ? 1 : 0;
  if (left.room !== right.room) return right.room - left.room;
  return (left.availableAt || 0) - (right.availableAt || 0);
}

// Will this window last until it resets at the current rate? Claude's own
// estimate wins; otherwise use recent samples, then the average so far.
export function forecast(usage, key = 'session', { samples = [], now = Date.now() } = {}) {
  const item = findLimit(usage, key, now);
  if (!item || !item.resetsAt) return item ? { state: 'idle' } : null;
  if (item.percent >= 100) return { state: 'full', at: item.resetsAt };
  if (item.percent <= 0) return { state: 'idle' };
  const claimed = usage.pace?.runsOutAt;
  if (item.binding && claimed && claimed > now && claimed < item.resetsAt) return { state: 'short', at: claimed };
  const start = item.resetsAt - (key === 'session' ? SESSION_LENGTH : WEEK_LENGTH);
  let elapsed = now - start, used = item.percent;
  const span = key === 'session' ? 75 * MINUTE : DAY;
  const recent = samples.filter(sample => sample.key === key && sample.at >= Math.max(start, now - span) && sample.at <= now && sample.percent <= item.percent);
  const first = recent[0];
  if (first && now - first.at >= span / 5) { elapsed = now - first.at; used = item.percent - first.percent; }
  if (elapsed < (key === 'session' ? 10 * MINUTE : 6 * HOUR) || item.percent < 3) return { state: 'early' };
  if (used <= 0) return { state: 'lasts', projected: item.percent };
  const perMs = used / elapsed;
  const runsOut = now + (100 - item.percent) / perMs;
  if (runsOut < item.resetsAt) return { state: 'short', at: Math.round(runsOut) };
  return { state: 'lasts', projected: Math.round(item.percent + perMs * (item.resetsAt - now)) };
}
