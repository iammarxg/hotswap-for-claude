// Accounts tab: who is active, how much is left, and one click to change.
import { betterAccount, bestAccount, searchAccounts, sortAccounts } from '../core/accounts.js';
import { ago, clock, money, percent, plural } from '../core/format.js';
import { currentLimits, findLimit, isEmptyUsage, MINUTE, roomOf } from '../core/limits.js';
import { accountMenu, save, switchAccount } from '../ui/actions.js';
import { select } from '../ui/controls.js';
import { appear, fill, h, icon, keyed, show, text } from '../ui/dom.js';
import { notices } from '../ui/notices.js';
import { menu } from '../ui/overlay.js';
import { about, avatar, iconButton, limitBlock, limitLine, statusBadge } from '../ui/parts.js';
import { state } from '../ui/state.js';

// Only for the first account and for adding one.
const welcome = () => import('../ui/welcome.js');
const SORTS = [{ value: 'recent', label: 'Last used' }, { value: 'room', label: 'Most left' }, { value: 'name', label: 'Name' }];
let query = '', working = null;

async function go(account) {
  if (working) return;
  working = account.id;
  paint();
  try { await switchAccount(account); } finally { working = null; paint(); }
}

// ---- The account in use --------------------------------------------------

function currentCard() {
  let account = null;
  const face = avatar(), name = h('h1', { class: 'clip' }), sub = h('p', { class: 'clip muted small' }), status = statusBadge();
  const more = iconButton('more', 'More for this account', () => menu(more, accountMenu(account)));
  const session = limitBlock('Session'), weekly = limitBlock('Weekly'), details = h('div', { class: 'details' });
  const tipText = h('span', { class: 'clip' }), tip = h('button', { type: 'button', class: 'tip', onclick: () => tip.account && go(tip.account) }, icon('swap'), tipText, icon('go'));
  const read = h('p', { class: 'muted small' });
  const node = h('section', { class: 'panel current', ariaLabel: 'Active account' },
    h('div', { class: 'head' }, face.node, h('div', { class: 'grow' }, name, sub), status.node, more),
    h('div', { class: 'limits' }, session.node, weekly.node), details, tip, read);
  const lines = new Map();
  return { node, paint: (next, better, now) => {
    // Somebody else moves in.
    if (account && account.id !== next.id) appear(node.firstChild);
    account = next;
    face.set(account.label, true);
    text(name, account.label);
    text(sub, about(account) || 'Claude account');
    status.set(account, now);
    const { usage } = account, find = key => findLimit(usage, key, now), extra = usage?.extra;
    session.set(find('session'), usage?.forecast?.session, now);
    weekly.set(find('weekly'), usage?.forecast?.weekly, now);
    const scoped = currentLimits(usage, now).filter(limit => limit.scoped).slice(0, 4);
    keyed(details, [...scoped, ...(extra?.enabled && extra.used !== null ? [{ key: 'extra', label: extra.limit ? `Extra usage, ${money(extra.used, extra.currency)} of ${money(extra.limit, extra.currency)}` : `Extra usage, ${money(extra.used, extra.currency)}`, percent: extra.percent ?? undefined }] : [])], limit => limit.key,
      limit => { const line = limitLine(limit.label); lines.set(limit.key, line); return line.node; },
      (_, limit) => { const line = lines.get(limit.key); text(line.node.firstChild, limit.label); line.set(limit.percent === undefined ? null : limit); });
    show(details, details.children.length);
    const room = better && roomOf(better.usage, now);
    tip.account = better;
    show(tip, better);
    if (better) text(tipText, `Switch to ${better.label}, ${percent(room.room)} left`);
    const known = !isEmptyUsage(usage);
    show(read, !known || now - usage.capturedAt > 5 * MINUTE);
    text(read, known ? `Updated ${ago(usage.capturedAt, now)}` : account.plan?.id === 'free' ? 'Free accounts show their usage after the next answer from Claude.' : usage ? 'Claude reports no limits for this account.' : 'Usage has not been read yet.');
  } };
}

// ---- One row per other account -------------------------------------------

function accountRow(first) {
  let account = first;
  const face = avatar(), name = h('span', { class: 'clip' }), pin = icon('pin'), status = statusBadge(), best = h('span', { class: 'badge ok' }, 'Most left'), sub = h('span', { class: 'sub clip' });
  const session = limitLine('5h', 'Session'), weekly = limitLine('7d', 'Weekly'), lines = h('span', { class: 'lines' }, session.node, weekly.node);
  const pick = h('button', { type: 'button', class: 'pick', onclick: () => go(account) }, face.node, h('span', { class: 'spinner' }), h('span', { class: 'who' }, h('span', { class: 'title' }, name, pin, best, status.node), sub), lines);
  const more = iconButton('more', '', () => menu(more, accountMenu(account)), 'dots');
  const node = h('li', { class: 'account' }, pick, more);
  node.paint = (next, bestId, now) => {
    account = next;
    const { usage } = account, known = !isEmptyUsage(usage), room = roomOf(usage, now), ended = account.status === 'signed-out' || account.status === 'expired';
    face.set(account.label);
    text(name, account.label);
    pin.toggleAttribute('hidden', !account.pinned);
    status.set(account, now);
    show(best, account.id === bestId);
    text(sub, room?.availableAt ? `Back ${clock(room.availableAt, now)}` : [account.plan?.name, ended ? account.email : !known && 'no reading yet'].filter(Boolean).join(' · ') || account.email || '');
    show(lines, known && !ended);
    session.set(findLimit(usage, 'session', now));
    weekly.set(findLimit(usage, 'weekly', now));
    node.classList.toggle('ended', ended);
    node.classList.toggle('working', working === account.id);
    pick.title = ended ? `Sign in to ${account.label} again` : `Switch to ${account.label}`;
    more.title = more.ariaLabel = `More for ${account.label}`;
  };
  return node;
}

// ---- The tab -------------------------------------------------------------

let paint = () => {};
export function build(root, { openTab }) {
  const openBackup = section => openTab('settings', { section });
  const notes = notices({ openBackup }), card = currentCard(), first = h('div');
  let start = null, coming = null;
  const nobody = h('div', { class: 'panel stack tight' }, h('h1', { style: 'font-size:1rem' }, 'Nobody is signed in'), h('p', { class: 'muted small' }, 'Pick an account below to sign it in on claude.ai.'));
  const loading = h('div', { class: 'skeleton', style: 'height:11.5rem;border-radius:var(--l)' });
  const title = h('h2', { class: 'grow' }), sort = select({ label: 'Sort by', options: SORTS, value: state.settings.sort, compact: true, onchange: value => save({ sort: value }) });
  const input = h('input', { type: 'search', placeholder: 'Find an account', ariaLabel: 'Find an account', autocomplete: 'off', spellcheck: false, oninput: () => { query = input.value; paint(); } });
  const search = h('div', { class: 'search', style: 'margin-bottom:.375rem' }, icon('search'), input), list = h('ul', { class: 'list' }), none = h('p', { class: 'nothing' });
  const others = h('section', { ariaLabel: 'Other accounts' }, h('div', { class: 'listhead' }, title, sort.node, h('button', { type: 'button', class: 'compact', onclick: async () => (await welcome()).addAccount(openBackup) }, icon('plus'), 'Add')), search, list, none);
  fill(root, notes.node, loading, card.node, nobody, first, others);
  const begin = () => coming ||= welcome().then(({ firstAccount }) => { start = firstAccount(openBackup); first.append(start.node); paint(); });

  paint = () => {
    const now = Date.now(), { view, settings } = state, all = view?.accounts || [], active = all.find(account => account.id === view.activeId) || null, rest = all.filter(account => account !== active);
    show(loading, !view);
    show(first, view && !all.length);
    show(others, all.length);
    show(card.node, active);
    show(nobody, view && all.length && !active && view.live?.state === 'signed-out' && !state.pendingLogin);
    notes.paint();
    if (!view) return;
    if (!all.length) { if (start) start.paint(view.live); else begin(); }
    const better = active && betterAccount(all, active.id, now);
    if (active) card.paint(active, better, now);
    show(search, rest.length > 6);
    if (search.hidden) query = '';
    const best = bestAccount(all, view.activeId, now), found = sortAccounts(query ? searchAccounts(rest, query) : rest, settings.sort, now);
    // The button in the card already says which account has the most left.
    const bestId = !better && rest.length > 1 && best && roomOf(best.usage, now)?.room > 0 ? best.id : null;
    keyed(list, found, account => account.id, accountRow, (node, account) => node.paint(account, bestId, now), { gliding: true });
    text(title, active ? rest.length ? plural(rest.length, 'other account') : 'Other accounts' : plural(rest.length, 'account'));
    sort.set(settings.sort);
    show(sort.node, rest.length > 1);
    text(none, query ? `No account matches "${query}".` : 'Add a second account to switch with one click.');
    show(none, !found.length);
  };

  document.addEventListener('keydown', event => {
    if (root.hidden || event.defaultPrevented || document.querySelector('dialog[open], .menu:popover-open')) return;
    const rows = [...list.querySelectorAll('.pick')], at = rows.indexOf(document.activeElement), by = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (by && (at >= 0 || document.activeElement === input || document.activeElement === document.body)) { event.preventDefault(); (rows[at + by] || (by < 0 && !search.hidden ? input : rows.at(at + by)))?.focus(); }
    if (event.key === 'Enter' && document.activeElement === input && rows.length) { event.preventDefault(); rows[0].click(); }
    if (event.key === 'Escape' && query) { event.preventDefault(); input.value = ''; query = ''; paint(); }
    if (event.key === '/' && !search.hidden && document.activeElement !== input) { event.preventDefault(); input.focus(); }
  });
  return { paint: () => paint() };
}
