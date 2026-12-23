// The optional usage pill inside claude.ai. It is off by default, and its script
// is only registered while it is on.
import { bestAccount, canSwitchTo, sortAccounts } from '../core/accounts.js';
import { currentLimits, roomOf } from '../core/limits.js';
import { forecastText, resetText } from '../core/format.js';
import { switchTo, view } from './accounts.js';
import { fail } from './serial.js';
import { change, read, settings } from './store.js';

const SCRIPT = { id: 'hotswap-pill', js: ['content/pill.js'], matches: ['https://claude.ai/*'], runAt: 'document_idle' };
const tabs = () => chrome.tabs.query({ url: 'https://claude.ai/*' });

export async function applyPill(on) {
  const registered = (await chrome.scripting.getRegisteredContentScripts({ ids: [SCRIPT.id] })).length > 0;
  if (on && !registered) await chrome.scripting.registerContentScripts([SCRIPT]);
  if (!on && registered) await chrome.scripting.unregisterContentScripts({ ids: [SCRIPT.id] });
  await Promise.allSettled((await tabs()).filter(tab => !tab.discarded).map(tab => on ? chrome.scripting.executeScript({ target: { tabId: tab.id }, files: SCRIPT.js }) : chrome.tabs.sendMessage(tab.id, { cmd: 'pill.off' })));
}

// Only what the pill shows. Nothing else about an account reaches the page.
export async function pillState() {
  if (!(await settings()).pagePill) throw fail('The pill is turned off.', 'off');
  const now = Date.now(), { accounts, activeId } = await view(), active = accounts.find(account => account.id === activeId), best = bestAccount(accounts, activeId, now);
  const limits = active ? currentLimits(active.usage, now).filter(item => !item.scoped).map(item => ({ label: item.label, percent: item.percent, note: [resetText(item, now), forecastText(active.usage?.forecast?.[item.key], now)].filter(Boolean).join(' · ') })) : [];
  return {
    name: active?.label || null, limits, place: (await read('meta')).meta.pill || null,
    others: sortAccounts(accounts.filter(account => account.id !== activeId && canSwitchTo(account)), 'room', now).slice(0, 8).map(account => ({ id: account.id, name: account.label, room: roomOf(account.usage, now)?.room ?? null, best: account.id === best?.id })),
  };
}

export async function pillSwitch({ id }) {
  if (!(await settings()).pagePill) throw fail('The pill is turned off.', 'off');
  return switchTo(id, { saveUnsaved: true });
}

// Where the person dragged it: a side, and how far from the bottom.
export async function pillMove({ side, bottom }) {
  if (!['left', 'right'].includes(side) || !Number.isInteger(bottom) || bottom < 0 || bottom > 5000) throw fail('That place is not valid.', 'rejected');
  await change(['meta'], draft => { draft.meta.pill = { side, bottom }; });
}

export async function tellPills() {
  if (!(await settings()).pagePill) return;
  await Promise.allSettled((await tabs()).filter(tab => !tab.discarded).map(tab => chrome.tabs.sendMessage(tab.id, { cmd: 'pill.update' })));
}
