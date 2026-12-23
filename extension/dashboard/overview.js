// Overview: the numbers that matter now, and every account in one table.
import { samples } from '../background/history.js';
import { bestAccount, isUsedUp, searchAccounts, sortAccounts } from '../core/accounts.js';
import { ago, clock, duration, percent, plural, resetText } from '../core/format.js';
import { currentLimits, DAY, findLimit, roomOf } from '../core/limits.js';
import { usageLine, windowLength } from '../core/series.js';
import { accountMenu, refreshAccounts, save, signIn, switchAccount } from '../ui/actions.js';
import { busy, select } from '../ui/controls.js';
import { fill, h, icon, keyed, show, text } from '../ui/dom.js';
import { notices } from '../ui/notices.js';
import { openPopupAt } from '../ui/open-popup.js';
import { menu } from '../ui/overlay.js';
import { avatar, iconButton, meter, statusBadge } from '../ui/parts.js';
import { call } from '../ui/rpc.js';
import { state } from '../ui/state.js';
import { addAccount, firstAccount } from '../ui/welcome.js';
import { spark } from './chart.js';

const SORTS = [{ value: 'recent', label: 'Last used' }, { value: 'room', label: 'Most left' }, { value: 'name', label: 'Name' }];
const openBackup = section => openPopupAt('settings', section);

// ---- Tiles ---------------------------------------------------------------

function tile(label, trend = false) {
  const value = h('strong'), note = h('span', { class: 'muted small clip' }), line = trend ? spark() : null;
  const node = h('div', { class: 'stat' }, h('span', { class: 'muted small' }, label), value, note, line?.node);
  return { node, set: ({ value: shown = '–', note: words = '', over = false, series = null }) => { text(value, shown); text(note, words); node.classList.toggle('over', over); if (line && series) line.set(series); } };
}

function tiles() {
  const session = tile('Session', true), weekly = tile('Weekly', true), left = tile('Most left'), next = tile('Next reset');
  const node = h('section', { class: 'stats', ariaLabel: 'At a glance' }, session.node, weekly.node, left.node, next.node);
  let drawn = '';
  async function trend(active, now) {
    const wanted = `${active?.id}|${active?.usage?.capturedAt}|${Math.floor(now / 300000)}`;
    if (wanted === drawn) return;
    drawn = wanted;
    for (const [part, key, days] of [[session, 'session', 1], [weekly, 'weekly', 7]]) {
      const range = { from: now - days * DAY, to: now }, list = active ? await samples(active.id, key, range.from - windowLength(key)).catch(() => []) : [];
      part.series = { points: usageLine(list, key, range), ...range };
      part.paint?.();
    }
  }
  return { node, paint: (all, active, now) => {
    for (const [part, key] of [[session, 'session'], [weekly, 'weekly']]) {
      const limit = findLimit(active?.usage, key, now);
      part.paint = () => part.set({ value: limit ? percent(limit.percent) : '–', note: limit ? resetText(limit, now) : active ? 'No reading yet' : 'Nobody is signed in', over: limit?.percent >= 100, series: part.series });
      part.paint();
    }
    // With one account, these two would only repeat the first two.
    for (const part of [left, next]) show(part.node, all.length > 1);
    const best = bestAccount([...all], null, now), room = best && roomOf(best.usage, now);
    left.set(room ? { value: percent(room.room), note: best.label } : {});
    // Used-up accounts come first: that is the reset people wait for.
    const resets = all.flatMap(account => currentLimits(account.usage, now).filter(limit => !limit.scoped && limit.resetsAt && limit.percent > 0).map(limit => ({ account, limit, full: limit.percent >= 100 })));
    const soonest = resets.sort((a, b) => b.full - a.full || a.limit.resetsAt - b.limit.resetsAt)[0];
    next.set(soonest ? { value: duration(soonest.limit.resetsAt - now), note: `${soonest.account.label}, ${soonest.limit.label.toLowerCase()} at ${percent(soonest.limit.percent)}` } : { note: 'Nothing used yet' });
    trend(active, now);
  } };
}

// ---- Accounts ------------------------------------------------------------

function limitCell(label) {
  const bar = meter(label), value = h('span', { class: 'num' }), note = h('span', { class: 'muted tiny clip' });
  const node = h('td', { class: 'use', data: { label } }, h('div', { class: 'spread' }, bar.node, value), note);
  return { node, set: (limit, words, now) => { bar.set(limit?.percent); text(value, limit ? percent(limit.percent) : '–'); text(note, limit ? [resetText(limit, now), words].filter(Boolean).join(' · ') : ''); node.classList.toggle('over', limit?.percent >= 100); } };
}

function accountRow(go) {
  let account = null;
  const face = avatar(), name = h('span', { class: 'clip' }), pin = icon('pin'), status = statusBadge(), sub = h('span', { class: 'muted tiny clip' });
  const plan = h('td', { class: 'plan muted' }), session = limitCell('Session'), weekly = limitCell('Weekly'), seen = h('td', { class: 'seen muted' });
  const change = h('button', { type: 'button', class: 'compact', onclick: () => busy(change, () => account.status === 'signed-out' || account.status === 'expired' ? signIn(account.id) : switchAccount(account)) }), active = h('span', { class: 'badge ok' }, 'Active');
  const more = iconButton('more', '', () => menu(more, [{ label: 'Usage over time', icon: 'usage', run: () => go(`usage/${account.id}`) }, null, ...accountMenu(account)]));
  const node = h('tr', {}, h('td', { class: 'who' }, h('div', { class: 'row' }, face.node, h('div', { class: 'grow' }, h('div', { class: 'title' }, name, pin, status.node), sub))), plan, session.node, weekly.node, seen, h('td', { class: 'do' }, h('div', { class: 'row' }, active, change, more)));
  node.paint = (next, activeId, now) => {
    account = next;
    const { usage } = account, on = account.id === activeId, ended = account.status === 'signed-out' || account.status === 'expired';
    face.set(account.label, on);
    text(name, account.label);
    pin.toggleAttribute('hidden', !account.pinned);
    status.set(account, now);
    text(sub, [account.email !== account.label && account.email, account.org].filter(Boolean).join(' · '));
    text(plan, account.plan?.name || '–');
    session.set(findLimit(usage, 'session', now), '', now);
    weekly.set(findLimit(usage, 'weekly', now), currentLimits(usage, now).filter(limit => limit.scoped && limit.percent > 0).slice(0, 2).map(limit => `${limit.label.replace(/ weekly$/, '')} ${percent(limit.percent)}`).join(', '), now);
    text(seen, usage ? ago(usage.capturedAt, now) : 'never');
    seen.title = usage ? `Usage read ${clock(usage.capturedAt, now)}` : '';
    show(active, on);
    show(change, !on);
    text(change, ended ? 'Sign in' : 'Switch');
    more.title = more.ariaLabel = `More for ${account.label}`;
    node.classList.toggle('ended', ended);
  };
  return node;
}

function table(go) {
  let query = '';
  const body = h('tbody'), none = h('p', { class: 'nothing' }), title = h('h2', { class: 'grow' });
  const sort = select({ label: 'Sort by', options: SORTS, value: state.settings.sort, compact: true, onchange: value => save({ sort: value }) });
  const input = h('input', { type: 'search', placeholder: 'Find an account', ariaLabel: 'Find an account', autocomplete: 'off', spellcheck: false, oninput: () => { query = input.value; result.again(); } }), search = h('div', { class: 'search' }, icon('search'), input);
  const head = ['Account', 'Plan', 'Session', 'Weekly', 'Read', ''].map((name, index) => h('th', { scope: 'col', class: ['who', 'plan', 'use', 'use', 'seen', 'do'][index] }, name || h('span', { class: 'sr' }, 'Actions')));
  const node = h('section', { class: 'panel accounts' }, h('header', { class: 'row wrap' }, title, search, sort.node), h('table', { class: 'data' }, h('thead', {}, h('tr', {}, head)), body), none);
  const result = { node, again: () => {}, paint: (all, activeId, now) => {
    result.again = () => result.paint(all, activeId, Date.now());
    const found = sortAccounts(query ? searchAccounts(all, query) : all, state.settings.sort, now);
    keyed(body, found, account => account.id, () => accountRow(go), (row, account) => row.paint(account, activeId, now), { gliding: true });
    text(title, plural(all.length, 'account'));
    sort.set(state.settings.sort);
    show(sort.node, all.length > 1);
    show(search, all.length > 6);
    text(none, `No account matches "${query}".`);
    show(none, !found.length);
  } };
  return result;
}

// ---- First steps ---------------------------------------------------------

function firstSteps() {
  let pinned = null;
  const look = async () => { try { pinned = (await chrome.action.getUserSettings()).isOnToolbar; } catch { pinned = null; } paint(); };
  const step = (title, body, action) => { const mark = h('span', { class: 'mark-step' }, icon('check')), node = h('li', { class: 'step' }, mark, h('div', { class: 'grow' }, h('strong', {}, title), h('p', { class: 'muted small' }, body)), action); return { node, set: done => { node.classList.toggle('done', !!done); if (action) show(action, !done); } }; };
  const small = (label, run) => h('button', { type: 'button', class: 'compact', onclick: run }, label);
  const pin = step('Keep HotSwap in the toolbar', 'Click the puzzle piece next to the address bar, then the pin next to HotSwap.');
  const first = step('Save the account you use now', 'HotSwap keeps its sign-in in this browser only.'), second = step('Add your other accounts', 'Sign in to each of them once. The others stay signed in.');
  const backup = step('Create a backup', 'One encrypted file brings everything back on a new computer.', small('Create', () => openBackup('backup')));
  const node = h('section', { class: 'panel steps-card' }, h('header', { class: 'spread' }, h('h2', {}, 'Get started'), iconButton('close', 'Hide', () => call('app.dismiss', { what: 'start' }))), h('ol', {}, pin.node, first.node, second.node, backup.node));
  function paint() {
    const count = state.view?.accounts.length || 0, { meta } = state;
    show(pin.node, pinned !== null);
    pin.set(pinned);
    first.set(count > 0);
    second.set(count > 1);
    backup.set(meta.backupAt);
    show(node, state.view && !meta.started && !(pinned !== false && count > 1 && meta.backupAt));
  }
  look();
  addEventListener('focus', look);
  return { node, paint };
}

export function build(root, { go }) {
  const glance = tiles(), list = table(go), first = firstAccount(openBackup), steps = firstSteps(), notes = notices({ openBackup, inDashboard: true, askBackup: () => steps.node.hidden });
  const sub = h('p', { class: 'muted' }), refresh = h('button', { type: 'button', onclick: () => busy(refresh, () => refreshAccounts()) }, icon('refresh'), 'Refresh'), add = h('button', { type: 'button', class: 'primary', onclick: () => addAccount(openBackup) }, icon('plus'), 'Add account');
  const tools = h('div', { class: 'row' }, refresh, add), welcome = h('div', { class: 'panel welcome' }, first.node);
  fill(root, h('header', { class: 'head' }, h('div', { class: 'grow' }, h('h1', {}, 'Overview'), sub), tools), notes.node, steps.node, welcome, glance.node, list.node);
  return { paint: () => {
    const { view } = state, now = Date.now(), all = view?.accounts || [], active = all.find(account => account.id === view.activeId) || null, spent = all.filter(account => isUsedUp(account, now)).length;
    text(sub, !view ? '' : !all.length ? 'Welcome to HotSwap.' : [active ? `${active.label} is active` : 'Nobody is signed in', spent ? `${plural(spent, 'account')} used up` : ''].filter(Boolean).join(', ') + '.');
    steps.paint();
    notes.paint();
    show(tools, all.length);
    show(welcome, view && !all.length);
    show(glance.node, all.length);
    show(list.node, all.length);
    if (!view) return;
    if (!all.length) return first.paint(view.live);
    glance.paint(all, active, now);
    list.paint(all, view.activeId, now);
  } };
}
