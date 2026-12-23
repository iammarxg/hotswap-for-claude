// Saving, switching and managing accounts.
import { bestAccount, cleanLabel } from '../core/accounts.js';
import { sessionOf, signInState } from '../core/cookies.js';
import { isRunning } from '../export/status.js';
import { paintBadge } from './badge.js';
import { claude } from './claude.js';
import { currentTab, exportsJobs } from './exports.js';
import { addLive, byIdentity, bySession, identityOf, keepLive, orgOf } from './identity.js';
import { clearJar, liveJar, useJar } from './jar.js';
import { ALARM } from './schedule.js';
import { fail, serial } from './serial.js';
import { buildView, change, read, session, settings } from './store.js';
import { refresh, refreshOne } from './usage.js';

const SITE = 'https://claude.ai';
// REMOVED is what pages may show of UNDO, which holds the account itself.
const LOGIN = 'pendingLogin', UNDO = 'undo', REMOVED = 'removed', SKIP = 'skipAutoSave';
const inOrder = work => serial('session', work);
const soon = promise => { promise.catch(() => {}); };

// Whose session is in the browser: a saved account, an unsaved one, nobody, or
// "unknown" when Claude could not be asked. Unknown never changes anything.
async function whoIsLive(live) {
  if (!sessionOf(live)) return { state: 'signed-out' };
  const { profiles, activeProfileId } = await read('profiles', 'activeProfileId');
  const known = bySession(profiles, live, activeProfileId);
  if (known) return { state: 'saved', id: known.id };
  let identity;
  try { identity = identityOf(await claude.account({ cookies: live }), orgOf(live)); } catch (error) {
    return error.code === 'signed-out' ? { state: 'signed-out' } : { state: 'unknown', reason: error.message };
  }
  const match = byIdentity(profiles, identity);
  return match ? { state: 'saved', id: match.id, identity } : { state: 'unsaved', identity };
}

const liveOf = who => who.state === 'unsaved' ? { state: 'unsaved', email: who.identity?.email || null, name: who.identity?.name || null, plan: who.identity?.plan || null } : { state: who.state };

// Brings the saved data in line with the browser: renewed cookies, a manual
// sign-in as someone else, or a sign-out.
export function reconcile() {
  return inOrder(async () => {
    const live = await liveJar(), who = await whoIsLive(live);
    if (who.state === 'unknown') return { state: 'unknown' };
    const [login, skip, { autoSave }] = await Promise.all([session.get(LOGIN), session.get(SKIP), settings()]);
    // Do not bring back an account that was removed a moment ago.
    const keep = login || (autoSave && (!skip || skip !== who.identity?.accountId));
    const result = await change(['profiles', 'activeProfileId', 'live'], draft => {
      const before = draft.activeProfileId, now = Date.now();
      let id = who.id || null, added = false;
      if (who.state === 'unsaved' && keep) { id = addLive(draft, live, who.identity, null, now); added = true; } else if (id) keepLive(draft, id, live, who.identity, now);
      if (id && id !== before) draft.profiles[id].lastUsedAt = now;
      draft.activeProfileId = id;
      draft.live = id ? { state: 'saved' } : liveOf(who);
      return { state: draft.live.state, id, added, left: before && before !== id ? before : null, label: draft.profiles[id]?.label };
    });
    if (login && result.id) { await session.remove(LOGIN); result.signedIn = true; }
    if (result.id && (result.added || result.left || login)) soon(refreshOne(result.id));
    // The session disappeared from the browser. If Claude ended it, say so now
    // instead of at the next switch.
    if (result.state === 'signed-out' && result.left) soon(refreshOne(result.left));
    await paintBadge();
    return result;
  });
}

async function claudeTabs() {
  return chrome.tabs.query({ url: `${SITE}/*` });
}

const pathOf = tab => { try { return new URL(tab.url).pathname; } catch { return '/'; } };
// Pages like a chat belong to one account and only show an error in another.
const isOwned = path => !/^\/(share|public)\//.test(path) && (/^\/(chat|project|task|session)\/./.test(path) || /[0-9a-f]{8}-[0-9a-f]{4}-/i.test(path));

// Moves the open Claude tabs to the new account. `open` is one page the user
// asked for; `last` is where this account was left.
async function showAccount(mode, { open = null, last = null } = {}) {
  const [tabs, here] = await Promise.all([claudeTabs(), currentTab()]);
  const recent = [...tabs].sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0];
  const front = tabs.find(tab => tab.id === here?.id) || (last && !open ? recent : null), path = open || last;
  if (!tabs.length || (open && !front)) await chrome.tabs.create({ url: SITE + (path || '/new') });
  const move = tab => {
    const url = path && tab === front ? SITE + path : mode === 'new' || (mode !== 'reload' && isOwned(pathOf(tab))) ? `${SITE}/new` : null;
    return (url ? chrome.tabs.update(tab.id, { url }) : chrome.tabs.reload(tab.id)).catch(() => {});
  };
  await Promise.all(tabs.filter(tab => tab.active || tab === front).map(move));
  // Hidden tabs follow one by one, so a switch does not load ten pages at once.
  (async () => { for (const tab of tabs) if (!tab.active && tab !== front && !tab.discarded) { await move(tab); await new Promise(resolve => setTimeout(resolve, 400)); } })();
}

// Opens a claude.ai page in the tab at hand, or in a new one.
export async function openPath(path) {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true, url: `${SITE}/*` });
  return tab ? chrome.tabs.update(tab.id, { url: SITE + path, active: true }) : chrome.tabs.create({ url: SITE + path });
}

async function whereAmI() {
  const tabs = (await claudeTabs()).sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
  const path = pathOf(tabs.find(tab => tab.active) || tabs[0] || {});
  return /^\/(chat|project)\/[\w-]+$/.test(path) ? path : null;
}

async function guard(stopExport) {
  await exportsJobs.recover();
  if (!isRunning(await exportsJobs.load())) return;
  if (!stopExport) throw fail('A chat export is still running. Switching now stops it.', 'export-running');
  await exportsJobs.cancel();
}

// Before the live session is replaced it has to be safe: saved, or knowingly
// given up.
function settle(who, { force, saveUnsaved }) {
  if (who.state === 'unsaved' && !saveUnsaved && !force) throw fail(`${who.identity?.email || 'The current account'} is not saved yet.`, 'unsaved', { who: liveOf(who) });
  if (who.state === 'unknown' && !force) throw fail(`HotSwap could not check which account is signed in. ${who.reason || ''}`.trim(), 'unverified');
}

// Each question has its own answer: stopExport ends a running export, force gives
// up a session that is not saved. path opens one page of the account instead of
// the configured landing page.
export async function switchTo(id, { force = false, saveUnsaved = false, stopExport = false, path = null } = {}) {
  const result = await inOrder(async () => {
    await guard(stopExport);
    const [{ profiles }, live, lastPath] = await Promise.all([read('profiles'), liveJar(), whereAmI()]);
    const target = profiles[id];
    if (!target) throw fail('This account is no longer saved.', 'missing');
    if (target.signedOutAt || signInState(target.cookies).state === 'expired') throw fail(`${target.label} was signed out. Sign in to it again.`, 'signed-out', { id });
    const who = await whoIsLive(live);
    if (who.id === id) {
      await change(['profiles', 'activeProfileId', 'live'], draft => { keepLive(draft, id, live, who.identity); draft.activeProfileId = id; draft.live = { state: 'saved' }; });
      await session.remove(LOGIN);
      return { id, label: target.label, already: true };
    }
    settle(who, { force, saveUnsaved });
    // Saved first, swapped second: whatever happens in between, no sign-in is lost.
    const now = Date.now();
    const saved = await change(['profiles', 'activeProfileId', 'live'], draft => {
      const from = who.id || (who.state === 'unsaved' && saveUnsaved ? addLive(draft, live, who.identity, null, now) : null);
      if (!from) return null;
      if (who.id) keepLive(draft, from, live, who.identity, now);
      if (lastPath && draft.profiles[from]) draft.profiles[from].lastPath = lastPath;
      Object.assign(draft, { activeProfileId: from, live: { state: 'saved' } });
      return who.id ? null : draft.profiles[from].label;
    });
    const failed = await useJar(live, target.cookies);
    // Going back to a saved account ends a sign-in that was never finished.
    await session.remove(LOGIN);
    await change(['profiles', 'activeProfileId', 'live'], draft => {
      const profile = draft.profiles[id];
      if (profile) profile.lastUsedAt = now;
      Object.assign(draft, { activeProfileId: profile ? id : null, live: profile ? { state: 'saved' } : { state: 'unsaved', email: target.email || null, name: target.name || null, plan: target.plan || null } });
    });
    return { id, label: target.label, failed: failed.length, saved, lastPath: target.lastPath || null };
  });
  const { afterSwitch } = await settings();
  if (!result.already) await showAccount(afterSwitch, { open: path, last: afterSwitch === 'last' ? result.lastPath : null });
  else if (path || !(await claudeTabs()).length) await openPath(path || '/new');
  soon(paintBadge());
  // Claude may have ended this session in the meantime. This finds out.
  soon(refreshOne(id));
  return result;
}

// Clears the browser's own cookies, never the session on the server, and opens
// the sign-in page. The account is saved as soon as the sign-in is done.
export async function signIn({ force = false, saveUnsaved = false, stopExport = false, id = null } = {}) {
  return inOrder(async () => {
    await guard(stopExport);
    const live = await liveJar(), who = await whoIsLive(live);
    settle(who, { force, saveUnsaved });
    await change(['profiles', 'activeProfileId', 'live'], draft => {
      if (who.id) keepLive(draft, who.id, live, who.identity);
      else if (who.state === 'unsaved' && saveUnsaved) addLive(draft, live, who.identity, null);
      Object.assign(draft, { activeProfileId: null, live: { state: 'signed-out' } });
    });
    await session.set(LOGIN, { at: Date.now(), id });
    await clearJar();
    const tabs = await claudeTabs(), tab = tabs.find(item => item.active) || tabs[0];
    if (tab) await chrome.tabs.update(tab.id, { url: `${SITE}/login`, active: true }); else await chrome.tabs.create({ url: `${SITE}/login` });
    await paintBadge();
  });
}

export function saveCurrent(label) {
  return inOrder(async () => {
    const live = await liveJar();
    if (!sessionOf(live)) throw fail('Nobody is signed in to Claude in this browser. Sign in first.', 'signed-out');
    const who = await whoIsLive(live);
    if (who.state === 'signed-out') throw fail('Claude has ended this session. Sign in again, then save it.', 'signed-out');
    const result = await change(['profiles', 'activeProfileId', 'live'], draft => {
      const id = who.id || addLive(draft, live, who.identity, label);
      if (who.id) { keepLive(draft, id, live, who.identity); if (label) draft.profiles[id].label = cleanLabel(label); }
      Object.assign(draft, { activeProfileId: id, live: { state: 'saved' } });
      draft.profiles[id].lastUsedAt = Date.now();
      return { id, label: draft.profiles[id].label, added: !who.id };
    });
    soon(refreshOne(result.id));
    return result;
  });
}

const edit = (id, work) => change(['profiles'], draft => {
  if (!draft.profiles[id]) throw fail('This account is no longer saved.', 'missing');
  return work(draft.profiles[id]);
});

export const rename = (id, label) => edit(id, profile => { profile.label = cleanLabel(label, profile.label); return profile.label; });
export const pin = (id, pinned) => edit(id, profile => { profile.pinned = !!pinned; });

export async function remove(id) {
  const removed = await change(['profiles', 'usage', 'activeProfileId', 'live'], draft => {
    const profile = draft.profiles[id];
    if (!profile) throw fail('This account is no longer saved.', 'missing');
    const result = { profile, usage: draft.usage[id] || null, active: draft.activeProfileId === id };
    delete draft.profiles[id];
    delete draft.usage[id];
    if (result.active) { draft.activeProfileId = null; draft.live = { state: 'unsaved', email: profile.email || null, name: profile.name || null, plan: profile.plan || null }; }
    return result;
  });
  // Memory only, and only for a minute: that is how long Undo works.
  const at = Date.now();
  await Promise.all([session.set(UNDO, { ...removed, at }), session.set(REMOVED, { label: removed.profile.label, at }), session.set(SKIP, removed.profile.accountId || null), chrome.alarms.create(ALARM.forget, { delayInMinutes: 1 })]);
  await paintBadge();
  return { label: removed.profile.label };
}

// The time for Undo is over, or somebody said no.
export const forget = () => Promise.all([session.remove(UNDO), session.remove(REMOVED), chrome.alarms.clear(ALARM.forget)]);

export async function undoRemove() {
  const undo = await session.get(UNDO);
  if (!undo) throw fail('There is nothing to undo any more.', 'missing');
  await change(['profiles', 'usage', 'activeProfileId', 'live'], draft => {
    draft.profiles[undo.profile.id] = undo.profile;
    if (undo.usage) draft.usage[undo.profile.id] = undo.usage;
    if (undo.active && !draft.activeProfileId) { draft.activeProfileId = undo.profile.id; draft.live = { state: 'saved' }; }
  });
  await forget();
  await paintBadge();
  return { label: undo.profile.label };
}

export async function view() {
  return buildView(await read('profiles', 'activeProfileId', 'usage', 'live'));
}

// Shortcuts and menus cannot ask questions, so an unsaved account is saved
// first instead of being lost.
export async function step(direction) {
  const { accounts, activeId } = await view();
  // A fixed order: "recent" would jump back and forth between two accounts.
  const list = accounts.filter(account => account.status !== 'signed-out' && account.status !== 'expired').sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.createdAt - b.createdAt);
  if (!list.length) throw fail('No saved account to switch to yet.', 'none');
  const at = list.findIndex(account => account.id === activeId);
  return switchTo(list[at < 0 ? (direction > 0 ? 0 : list.length - 1) : (at + direction + list.length) % list.length].id, { saveUnsaved: true });
}

export async function switchToBest() {
  // Fresh numbers help, but a shortcut should not wait for them.
  await Promise.race([refresh({ maxAge: 15 * 60000 }), new Promise(resolve => setTimeout(resolve, 1200))]);
  const { accounts, activeId } = await view(), best = bestAccount(accounts, activeId);
  if (!best) throw fail('No other saved account to switch to yet.', 'none');
  return switchTo(best.id, { saveUnsaved: true });
}

// Uses every saved session once, so none of them runs out from disuse.
export async function keepAlive() {
  const { profiles, activeProfileId } = await read('profiles', 'activeProfileId');
  const result = await refresh({ ids: Object.keys(profiles).filter(id => id !== activeProfileId) });
  await change(['meta'], draft => { draft.meta.keepAliveAt = Date.now(); });
  return result;
}
