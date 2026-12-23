// Reads usage for any saved account and keeps the forecast, history, badge and
// alerts in step with it.
import { isId } from '../core/cookies.js';
import { DAY, forecast, isEmptyUsage, mergeStreamUsage, parseStreamUsage, parseUsage } from '../core/limits.js';
import { withAccess } from './access.js';
import { paintBadge } from './badge.js';
import { claude } from './claude.js';
import * as history from './history.js';
import { orgOf } from './identity.js';
import { afterReading } from './notify.js';
import { planResets } from './schedule.js';
import { change, read } from './store.js';

const running = new Map();

async function forecasts(id, usage, now) {
  const result = {};
  for (const key of ['session', 'weekly']) {
    if (!usage.limits.some(item => item.key === key)) continue;
    let samples = [];
    try { samples = await history.samples(id, key, now - 2 * DAY); } catch { /* a forecast works without history */ }
    result[key] = forecast(usage, key, { samples, now });
  }
  return result;
}

async function save(id, make) {
  const now = Date.now();
  const { usage: { [id]: previous = null } } = await read('usage');
  const next = make(previous, now);
  if (!next) return previous;
  try { await history.record(id, next, now); } catch { /* history is optional */ }
  const usage = { ...next, forecast: await forecasts(id, next, now) };
  await change(['usage'], draft => { draft.usage[id] = usage; });
  await Promise.allSettled([paintBadge(), planResets(), afterReading(id, previous)]);
  return usage;
}

async function readUsage(id) {
  const body = await withAccess(id, ({ profile, org }) => claude.usage(profile, org));
  // Free accounts get no numbers here. Keep what Claude sent with its answers.
  return save(id, (previous, now) => {
    const next = parseUsage(body, now);
    return isEmptyUsage(next) && previous?.source === 'stream' ? null : next;
  });
}

// One read per account at a time; a second request joins the first.
export function refreshOne(id) {
  if (!running.has(id)) running.set(id, readUsage(id).finally(() => running.delete(id)));
  return running.get(id);
}

export async function refresh({ ids = null, maxAge = 0 } = {}) {
  const { profiles, usage } = await read('profiles', 'usage'), now = Date.now();
  // An account from 1.x or a backup was never looked up: do that at once.
  const fresh = id => maxAge && profiles[id].checkedAt && now - (usage[id]?.capturedAt || 0) < maxAge;
  // A session Claude has refused is only tried again when somebody asks for new
  // numbers, or to keep it alive. That it is still refused is no news then.
  const queue = (ids || Object.keys(profiles)).filter(id => profiles[id] && !(maxAge && profiles[id].signedOutAt) && !fresh(id));
  const old = (id, error) => error.code === 'signed-out' && profiles[id].signedOutAt && ids?.length !== 1;
  const result = { refreshed: 0, failed: [] };
  const work = async () => {
    for (let id; (id = queue.shift());) {
      try { await refreshOne(id); result.refreshed++; } catch (error) { if (!old(id, error)) result.failed.push({ id, code: error.code || 'error', message: error.message }); }
    }
  };
  await Promise.all([work(), work(), work()]);
  return result;
}

// Free plans: Claude puts usage into its answers, and the page passes it on.
export async function fromStream(orgId, windows) {
  if (!isId(orgId)) return;
  const { profiles, activeProfileId } = await read('profiles', 'activeProfileId'), profile = profiles[activeProfileId];
  if (!profile || (profile.orgId || orgOf(profile.cookies)) !== orgId) return;
  await save(profile.id, (previous, now) => {
    const incoming = parseStreamUsage(windows, now);
    if (!incoming || previous?.source !== 'api' || !previous.limits.length) return mergeStreamUsage(previous, incoming);
    // Paid plans have a fuller source. The answer only updates its two windows.
    const fresh = mergeStreamUsage({ ...previous, limits: previous.limits.filter(item => incoming.limits.some(found => found.key === item.key)) }, incoming);
    const byKey = new Map(fresh.limits.map(item => [item.key, item]));
    return { ...previous, capturedAt: now, limits: previous.limits.map(item => byKey.has(item.key) ? { ...item, ...byKey.get(item.key), label: item.label } : item) };
  });
}

// A finished answer changed the numbers. Several in a row need one read.
let timer = null;
export function afterReply() {
  clearTimeout(timer);
  timer = setTimeout(async () => {
    const { activeProfileId, usage } = await read('activeProfileId', 'usage'), known = usage[activeProfileId];
    // A free account just got its numbers with the answer itself.
    if (activeProfileId && !(known?.source === 'stream' && Date.now() - known.capturedAt < 60000)) refreshOne(activeProfileId).catch(() => {});
  }, 1500);
}
