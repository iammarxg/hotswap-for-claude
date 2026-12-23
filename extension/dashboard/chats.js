// The chats of every account in one list, with one search across all of them.
import { canSwitchTo } from '../core/accounts.js';
import { clock, plural } from '../core/format.js';
import { DAY } from '../core/limits.js';
import { FORMATS } from '../core/transcript.js';
import { busy, select } from '../ui/controls.js';
import { appear, fill, h, icon, progress, saveFile, show, text } from '../ui/dom.js';
import { oops, toast } from '../ui/overlay.js';
import { avatar, empty, progressBar } from '../ui/parts.js';
import { call } from '../ui/rpc.js';
import { accounts } from '../ui/state.js';
import { exportChats } from './bulk-export.js';
import { preview } from './chat-preview.js';

const AT_ONCE = 4, STALE = 5 * 60000;
const keyOf = chat => `${chat.account}|${chat.id}`;

// Runs work for every item, a few at a time.
async function each(items, work) {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, queue.length) }, async () => { while (queue.length) await work(queue.shift()); }));
}

function dayName(time, now) {
  const today = new Date(now).setHours(0, 0, 0, 0);
  if (time >= today) return 'Today';
  if (time >= today - DAY) return 'Yesterday';
  if (time >= today - 6 * DAY) return 'Last 7 days';
  if (time >= today - 29 * DAY) return 'Last 30 days';
  return new Date(time).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
}

// The heading already says which day it was yesterday.
const stamp = (time, now) => time >= new Date(now).setHours(0, 0, 0, 0) - DAY ? new Date(time).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : clock(time, now);

function marked(value, words) {
  if (!words.length) return value;
  const found = new RegExp(`(${words.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  return value.split(found).map((part, index) => index % 2 ? h('mark', {}, part) : part);
}

export function build(root) {
  const lists = new Map(), picked = new Map();
  let who = 'all', starred = false, query = '', results = null, waiting = 0, asked = 0, turn = 0, timer = 0, problems = new Map(), started = false, stopped = false;

  const input = h('input', { type: 'search', placeholder: 'Search the chats of all accounts', ariaLabel: 'Search chats', autocomplete: 'off', spellcheck: false, oninput: () => { query = input.value.trim(); clearTimeout(timer); results = null; problems.clear(); timer = setTimeout(search, 350); paint(); } });
  const picker = select({ label: 'Account', options: [], value: 'all', onchange: value => { who = value; if (query.length > 1) search(); else load(); paint(); } });
  const star = h('button', { type: 'button', ariaPressed: 'false', class: 'press', onclick: () => { starred = !starred; star.ariaPressed = String(starred); paint(); } }, icon('star'), 'Starred');
  const refresh = h('button', { type: 'button', onclick: () => busy(refresh, async () => { lists.clear(); await load(); if (query.length > 1) await search(); }) }, icon('refresh'), 'Refresh');
  const status = h('p', { class: 'muted small', role: 'status' }), trouble = h('div', { class: 'stack tight' }), list = h('div', { class: 'chats' });
  const more = h('button', { type: 'button', onclick: () => busy(more, loadMore) }, 'Load older chats'), older = h('div', { class: 'more-row' }, more), nothing = h('p', { class: 'nothing' });
  const blank = empty('chat', 'No account to read', 'Save an account first. Its chats show up here without switching to it.');
  const work = h('section', { class: 'panel finder' }, h('div', { class: 'filters' }, h('div', { class: 'search grow' }, icon('search'), input), h('div', { class: 'pickone' }, picker.node), star), status, trouble, list, nothing, older);

  // ---- Choosing several ---------------------------------------------------
  const count = h('strong', {}), format = select({ label: 'Format', options: Object.entries(FORMATS).map(([value, { name }]) => ({ value, label: name })), value: 'markdown', compact: true, onchange: () => {} });
  const run = h('button', { type: 'button', class: 'primary compact', onclick: () => exportPicked() }, icon('download'), 'Export ZIP'), stop = h('button', { type: 'button', class: 'compact', onclick: () => { stopped = true; } }, 'Stop'), clear = h('button', { type: 'button', class: 'ghost compact', onclick: () => { picked.clear(); paint(); } }, 'Clear');
  const bar = progressBar(), tray = h('div', { class: 'tray', role: 'region', ariaLabel: 'Chosen chats' }, h('div', { class: 'grow' }, count, h('p', { class: 'muted tiny' }, 'Text only. Export an open chat to include its files.'), bar), format.node, run, stop, clear);
  let exporting = false;
  async function exportPicked() {
    const chats = [...picked.values()].sort((a, b) => b.updatedAt - a.updatedAt);
    exporting = true;
    stopped = false;
    paint();
    try {
      const { blob, saved, failed } = await exportChats(chats, format.value, done => { progress(bar, done, chats.length); text(count, `Reading ${done + 1} of ${chats.length}`); return !stopped; });
      if (saved) saveFile(`Claude chats ${new Date().toLocaleDateString('sv-SE')}.zip`, 'application/zip', blob);
      toast(!saved ? failed[0]?.reason || 'Nothing was exported' : failed.length ? `Saved ${plural(saved, 'chat')}. ${plural(failed.length, 'chat')} could not be read, see index.md.` : `Saved ${plural(saved, 'chat')}`, { bad: !saved });
      if (saved && !stopped) picked.clear();
    } catch (error) { oops(error); }
    exporting = false;
    paint();
  }

  // ---- Reading ------------------------------------------------------------
  const scope = () => accounts().filter(account => canSwitchTo(account) && (who === 'all' || account.id === who));
  const tag = (account, chats) => chats.map(chat => ({ ...chat, account: account.id, label: account.label }));

  async function load() {
    const missing = scope().filter(account => !(Date.now() - lists.get(account.id)?.at < STALE));
    waiting = missing.length;
    paint();
    await each(missing, async account => {
      try { const { chats, more } = await call('chats.list', { id: account.id, offset: 0 }); lists.set(account.id, { chats, more, at: Date.now() }); problems.delete(account.id); } catch (error) { problems.set(account.id, error.message); }
      waiting--;
      paint();
    });
  }

  // Accounts are read in steps of 100 chats. What is older than the last chat of
  // an unfinished list stays hidden, or the order would have holes.
  function recent() {
    const open = scope().map(account => ({ account, list: lists.get(account.id) })).filter(item => item.list), edge = Math.max(0, ...open.filter(({ list }) => list.more && list.chats.length).map(({ list }) => Math.min(...list.chats.map(chat => chat.updatedAt))));
    return { edge, chats: open.flatMap(({ account, list }) => tag(account, list.chats)).filter(chat => chat.updatedAt >= edge).sort((a, b) => b.updatedAt - a.updatedAt) };
  }
  async function loadMore() {
    const { edge } = recent(), next = scope().filter(account => { const own = lists.get(account.id); return own?.more && Math.min(...own.chats.map(chat => chat.updatedAt)) >= edge; });
    await each(next, async account => {
      const own = lists.get(account.id);
      try {
        const { chats, more } = await call('chats.list', { id: account.id, offset: own.chats.length }), known = new Set(own.chats.map(chat => chat.id)), fresh = chats.filter(chat => !known.has(chat.id));
        lists.set(account.id, { ...own, chats: [...own.chats, ...fresh], more: more && fresh.length > 0 });
      } catch (error) { oops(error); }
    });
    paint();
  }

  async function search() {
    const mine = ++turn, words = query;
    if (words.length < 2) { results = null; return paint(); }
    const places = scope(), found = new Map();
    results = [];
    asked = places.length;
    waiting = places.length;
    problems.clear();
    paint();
    await each(places, async account => {
      try { const { chats } = await call('chats.search', { id: account.id, query: words }); if (mine !== turn) return; for (const chat of tag(account, chats)) found.set(keyOf(chat), chat); } catch (error) { if (mine !== turn) return; problems.set(account.id, error.message); }
      waiting--;
      results = [...found.values()];
      paint();
    });
  }

  // ---- Showing ------------------------------------------------------------
  function row(chat, words) {
    const key = keyOf(chat), check = h('input', { type: 'checkbox', class: 'check', checked: picked.has(key), ariaLabel: `Choose ${chat.title}`, onchange: () => { if (check.checked) picked.set(key, chat); else picked.delete(key); node.classList.toggle('picked', check.checked); paintTray(); } }), face = avatar();
    face.set(chat.label);
    const node = h('li', { class: `chat ${picked.has(key) ? 'picked' : ''}` }, check, h('button', { type: 'button', class: 'pick', onclick: () => preview(chat) }, h('span', { class: 'grow' }, h('span', { class: 'title' }, h('span', { class: 'clip' }, marked(chat.title, words)), chat.starred && icon('star')), chat.snippet && h('span', { class: 'snippet' }, marked(chat.snippet, words))), chat.project && h('span', { class: 'badge project' }, h('span', { class: 'clip' }, chat.project)), h('span', { class: 'from' }, face.node, h('span', { class: 'clip' }, chat.label)), h('time', { class: 'muted num' }, words.length ? clock(chat.updatedAt) : stamp(chat.updatedAt, Date.now()))));
    return node;
  }
  let drawn = '';
  function paintList(chats, words) {
    const wanted = JSON.stringify([words, chats.map(chat => [keyOf(chat), chat.updatedAt, chat.title, chat.label, chat.snippet]), new Date().toDateString()]);
    if (wanted === drawn && list.children.length) return;
    drawn = wanted;
    const now = Date.now(), parts = [];
    for (const chat of chats) {
      const name = words.length ? '' : dayName(chat.updatedAt, now);
      if (!parts.length || parts.at(-1).name !== name) parts.push({ name, rows: [] });
      parts.at(-1).rows.push(row(chat, words));
    }
    fill(list, parts.map(({ name, rows }) => [name && h('h2', {}, name), h('ul', {}, rows)]));
  }
  function paintTray() {
    if (tray.hidden && picked.size) appear(tray, 0, 24);
    show(tray, picked.size || exporting);
    if (!exporting) text(count, plural(picked.size, 'chat') + ' chosen');
    show(bar, exporting);
    show(stop, exporting);
    for (const node of [run, clear, format.node]) show(node, !exporting);
  }

  function paint() {
    const all = accounts(), usable = all.filter(canSwitchTo), searching = query.length > 1, words = searching ? query.split(/\s+/).filter(word => word.length > 1) : [];
    if (who !== 'all' && !usable.some(account => account.id === who)) who = 'all';
    picker.options([{ value: 'all', label: 'All accounts' }, ...usable.map(account => ({ value: account.id, label: account.label }))]);
    picker.set(who);
    show(work, usable.length);
    show(blank, !usable.length);
    if (!usable.length) return;
    if (!started) { started = true; load(); return; }
    let chats;
    if (searching) {
      const lower = words.map(word => word.toLowerCase()), inTitle = chat => lower.every(word => chat.title.toLowerCase().includes(word));
      // Titles that were already read answer at once, the full search follows.
      const quick = new Map(recent().chats.filter(inTitle).map(chat => [keyOf(chat), chat]));
      for (const chat of results || []) quick.set(keyOf(chat), chat);
      chats = [...quick.values()].sort((a, b) => inTitle(b) - inTitle(a) || b.updatedAt - a.updatedAt);
    } else ({ chats } = recent());
    if (starred) chats = chats.filter(chat => chat.starred);
    const left = searching ? 0 : scope().filter(account => lists.get(account.id)?.more).length, resting = all.length - usable.length;
    text(status, waiting > 0 ? searching ? `Searching ${plural(asked, 'account')}` : 'Reading your chats' : searching ? `${plural(chats.length, 'chat')} found` : [`${plural(chats.length, 'chat')}`, resting && who === 'all' && `${plural(resting, 'account')} left out until you sign in again`].filter(Boolean).join(', '));
    status.classList.toggle('waiting', waiting > 0);
    fill(trouble, [...problems].map(([id, reason]) => h('p', { class: 'error-text' }, `${all.find(account => account.id === id)?.label || 'One account'}: ${reason}`)));
    paintList(chats, words);
    text(nothing, searching ? `Nothing found for "${query}".` : starred ? 'No starred chats here.' : 'No chats yet.');
    show(nothing, !chats.length && !waiting && !(searching && results === null));
    show(older, left);
    paintTray();
  }

  fill(root, h('header', { class: 'head' }, h('div', { class: 'grow' }, h('h1', {}, 'Chats'), h('p', { class: 'muted' }, 'Read, find and export without switching accounts.')), refresh), blank, work, tray);
  return { paint };
}
