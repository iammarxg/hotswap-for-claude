// Things worth saying above the accounts: what needs an answer first, and never
// more than two at a time.
import { ago, plural } from '../core/format.js';
import { DAY } from '../core/limits.js';
import { goBack, saveAccount } from './actions.js';
import { busy } from './controls.js';
import { glide, h, icon, keyed } from './dom.js';
import { iconButton } from './parts.js';
import { call } from './rpc.js';
import { state } from './state.js';

const CLAUDE = { origins: ['https://claude.ai/*'] };
const dismiss = what => () => call('app.dismiss', { what });

function banner({ name, title, body, actions = [], close }) {
  return h('div', { class: 'banner', role: 'note' }, icon(name), h('div', { class: 'grow' }, h('strong', {}, title), body && h('span', { class: 'muted' }, body),
    actions.length > 0 && h('div', { class: 'row' }, actions.map(({ label, run, kind = '' }) => { const button = h('button', { type: 'button', class: `compact ${kind}`, onclick: () => busy(button, async () => run()) }, label); return button; }))),
  close && iconButton('close', 'Dismiss', close));
}

// askBackup says whether to remind of a backup now.
export function notices({ openBackup, inDashboard = false, askBackup = () => true }) {
  const node = h('div', { class: 'banners' });
  let allowed = true, shown = null;

  function due(now) {
    const { view, meta, pendingLogin, settings } = state, { live } = view || {}, all = view?.accounts || [], list = [];
    if (!allowed) list.push({ id: 'access', name: 'alert', title: 'HotSwap has no access to claude.ai', body: 'Without it, accounts cannot be read or changed.', actions: [{ label: 'Allow access', kind: 'primary', run: async () => { if (await chrome.permissions.request(CLAUDE)) { await look(); await call('app.opened'); } } }] });
    if (pendingLogin && all.length) list.push({ id: 'login', name: 'signin', title: 'Sign in on the Claude tab', body: 'The account is saved by itself as soon as you are in.', actions: [{ label: 'Go back instead', run: goBack }] });
    else if (live?.state === 'unsaved' && all.length) list.push({ id: `unsaved-${live.email}`, name: 'alert', title: `${live.email || live.name || 'The current account'} is not saved`, body: 'It is signed in here, but you could not switch back to it.', actions: [{ label: 'Save this account', kind: 'primary', run: () => saveAccount() }] });
    if (meta.news && all.length) list.push({ id: 'news', name: 'spark', title: 'Welcome to HotSwap 2', body: 'Rebuilt from the ground up. Your accounts came along.', actions: [{ label: "See what's new", run: async () => { (await import('./welcome.js')).showNews(inDashboard); } }], close: dismiss('news') });
    const reminder = settings.backupReminderDays * DAY, last = meta.backupAt || meta.installedAt;
    if (!list.length && all.length > 1 && askBackup() && reminder && last && now - last > reminder && now - (meta.backupLater || 0) > 7 * DAY) list.push({ id: 'backup', name: 'lock', title: meta.backupAt ? `Your last backup is from ${ago(meta.backupAt, now)}` : 'You have no backup yet', body: `It would bring back ${plural(all.length, 'account')} if this browser is reset.`, actions: [{ label: 'Create a backup', run: () => openBackup('backup') }], close: dismiss('backup') });
    return list.slice(0, 2);
  }
  const paint = () => {
    const list = due(Date.now()), ids = list.map(item => item.id).join(), put = () => keyed(node, list, item => item.id, banner, null, { gliding: true });
    // What is below makes room, or moves up.
    if (shown === null || ids === shown) put(); else glide(node.parentNode, put);
    shown = ids;
  };
  async function look() { const now = await chrome.permissions.contains(CLAUDE); if (now !== allowed) { allowed = now; paint(); } }
  look();
  chrome.permissions.onAdded.addListener(look);
  chrome.permissions.onRemoved.addListener(look);
  return { node, paint };
}
