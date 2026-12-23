// Usage over time: one account in detail, or all of them next to each other.
import { everything, samples } from '../background/history.js';
import { money, percent, plural, resetText } from '../core/format.js';
import { currentLimits, DAY, findLimit } from '../core/limits.js';
import { peaks, toCsv, usageLine, usePerDay, windowLength } from '../core/series.js';
import { choice, select } from '../ui/controls.js';
import { fill, h, icon, saveFile, show, text } from '../ui/dom.js';
import { oops, toast } from '../ui/overlay.js';
import { avatar, empty, meter } from '../ui/parts.js';
import { accounts, state } from '../ui/state.js';
import { dayChart, moment, timeChart } from './chart.js';

const RANGES = [[1, '24 hours'], [7, '7 days'], [30, '30 days'], [90, '90 days']].map(([value, label]) => ({ value, label }));
const LIMITS = [{ value: 'session', label: 'Session' }, { value: 'weekly', label: 'Weekly' }];
const ROWS = 300;

const saved = () => { try { return JSON.parse(localStorage.getItem('hotswap-usage')) || {}; } catch { return {}; } };
const card = (title, sub, ...content) => h('section', { class: 'panel card' }, h('header', {}, h('h2', { class: 'clip' }, title), sub), ...content);

// Every number of a chart as a table, built when somebody opens it.
function tableOf(head, rows) {
  const node = h('details', { class: 'numbers' }, h('summary', {}, 'Show as table'));
  let current = [];
  const build = () => {
    node.querySelector('.scroll')?.remove();
    if (node.open) node.append(h('div', { class: 'scroll', tabIndex: 0, role: 'region', ariaLabel: 'Readings' }, h('table', { class: 'data' }, h('thead', {}, h('tr', {}, head.map(name => h('th', { scope: 'col' }, name)))), h('tbody', {}, current.slice(0, ROWS).map(row => h('tr', {}, rows(row).map(value => h('td', { class: 'num' }, value))))))));
  };
  node.addEventListener('toggle', build);
  return { node, set: next => { current = next; if (node.open) build(); } };
}

function limitCard(key, label) {
  const sub = h('p', { class: 'muted small' }), chart = timeChart({ label }), note = h('p', { class: 'muted small' });
  const table = tableOf(['Time', 'Used', 'Reset'], row => [moment(row.at), percent(row.percent), row.resetsAt ? moment(row.resetsAt) : '–']);
  return { node: card(label, sub, chart.node, note, table.node), set: ({ list, range, limit, now }) => {
    const inside = list.filter(item => item.at >= range.from), { highest, full } = peaks(inside);
    text(sub, limit ? resetText(limit, now) : '');
    chart.set({ points: usageLine(list, key, range), ...range });
    text(note, !inside.length ? 'No reading in this time.' : full ? `Ran out ${full === 1 ? 'once' : `${full} times`} in this time.` : `${percent(highest)} at the highest.`);
    table.set(inside.toReversed());
  } };
}

export function build(root, { go }) {
  const kept = saved();
  let who = null, days = RANGES.some(range => range.value === kept.days) ? kept.days : 7, limit = kept.limit === 'session' ? 'session' : 'weekly', loaded = '', turn = 0;
  const keep = () => localStorage.setItem('hotswap-usage', JSON.stringify({ days, limit }));
  const picker = select({ label: 'Account', options: [], value: null, onchange: value => go(`usage/${value}`) });
  const range = choice({ label: 'Time', options: RANGES, value: days, onchange: value => { days = value; keep(); update(); } });
  const which = choice({ label: 'Limit', options: LIMITS, value: limit, onchange: value => { limit = value; keep(); update(); } });
  const csv = h('button', { type: 'button', class: 'ghost', onclick: download }, icon('download'), 'CSV');
  const filters = h('div', { class: 'filters' }, h('div', { class: 'pickone' }, picker.node), range.node, which.node, h('span', { class: 'grow' }), csv);
  const grid = h('div', { class: 'charts' }), nothing = empty('usage', 'No readings yet', 'HotSwap notes the usage of every account while this browser is open. The first lines show up here soon.');
  fill(root, h('header', { class: 'head' }, h('h1', {}, 'Usage')), filters, grid, nothing);

  const cards = new Map(), perDay = dayChart({ label: 'Weekly limit used per day' });
  const dayTable = tableOf(['Day', 'Used'], day => [new Date(day.at).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }), day.known ? `${day.used}%` : 'No reading']);
  const dayCard = card('Weekly limit used per day', h('p', { class: 'muted small' }, 'How much of one week each day took.'), perDay.node, dayTable.node);
  const parts = h('ul', { class: 'shares' }), partsCard = card('Where this week went', h('p', { class: 'muted small' }, 'As Claude reports it.'), parts);
  const spent = h('p', { class: 'value' }), spentBar = meter('Extra usage'), spentCard = card('Extra usage', h('p', { class: 'muted small' }, 'Paid use after the limits of the plan.'), spent, spentBar.node);

  function paintOne(account, history, period, now) {
    const lists = new Map(), limits = currentLimits(account.usage, now);
    for (const item of history) (lists.get(item.key) || lists.set(item.key, []).get(item.key)).push(item);
    // Limits Claude no longer reports still have a past worth showing.
    const keys = [...new Set(['session', 'weekly', ...limits.map(item => item.key), ...lists.keys()])].filter(key => lists.has(key) || limits.some(item => item.key === key));
    const nodes = keys.map(key => {
      const id = `${account.id}|${key}`;
      if (!cards.has(id)) cards.set(id, limitCard(key, limits.find(item => item.key === key)?.label || lists.get(key)?.at(-1).label || key));
      cards.get(id).set({ list: lists.get(key) || [], range: period, limit: limits.find(item => item.key === key), now });
      return cards.get(id).node;
    });
    const week = lists.get('weekly') || [], breakdown = [...(account.usage?.breakdown || [])].filter(item => item.percent > 0).sort((a, b) => b.percent - a.percent), extra = account.usage?.extra;
    if (days > 1 && week.length > 1) { const use = usePerDay(week, period); perDay.set(use); dayTable.set(use.toReversed()); nodes.push(dayCard); }
    if (breakdown.length) { fill(parts, breakdown.map(item => { const bar = meter(item.label); bar.set(item.percent); return h('li', {}, h('span', { class: 'clip' }, item.label), bar.node, h('span', { class: 'num' }, percent(item.percent))); })); nodes.push(partsCard); }
    if (extra?.enabled && extra.used !== null) { fill(spent, h('strong', {}, money(extra.used, extra.currency)), extra.limit ? h('span', { class: 'muted small' }, ` of ${money(extra.limit, extra.currency)}`) : ''); spentBar.set(extra.percent); show(spentBar.node, extra.percent !== null); nodes.push(spentCard); }
    return nodes;
  }

  function smallCard(id) {
    const face = avatar(), name = h('button', { type: 'button', class: 'link', onclick: () => go(`usage/${id}`) }), sub = h('p', { class: 'muted small' }), chart = timeChart({ label: 'Usage', high: 120, small: true });
    return { node: h('section', { class: 'panel card small-card' }, h('header', {}, face.node, h('div', { class: 'grow' }, h('h2', { class: 'clip' }, name), sub)), chart.node), set: ({ account, list, range: period, now }) => {
      const item = findLimit(account.usage, limit, now);
      face.set(account.label, account.id === state.view.activeId);
      text(name, account.label);
      text(sub, item ? resetText(item, now) : 'No reading yet');
      chart.set({ points: usageLine(list, limit, period), ...period });
    } };
  }

  async function update() {
    const mine = ++turn, now = Date.now(), period = { from: now - days * DAY, to: now }, all = accounts(), account = all.find(item => item.id === who);
    let nodes = [];
    try {
      if (account) nodes = paintOne(account, await everything(account.id, period.from - 7 * DAY), period, now);
      else {
        const lists = await Promise.all(all.map(item => samples(item.id, limit, period.from - windowLength(limit))));
        if (mine !== turn) return;
        nodes = all.flatMap((item, index) => {
          if (!lists[index].length) return [];
          const id = `all|${item.id}`;
          if (!cards.has(id)) cards.set(id, smallCard(item.id));
          cards.get(id).set({ account: item, list: lists[index], range: period, now });
          return [cards.get(id).node];
        });
      }
    } catch (error) { if (mine === turn) oops(error); }
    if (mine !== turn) return;
    grid.className = `charts ${account ? '' : 'many'}`;
    if (nodes.length !== grid.children.length || nodes.some((node, index) => node !== grid.children[index])) grid.replaceChildren(...nodes);
    show(nothing, !nodes.length);
    show(csv, nodes.length);
  }

  async function download() {
    const from = Date.now() - days * DAY, names = new Map(accounts().map(item => [item.id, item.label]));
    try {
      const rows = (await everything(names.has(who) ? who : null, from)).filter(item => names.has(item.account)).sort((a, b) => a.at - b.at);
      saveFile('hotswap-usage.csv', 'text/csv', toCsv(rows.map(item => ({ ...item, account: names.get(item.account) }))));
      toast(`Saved ${plural(rows.length, 'reading')}`);
    } catch (error) { oops(error); }
  }

  function paint(_, id) {
    const all = accounts();
    if (id !== undefined) who = id || null;
    if (!all.some(item => item.id === who)) who = who === 'all' || !all.length ? 'all' : state.view.activeId || 'all';
    picker.options([...(all.length > 1 ? [{ value: 'all', label: 'All accounts' }] : []), ...all.map(item => ({ value: item.id, label: item.label, note: item.id === state.view.activeId ? 'Active' : item.plan?.name }))]);
    picker.set(who);
    show(which.node, who === 'all');
    show(filters, all.length);
    // Draw again only when there is something new to draw.
    const wanted = JSON.stringify([who, days, limit, Math.floor(Date.now() / 60000), all.map(item => [item.id, item.label, item.usage?.capturedAt])]);
    if (wanted !== loaded) { loaded = wanted; update(); }
  }
  return { paint };
}
