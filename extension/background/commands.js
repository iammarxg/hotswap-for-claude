// Ways to use HotSwap without opening it: shortcuts, the button's menu, the
// address bar and notifications. None of them can ask a question, so a problem
// is told in a notification.
import { bestAccount, canSwitchTo, searchAccounts, sortAccounts } from '../core/accounts.js';
import { initials, percent } from '../core/format.js';
import { roomOf } from '../core/limits.js';
import { step, switchTo, switchToBest, view } from './accounts.js';
import { paintBadge } from './badge.js';
import { currentTab, exportsJobs } from './exports.js';
import { show } from './notify.js';
import { serial } from './serial.js';
import { settings } from './store.js';

const DASHBOARD = chrome.runtime.getURL('dashboard.html');
const isFirefox = chrome.runtime.getURL('').startsWith('moz-');
const PANEL = 'panel', SWITCH = 'switch';

export const tell = (title, body) => show({ id: `info|${Date.now()}`, title, body }).catch(() => {});

// The button shows who is active now for a moment, then the usage again.
async function flash(label) {
  await chrome.action.setBadgeText({ text: initials(label) });
  setTimeout(() => { paintBadge().catch(() => {}); }, 2500);
}

async function act(work) {
  try { const result = await work(); if (result?.label) await flash(result.label); } catch (error) { await tell('HotSwap could not do that', error.message); }
}

export async function openDashboard(page) {
  const hash = /^[a-z]+$/.test(page || '') ? `#${page}` : '', tab = (await chrome.tabs.query({})).find(item => item.url?.startsWith(DASHBOARD));
  if (!tab) return chrome.tabs.create({ url: DASHBOARD + hash });
  await chrome.windows.update(tab.windowId, { focused: true });
  return chrome.tabs.update(tab.id, { active: true, ...(hash ? { url: DASHBOARD + hash } : {}) });
}

async function exportHere() {
  const { exportFormat, exportFiles } = await settings();
  await exportsJobs.start({ tab: await currentTab(), format: exportFormat, includeFiles: exportFiles });
}

const ACTIONS = {
  'cycle-next-account': () => step(1),
  'cycle-prev-account': () => step(-1),
  'quick-switch-1': switchToBest,
  'export-chat': exportHere,
  'open-dashboard': () => openDashboard(),
};

export const onCommand = name => ACTIONS[name] && act(async () => { const result = await ACTIONS[name](); return name.includes('switch') || name.includes('cycle') ? result : null; });

// ---- Menu of the toolbar button ------------------------------------------

const literal = text => text.replace(/&/g, '&&');

export const buildMenu = () => serial('menu', async () => {
  const { accounts, activeId } = await view(), list = sortAccounts(accounts.filter(canSwitchTo)).slice(0, 15);
  await chrome.contextMenus.removeAll();
  const add = item => chrome.contextMenus.create({ contexts: ['action'], ...item }, () => void chrome.runtime.lastError);
  if (list.length) {
    add({ id: SWITCH, title: 'Switch account' });
    for (const account of list) add({ id: `${SWITCH}:${account.id}`, parentId: SWITCH, type: 'radio', checked: account.id === activeId, title: literal(account.label) });
    if (list.length > 1) add({ id: 'quick-switch-1', title: 'Switch to the account with the most left' });
  }
  add({ id: 'export-chat', title: 'Export this chat' });
  add({ id: 'open-dashboard', title: 'Open the dashboard' });
  if (chrome.sidePanel?.open || chrome.sidebarAction?.open) add({ id: PANEL, title: 'Open in the side panel' });
});

// Only these parts are in the menu. Usage changes every few minutes, this does not.
export const menuKey = value => JSON.stringify([value?.activeId, (value?.accounts || []).map(account => [account.id, account.label, account.status, account.pinned])]);

export function onMenu({ menuItemId }, tab) {
  const id = String(menuItemId);
  // Has to run before anything is awaited, or the browser no longer sees a click.
  if (id === PANEL) return (chrome.sidePanel?.open ? chrome.sidePanel.open({ windowId: tab.windowId }) : chrome.sidebarAction.open()).catch(() => {});
  return id.startsWith(`${SWITCH}:`) ? act(() => switchTo(id.slice(SWITCH.length + 1), { saveUnsaved: true })) : onCommand(id);
}

// ---- Address bar: "hs work" ----------------------------------------------

const escape = text => isFirefox ? text : text.replace(/[&<>"']/g, sign => `&#${sign.charCodeAt(0)};`);

async function matching(text) {
  const { accounts, activeId } = await view(), usable = accounts.filter(account => account.id !== activeId && canSwitchTo(account));
  const best = bestAccount(accounts, activeId);
  const found = text.trim() ? searchAccounts(usable, text) : usable;
  return sortAccounts(found, 'room').map(account => ({ account, best: account.id === best?.id }));
}

function describe({ account, best }) {
  const room = roomOf(account.usage);
  return `Switch to ${account.label}${room ? `, ${percent(room.room)} left` : ''}${best ? ' (most left)' : ''}`;
}

export async function onType(text, suggest) {
  const found = await matching(text);
  chrome.omnibox.setDefaultSuggestion({ description: escape(found.length ? describe(found[0]) : 'No saved account matches') });
  suggest(found.slice(1, 6).map(item => ({ content: item.account.label, description: escape(describe(item)) })));
}

export const onEnter = text => act(async () => {
  const found = await matching(text), exact = found.find(item => item.account.label === text) || found[0];
  if (!exact) throw new Error(`No saved account matches "${text.trim()}".`);
  return switchTo(exact.account.id, { saveUnsaved: true });
});

// ---- Notifications --------------------------------------------------------

export async function onNotification(id) {
  chrome.notifications.clear(id);
  const [type, kind, , switchId] = id.split('|');
  if (type !== 'alert') return;
  if (switchId) await act(() => switchTo(switchId, { saveUnsaved: true })); else if (kind === 'signin') await openDashboard('overview');
}
