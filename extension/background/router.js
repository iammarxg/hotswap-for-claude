// The only door into the worker. Every command names the pages that may call it,
// and a caller is known by its address, which a page cannot fake.
import { patchSettings } from '../core/settings.js';
import * as accounts from './accounts.js';
import * as ai from './ai.js';
import { paintBadge } from './badge.js';
import * as backup from './backup.js';
import * as channels from './channels.js';
import * as chats from './chats.js';
import { openDashboard } from './commands.js';
import { diagnostics } from './diagnostics.js';
import { currentTab, exportsJobs } from './exports.js';
import * as history from './history.js';
import { applyPill, pillMove, pillState, pillSwitch } from './pill.js';
import { planAll } from './schedule.js';
import { fail } from './serial.js';
import { change, read } from './store.js';
import { fromStream, refresh } from './usage.js';

const POPUP = 'popup', DASHBOARD = 'dashboard', RUNNER = 'runner', CLAUDE = 'claude';
const PAGES = new Map([['popup.html', POPUP], ['dashboard.html', DASHBOARD], ['export-runner.html', RUNNER]].map(([file, name]) => [chrome.runtime.getURL(file), name]));
const UI = [POPUP, DASHBOARD];

function callerOf(sender) {
  if (sender.id !== chrome.runtime.id || !sender.url) return null;
  const { protocol, host, pathname } = new URL(sender.url), page = PAGES.get(`${protocol}//${host}${pathname}`);
  return page || (protocol === 'https:' && host === 'claude.ai' && sender.tab && sender.frameId === 0 ? CLAUDE : null);
}

// What a person agreed to before the browser changes accounts.
const answered = ({ force, saveUnsaved, stopExport }) => ({ force: force === true, saveUnsaved: saveUnsaved === true, stopExport: stopExport === true });

async function patch({ patch: wanted }) {
  await change(['settings'], draft => { draft.settings = patchSettings(draft.settings, wanted); });
  const { settings } = await read('settings'), touched = (...keys) => keys.some(key => key in wanted);
  if (touched('keepAlive', 'keepAliveHours', 'pollMinutes')) await planAll();
  if (touched('badge')) await paintBadge();
  if (touched('pagePill')) await applyPill(settings.pagePill);
  return settings;
}

// A page that opens wants the truth: is somebody else signed in by now, and are
// the numbers still fresh?
async function opened({ maxAge = 60000 }) {
  const { state, id } = await accounts.reconcile();
  const age = Number.isFinite(maxAge) ? Math.max(0, maxAge) : 60000;
  if (id) await refresh({ ids: [id], maxAge: age });
  await refresh({ maxAge: Math.max(age, 10 * 60000) });
  return { state };
}

async function showExport() {
  const { lastExport } = await read('lastExport');
  if (lastExport?.downloadId == null) throw fail('There is no saved export yet.', 'missing');
  const [item] = await chrome.downloads.search({ id: lastExport.downloadId });
  if (!item || item.exists === false) throw fail('This file was moved or deleted.', 'missing');
  await chrome.downloads.show(lastExport.downloadId);
}

const COMMANDS = {
  'app.opened': [UI, opened],
  'app.dashboard': [UI, async ({ page }) => { await openDashboard(page); }],
  'app.dismiss': [UI, ({ what }) => what === 'removed' ? accounts.forget() : change(['meta'], draft => { if (what === 'news') delete draft.meta.news; if (what === 'backup') draft.meta.backupLater = Date.now(); if (what === 'start') draft.meta.started = Date.now(); })],
  'app.diagnostics': [UI, diagnostics],
  'settings.patch': [UI, patch],

  'accounts.refresh': [UI, ({ ids, maxAge }) => refresh({ ids: Array.isArray(ids) ? ids : null, maxAge: Number.isFinite(maxAge) ? maxAge : 0 })],
  'accounts.switch': [UI, ({ id, path, ...answers }) => accounts.switchTo(id, { ...answered(answers), path: path === '/new' ? path : null })],
  'accounts.signIn': [UI, ({ id, ...answers }) => accounts.signIn({ ...answered(answers), id: id || null })],
  'accounts.save': [UI, ({ label }) => accounts.saveCurrent(label)],
  'accounts.rename': [UI, ({ id, label }) => accounts.rename(id, label)],
  'accounts.pin': [UI, ({ id, pinned }) => accounts.pin(id, pinned)],
  'accounts.remove': [UI, ({ id }) => accounts.remove(id)],
  'accounts.undo': [UI, () => accounts.undoRemove()],

  'export.start': [UI, async ({ format, includeFiles }) => { const { id } = await exportsJobs.start({ tab: await currentTab(), format, includeFiles }); return { id }; }],
  'export.cancel': [[...UI, RUNNER], () => exportsJobs.cancel()],
  'export.show': [UI, showExport],
  ...Object.fromEntries(Object.entries(exportsJobs.runner).map(([name, run]) => [`export.${name}`, [[RUNNER], (args, sender) => run(args, sender.tab?.id)]])),

  'chat.copy': [UI, () => ai.copyChat()],
  'handoff.start': [UI, args => ai.startHandoff(args)],
  'handoff.stop': [UI, () => ai.stopHandoff()],
  'handoff.clear': [UI, () => ai.clearHandoff()],
  'handoff.continue': [UI, ({ id, text, ...answers }) => ai.continueWith({ ...answered(answers), id, text })],

  'ai.connect': [UI, args => ai.connect(args)],
  'ai.models': [UI, args => ai.modelsOf(args)],
  'ai.update': [UI, args => ai.updateConnection(args)],
  'ai.disconnect': [UI, args => ai.disconnect(args)],

  'channels.add': [[DASHBOARD], args => channels.addChannel(args)],
  'channels.update': [[DASHBOARD], args => channels.updateChannel(args)],
  'channels.remove': [[DASHBOARD], args => channels.removeChannel(args)],
  'channels.test': [[DASHBOARD], args => channels.testChannel(args)],

  'chats.list': [[DASHBOARD], args => chats.listChats(args)],
  'chats.search': [[DASHBOARD], args => chats.searchChats(args)],
  'chats.read': [[DASHBOARD], args => chats.readChat(args)],
  'chats.open': [[DASHBOARD], ({ id, chat, ...answers }) => chats.openChat({ ...answered(answers), id, chat })],
  'history.clear': [[DASHBOARD], () => history.clear()],

  // Backups hold sign-ins, so only the popup itself gets to them.
  'backup.export': [[POPUP], args => backup.exportBackup(args)],
  'backup.preview': [[POPUP], args => backup.previewBackup(args)],
  'backup.confirm': [[POPUP], args => backup.confirmBackup(args)],
  'backup.cancel': [[POPUP], () => backup.cancelBackup()],

  'usage.stream': [[CLAUDE], ({ orgId, windows }) => fromStream(orgId, windows)],
  'pill.state': [[CLAUDE], pillState],
  'pill.switch': [[CLAUDE], pillSwitch],
  'pill.move': [[CLAUDE], pillMove],
};

export async function handle(message, sender) {
  const caller = callerOf(sender), [allowed, run] = Object.hasOwn(COMMANDS, message?.cmd) ? COMMANDS[message.cmd] : [];
  if (!run || !allowed.includes(caller) || (allowed.length === 1 && allowed[0] === POPUP && sender.tab)) return { ok: false, code: 'rejected', error: 'This request is not allowed here.' };
  const { cmd, ...args } = message;
  try { return { ok: true, data: await run(args, sender) }; } catch (error) {
    // Our own errors are written for people. Anything else is a bug, and its
    // text could hold data that does not belong on screen or in a log.
    const known = error?.constructor === Error || error?.name === 'ProviderError';
    if (!known) console.warn('HotSwap', cmd, error?.name);
    return { ok: false, code: typeof error?.code === 'string' ? error.code : 'error', error: known ? error.message : 'Something went wrong in HotSwap. Try again.', ...(error?.who ? { who: error.who } : {}), ...(error?.id ? { id: error.id } : {}) };
  }
}
