// Account list rules shared by the popup, dashboard, shortcuts and menus.
import { compareRoom, currentLimits, roomOf } from './limits.js';

export const usedAt = account => account.lastUsedAt || account.updatedAt || account.createdAt || 0;

export function sortAccounts(accounts, sort = 'recent', now = Date.now()) {
  const order = {
    recent: (a, b) => usedAt(b) - usedAt(a),
    room: (a, b) => compareRoom(a.usage, b.usage, now) || usedAt(b) - usedAt(a),
    name: (a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base', numeric: true }),
  }[sort] || (() => 0);
  return [...accounts].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || order(a, b));
}

export const canSwitchTo = account => account.status !== 'expired' && account.status !== 'signed-out';

// The account to move to when this one runs dry. Accounts without usage data
// are a guess, so they only win when nothing measured is available.
export function bestAccount(accounts, activeId, now = Date.now()) {
  const others = accounts.filter(account => account.id !== activeId && canSwitchTo(account));
  const measured = others.filter(account => roomOf(account.usage, now)).sort((a, b) => compareRoom(a.usage, b.usage, now) || usedAt(b) - usedAt(a));
  if (measured.length && roomOf(measured[0].usage, now).room > 0) return measured[0];
  return others.find(account => !roomOf(account.usage, now)) || measured[0] || null;
}

// Worth suggesting only when it is a real improvement.
export function betterAccount(accounts, activeId, now = Date.now()) {
  const active = accounts.find(account => account.id === activeId);
  const best = bestAccount(accounts, activeId, now);
  const there = best && roomOf(best.usage, now), here = active && roomOf(active.usage, now);
  if (!there || !here || there.room < 10 || here.room > 25 || there.room - here.room < 25) return null;
  return best;
}

export function searchAccounts(accounts, query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return accounts.filter(account => {
    const text = [account.label, account.email, account.name, account.org, account.plan?.name].filter(Boolean).join(' ').toLowerCase();
    return words.every(word => text.includes(word));
  });
}

export const isUsedUp = (account, now = Date.now()) => currentLimits(account.usage, now).some(item => !item.scoped && item.percent >= 100);

export function cleanLabel(value, fallback = 'Claude account') {
  const label = typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim() : '';
  return [...(label || fallback)].slice(0, 40).join('');
}
