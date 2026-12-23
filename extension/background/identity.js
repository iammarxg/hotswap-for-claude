// Who a session belongs to, and keeping saved cookies current. An account is
// only ever updated from a session that is proven to be its own.
import { cleanLabel } from '../core/accounts.js';
import { applySetCookies, cookieValue, isDeviceCookie, isId, ORG_COOKIE, SESSION_COOKIE, sessionOf } from '../core/cookies.js';
import { planOf } from '../core/plans.js';
import { fail } from './serial.js';
import { change } from './store.js';

export const orgOf = jar => { const value = cookieValue(jar, ORG_COOKIE); return isId(value) ? value : null; };
const text = (value, max) => typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;

export function identityOf(body, orgHint) {
  if (!isId(body?.uuid)) throw fail('Claude sent an answer HotSwap does not understand.', 'shape');
  const orgs = (Array.isArray(body.memberships) ? body.memberships : []).map(item => item?.organization).filter(org => isId(org?.uuid));
  const org = orgs.find(item => item.uuid === orgHint) || orgs.find(item => item.capabilities?.includes?.('chat')) || orgs[0] || null;
  return {
    accountId: body.uuid, email: text(body.email_address, 320), name: text(body.full_name, 80) || text(body.display_name, 80),
    // Personal organizations are named after the address, which says nothing new.
    orgId: org?.uuid || orgHint || null, orgName: org?.raven_type ? text(org.name, 80) : null, plan: planOf(org),
  };
}

export function bySession(profiles, jar, preferred) {
  const value = sessionOf(jar), org = orgOf(jar);
  const same = Object.values(profiles).filter(profile => value && sessionOf(profile.cookies) === value);
  // One sign-in can be saved twice, once per organization.
  return same.find(profile => org && (profile.orgId || orgOf(profile.cookies)) === org) || same.find(profile => profile.id === preferred) || same[0] || null;
}

export function byIdentity(profiles, identity) {
  const list = Object.values(profiles), mail = identity.email?.toLowerCase();
  return list.find(profile => profile.accountId === identity.accountId && profile.orgId === identity.orgId)
    || list.find(profile => profile.accountId === identity.accountId)
    || (mail && list.find(profile => !profile.accountId && profile.email?.toLowerCase() === mail)) || null;
}

function shareSession(profiles, id, oldValue, cookies) {
  const fresh = cookies.find(cookie => cookie.name === SESSION_COOKIE);
  if (!oldValue || !fresh || fresh.value === oldValue) return;
  for (const other of Object.values(profiles)) {
    if (other.id !== id && sessionOf(other.cookies) === oldValue) other.cookies = other.cookies.map(cookie => cookie.name === SESSION_COOKIE ? { ...fresh } : cookie);
  }
}

const about = identity => Object.fromEntries(Object.entries(identity).filter(([key, value]) => value !== null || key === 'orgName'));

// Puts the live cookies into the account they belong to. Edits a store draft.
export function keepLive(draft, id, live, identity, now = Date.now()) {
  const profile = draft.profiles[id];
  if (!profile) return;
  const cookies = live.filter(cookie => !isDeviceCookie(cookie)), before = sessionOf(profile.cookies);
  if (JSON.stringify(cookies) !== JSON.stringify(profile.cookies)) { profile.cookies = cookies; profile.updatedAt = now; }
  shareSession(draft.profiles, id, before, cookies);
  delete profile.signedOutAt;
  if (identity) Object.assign(profile, about(identity), { checkedAt: now });
}

function freeLabel(profiles, identity) {
  const used = new Set(Object.values(profiles).map(profile => profile.label.toLowerCase()));
  const wanted = [identity?.orgName, identity?.name, identity?.email].filter(Boolean).map(value => cleanLabel(value));
  const free = wanted.find(value => !used.has(value.toLowerCase()));
  if (free) return free;
  const base = wanted[0] || 'Claude account';
  for (let number = 2; ; number++) if (!used.has(`${base} ${number}`.toLowerCase())) return `${base} ${number}`;
}

export function addLive(draft, live, identity, label, now = Date.now()) {
  const id = crypto.randomUUID();
  draft.profiles[id] = {
    id, label: label ? cleanLabel(label) : freeLabel(draft.profiles, identity), email: null, ...(identity ? { ...about(identity), checkedAt: now } : {}),
    cookies: live.filter(cookie => !isDeviceCookie(cookie)), pinned: false, createdAt: now, updatedAt: now, lastUsedAt: now,
  };
  return id;
}

export const applyIdentity = (id, identity, now = Date.now()) => change(['profiles'], draft => {
  const profile = draft.profiles[id];
  if (!profile) return;
  if (profile.accountId && profile.accountId !== identity.accountId) return; // Not the same person: never mix them.
  Object.assign(profile, about(identity), { checkedAt: now });
  delete profile.signedOutAt;
});

// Cookies Claude renewed during an isolated read.
export const applyRenewed = (id, lines, url) => change(['profiles'], draft => {
  const profile = draft.profiles[id];
  if (!profile) return;
  const before = sessionOf(profile.cookies), { cookies, changed } = applySetCookies(profile.cookies, lines, url);
  // A reply that ends the session clears the cookie. Keep the old jar then, so
  // the account shows as signed out instead of losing its last known state.
  if (!changed || (before && !sessionOf(cookies))) return;
  Object.assign(profile, { cookies, updatedAt: Date.now() });
  shareSession(draft.profiles, id, before, cookies);
});

// session is the one Claude refused. An account that has a newer one by now, for
// example because somebody just signed in again, is fine.
export const markSignedOut = (id, session) => change(['profiles'], draft => {
  const profile = draft.profiles[id];
  if (profile && !profile.signedOutAt && sessionOf(profile.cookies) === session) profile.signedOutAt = Date.now();
});
