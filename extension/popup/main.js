// The popup, which is also the side panel. It paints from storage first and asks
// the worker for news afterwards.
import { appear, icon, show } from '../ui/dom.js';
import { oops } from '../ui/overlay.js';
import { call } from '../ui/rpc.js';
import { follow, load, state } from '../ui/state.js';
import { pickUp, refreshAccounts } from '../ui/actions.js';
import { isRunning } from '../export/status.js';
import * as accounts from './accounts.js';

const byId = id => document.getElementById(id);
const PAGES = { accounts: async () => accounts, chat: () => import('./chat.js'), settings: () => import('./settings.js') };
const RECENT = 2 * 60000;
const tabs = document.querySelector('.tabs'), buttons = [...tabs.querySelectorAll('button')], built = new Map(), placeOf = name => buttons.findIndex(button => button.dataset.tab === name);
let shown = null, seen = localStorage.getItem('hotswap-seen');

const remembered = () => { try { const last = JSON.parse(localStorage.getItem('hotswap-tab')); return Date.now() - last.at < RECENT && PAGES[last.name] ? last : null; } catch { return null; } };

export async function openTab(name, { section = null } = {}) {
  const first = !shown, side = Math.sign(placeOf(name) - placeOf(shown));
  shown = name;
  tabs.style.setProperty('--at', placeOf(name));
  for (const button of buttons) { const on = button.dataset.tab === name; button.ariaSelected = String(on); button.tabIndex = on ? 0 : -1; }
  for (const id of Object.keys(PAGES)) show(byId(id), id === name);
  localStorage.setItem('hotswap-tab', JSON.stringify({ name, at: Date.now() }));
  if (!built.has(name)) {
    const page = await PAGES[name]();
    if (!built.has(name)) built.set(name, page.build(byId(name), { openTab }));
  }
  built.get(name).paint(state);
  // The first tab is at the top anyway, and asking would lay out the page twice.
  if (section) built.get(name).reveal?.(section); else if (!first) byId(name).parentNode.scrollTop = 0;
  // Every tab comes in from the side its button is on.
  if (!first && side) appear(byId(name), side * 28);
  dots();
}

// A small mark on the Chat tab while something runs there, or is ready.
function dots() {
  const { handoff, exportJob } = state, live = isRunning(exportJob) || handoff?.status === 'reading' || handoff?.status === 'writing';
  if (shown === 'chat' && handoff && !live && seen !== handoff.id) { seen = handoff.id; localStorage.setItem('hotswap-seen', seen); }
  byId('tab-chat').classList.toggle('dot', live || (handoff?.status === 'done' && seen !== handoff.id));
  byId('tab-chat').classList.toggle('live', live);
}

for (const button of buttons) {
  button.prepend(icon(button.dataset.icon));
  button.addEventListener('click', () => { if (shown !== button.dataset.tab) openTab(button.dataset.tab); });
}
tabs.addEventListener('keydown', event => {
  const by = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
  if (!by) return;
  const next = buttons[(placeOf(shown) + by + buttons.length) % buttons.length];
  next.click();
  next.focus();
});

const refresh = byId('refresh');
refresh.append(icon('refresh'));
async function spin(work) { refresh.classList.add('on'); refresh.disabled = true; try { await work(); } finally { refresh.classList.remove('on'); refresh.disabled = false; } }
refresh.addEventListener('click', () => spin(() => refreshAccounts()));
byId('dashboard').append(icon('open'));
byId('dashboard').addEventListener('click', () => call('app.dashboard').then(() => { if (document.documentElement.classList.contains('popup')) close(); }, oops));

await load();
const last = remembered();
await openTab(last?.name || 'accounts', { section: last?.section });
follow(() => { built.get(shown)?.paint(state); dots(); });
document.body.dataset.ready = '';
pickUp();
spin(() => call('app.opened')).catch(oops);
// The other tabs open without a wait, but they never delay this one.
(globalThis.requestIdleCallback || setTimeout)(() => { PAGES.chat(); PAGES.settings(); });
