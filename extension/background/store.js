// All saved data goes through here. Writes run one after another, so two
// actions can never overwrite each other's result. Pages do not ask the worker
// for data: they read `view`, a copy without cookies that is written in the same
// step as the data it describes, and follow storage.onChanged.
import { cookieValue, ORG_COOKIE, signInState } from '../core/cookies.js';
import { fromLegacyUsage, parseStreamUsage } from '../core/limits.js';
import { planFromLegacy } from '../core/plans.js';
import { cleanSettings, LEGACY_SETTING_KEYS, settingsFromLegacy } from '../core/settings.js';
import { fail, serial } from './serial.js';

export const SCHEMA = 2;
const EMPTY = { profiles: {}, activeProfileId: null, usage: {}, live: null, seen: {}, connections: [], channels: [], lastExport: null, meta: {} };
const LEGACY_KEYS = [...LEGACY_SETTING_KEYS, 'hotswap_sse_usage', 'resetNotificationsSeen', 'lastAutoRefreshAt', 'lastSuccessfulExport', 'hotswapExportJobV2'];
const SHOWN = ['profiles', 'activeProfileId', 'usage', 'live'];

const withDefaults = (keys, stored) => Object.fromEntries(keys.map(key => [key, key === 'settings' ? cleanSettings(stored[key]) : stored[key] ?? structuredClone(EMPTY[key])]));

export function buildView({ profiles, activeProfileId, usage, live }, now = Date.now()) {
  return {
    v: SCHEMA, at: now, activeId: profiles[activeProfileId] ? activeProfileId : null, live,
    accounts: Object.values(profiles).map(profile => {
      const signIn = signInState(profile.cookies, now);
      return {
        id: profile.id, label: profile.label, email: profile.email || null, name: profile.name || null, org: profile.orgName || null, plan: profile.plan || null, pinned: !!profile.pinned,
        createdAt: profile.createdAt || 0, updatedAt: profile.updatedAt || 0, lastUsedAt: profile.lastUsedAt || null,
        status: profile.signedOutAt ? 'signed-out' : signIn.state, expiresAt: signIn.expiresAt || null, signedOutAt: profile.signedOutAt || null, usage: usage[profile.id] || null,
      };
    }),
  };
}

// 1.x kept usage inside each account and every option under its own key.
export function migrate(stored, now = Date.now()) {
  const profiles = {}, usage = {};
  for (const [id, old] of Object.entries(stored.profiles || {})) {
    if (!old || !Array.isArray(old.cookies)) continue;
    const { usage: oldUsage, color, lastRefreshedAt, ...profile } = old;
    const org = cookieValue(old.cookies, ORG_COOKIE);
    profiles[id] = { ...profile, id, label: String(old.label || 'Claude account'), lastUsedAt: old.updatedAt || old.createdAt || null, plan: planFromLegacy(oldUsage?.subscriptionTier) };
    const found = fromLegacyUsage(oldUsage) || parseStreamUsage(stored.hotswap_sse_usage?.[org], now);
    if (found) usage[id] = found;
  }
  const had = Object.keys(profiles).length > 0 || LEGACY_KEYS.some(key => stored[key] !== undefined);
  return {
    profiles, usage, activeProfileId: profiles[stored.activeProfileId] ? stored.activeProfileId : null, live: null,
    settings: settingsFromLegacy(stored),
    meta: { schema: SCHEMA, installedAt: now, keepAliveAt: stored.lastAutoRefreshAt || null, ...(had ? { news: '2.0.0', started: now } : {}) },
  };
}

let ready = null;
function open() {
  return ready ||= (async () => {
    // Content scripts have no business reading saved accounts.
    try { await chrome.storage.local.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' }); } catch { /* not supported here */ }
    const { meta } = await chrome.storage.local.get('meta');
    if (meta?.schema >= SCHEMA) return;
    const next = migrate(await chrome.storage.local.get(['profiles', 'activeProfileId', ...LEGACY_KEYS]));
    // The new data is saved in one write before anything old is removed.
    await chrome.storage.local.set({ ...next, view: buildView(next) });
    await chrome.storage.local.remove(LEGACY_KEYS);
  })().catch(error => { ready = null; throw error; });
}

export async function read(...keys) {
  await open();
  return withDefaults(keys, await chrome.storage.local.get(keys));
}

// change(keys, draft => result): edits a copy, then saves what is different.
export function change(keys, edit) {
  return serial('store', async () => {
    await open();
    const shown = keys.some(key => SHOWN.includes(key));
    const all = shown ? [...new Set([...keys, ...SHOWN])] : keys;
    const draft = withDefaults(all, await chrome.storage.local.get(all));
    const before = new Map(keys.map(key => [key, JSON.stringify(draft[key])]));
    const result = await edit(draft);
    const patch = Object.fromEntries(keys.filter(key => JSON.stringify(draft[key]) !== before.get(key)).map(key => [key, draft[key]]));
    if (!Object.keys(patch).length) return result;
    if (shown) patch.view = buildView(draft);
    try { await chrome.storage.local.set(patch); } catch (error) { throw fail(/quota/i.test(error?.message) ? 'The browser has no space left for HotSwap.' : 'HotSwap could not save this change.', 'storage'); }
    return result;
  });
}

export const settings = async () => (await read('settings')).settings;

// Small temporary values: gone when the browser closes, never written to disk.
export const session = {
  get: async key => (await chrome.storage.session.get(key))[key] ?? null,
  set: (key, value) => chrome.storage.session.set({ [key]: value }),
  remove: key => chrome.storage.session.remove(key),
};
