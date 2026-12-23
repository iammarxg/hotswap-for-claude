// Decides which alerts are due. Pure: the caller passes what it knows and gets
// back a list. `seen` makes every alert fire once per window.
import { duration } from './format.js';
import { current, currentLimits, roomOf, DAY, HOUR, MINUTE } from './limits.js';

const WORTH_A_RESET = 80;
const words = { session: 'session', weekly: 'weekly' };
// Claude's reset times wobble by a second between answers.
const windowKey = (id, kind, item) => `${id}:${kind}:${item.key}:${item.resetsAt ? Math.round(item.resetsAt / (10 * MINUTE)) : 0}`;

// After a new reading of the account in use.
export function usageAlerts({ account, previous, usage, seen, threshold = 80, better = null, now = Date.now() }) {
  const alerts = [], marks = {};
  const before = new Map(currentLimits(previous, now).map(item => [item.key, item]));
  for (const item of currentLimits(usage, now)) {
    if (item.scoped || !item.resetsAt) continue;
    const name = words[item.key] || item.label.toLowerCase(), old = before.get(item.key);
    const resets = `It resets in ${duration(item.resetsAt - now)}.`;
    for (const [kind, level] of [['limit', 100], ['threshold', threshold]]) {
      const key = windowKey(account.id, kind, item);
      if (item.percent < level || seen[key] || marks[key]) continue;
      marks[key] = now;
      // Without an earlier reading this is old news, for example after an update.
      if (!old || old.percent >= level || (kind === 'threshold' && item.percent >= 100)) continue;
      alerts.push(kind === 'limit'
        ? { kind, accountId: account.id, account: account.label, window: item.key, percent: item.percent, resetsAt: item.resetsAt, switchTo: better?.id || null, title: `${account.label} reached its ${name} limit`, body: better ? `${resets} ${better.label} has ${Math.round(roomOf(better.usage, now)?.room ?? 0)}% left.` : resets }
        : { kind, accountId: account.id, account: account.label, window: item.key, percent: item.percent, resetsAt: item.resetsAt, switchTo: null, title: `${account.label} has used ${Math.round(item.percent)}% of its ${name} limit`, body: resets });
    }
  }
  return { alerts, marks };
}

// Windows that ended since the last look, for every account.
export function resetAlerts({ accounts, seen, now = Date.now() }) {
  const alerts = [], marks = {};
  for (const account of accounts) {
    const ended = (account.usage?.limits || []).filter(item => !item.scoped && item.resetsAt && item.resetsAt <= now && item.percent >= WORTH_A_RESET && !seen[windowKey(account.id, 'reset', item)]);
    if (!ended.length) continue;
    for (const item of ended) marks[windowKey(account.id, 'reset', item)] = now;
    const recent = ended.filter(item => now - item.resetsAt < 12 * HOUR);
    // A fresh session does not help while the weekly limit is used up.
    if (!recent.length || !(roomOf(account.usage, now)?.room > 0) || account.status === 'signed-out' || account.status === 'expired') continue;
    const names = recent.map(item => words[item.key] || item.label.toLowerCase()).join(' and ');
    alerts.push({ kind: 'reset', accountId: account.id, account: account.label, window: recent[0].key, percent: 0, resetsAt: null, switchTo: account.id, title: `${account.label} is ready again`, body: `Its ${names} limit has reset.` });
  }
  return { alerts, marks };
}

export function signInAlerts({ accounts, seen, now = Date.now() }) {
  const alerts = [], marks = {};
  for (const account of accounts) {
    const soon = account.status === 'soon', out = account.status === 'signed-out';
    if (!soon && !out) continue;
    const key = `${account.id}:signin:${out ? `out${account.signedOutAt || ''}` : Math.round((account.expiresAt || 0) / DAY)}`;
    if (seen[key]) continue;
    marks[key] = now;
    alerts.push({ kind: 'signin', accountId: account.id, account: account.label, window: null, percent: null, resetsAt: null, switchTo: null, title: `${account.label} needs a new sign-in`, body: out ? 'Claude ended its saved session. Open HotSwap to sign in again.' : `Its saved sign-in ends in ${duration(account.expiresAt - now)}. Switch to it once to renew it.` });
  }
  return { alerts, marks };
}

// The moment something next changes by itself.
export function nextReset(accounts, now = Date.now()) {
  const times = accounts.flatMap(account => (account.usage?.limits || []).filter(item => !item.scoped && item.resetsAt > now && item.percent > 0).map(item => item.resetsAt));
  return times.length ? Math.min(...times) : null;
}

export function pruneSeen(seen, now = Date.now()) {
  return Object.fromEntries(Object.entries(seen).filter(([, at]) => now - at < 40 * DAY));
}

export const isElapsed = (item, now = Date.now()) => current(item, now) !== item;
