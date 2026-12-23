// Charts with one measure each, drawn as SVG at their real size. A chart answers
// to the pointer and to the arrow keys, and usage.js puts a table under each one.
import { percent } from '../core/format.js';
import { DAY, HOUR } from '../core/limits.js';
import { appear, h, show, slide, text, unroll } from '../ui/dom.js';

function s(tag, attributes, ...children) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attributes || {})) node.setAttribute(name, value);
  node.append(...children);
  return node;
}
const round = value => Math.round(value * 10) / 10;
const path = points => points.map(([x, y], index) => `${index ? 'L' : 'M'}${round(x)} ${round(y)}`).join('');
export const moment = time => new Date(time).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

// Round local times, few enough to fit next to each other.
function timeTicks(from, to, room) {
  const ticks = [], span = to - from, week = span <= 8 * DAY, narrow = room < (span <= 26 * HOUR ? 330 : week ? 260 : 420), date = new Date(span <= 26 * HOUR ? from : to);
  date.setHours(0, 0, 0, 0);
  if (span <= 26 * HOUR) {
    for (const step = narrow ? 6 : 3; date.getTime() <= to; date.setHours(date.getHours() + step)) if (date.getTime() >= from) ticks.push({ at: date.getTime(), label: date.toLocaleTimeString(undefined, { hour: 'numeric' }) });
    return ticks;
  }
  const step = week ? (narrow ? 2 : 1) : Math.ceil(span / DAY / (narrow ? 4 : 7));
  for (; date.getTime() >= from; date.setDate(date.getDate() - step)) ticks.unshift({ at: date.getTime(), label: date.toLocaleDateString(undefined, week ? { weekday: 'short' } : { month: 'short', day: 'numeric' }) });
  return ticks;
}

// What both charts share: size, readout, keyboard. draw(svg, width, fresh) returns
// the places the pointer can snap to: { x, y, value, note }. Only a fresh chart
// moves while it is drawn: the first time, and after another time was chosen.
function frame({ label, high, draw }) {
  const value = h('strong'), note = h('span', { class: 'muted' }), readout = h('div', { class: 'readout', role: 'status', hidden: true }, value, note);
  const svg = s('svg', { role: 'img', tabindex: 0, height: high, width: '100%' }), node = h('div', { class: 'chart' }, svg, readout);
  let places = [], at = -1, hair = null, dot = null;

  function mark(index) {
    at = index;
    const place = places[index];
    show(readout, place);
    hair?.setAttribute('visibility', place ? 'visible' : 'hidden');
    dot?.setAttribute('visibility', place && place.dot !== false ? 'visible' : 'hidden');
    svg.querySelectorAll('.lit').forEach(item => item.classList.remove('lit'));
    if (!place) return;
    text(value, place.value);
    text(note, place.note);
    if (place.mark) place.mark.classList.add('lit');
    else { hair.setAttribute('x1', place.x); hair.setAttribute('x2', place.x); dot.setAttribute('cx', place.x); dot.setAttribute('cy', place.y); }
    const wide = readout.offsetWidth, left = place.x + 12 + wide > node.clientWidth ? place.x - 12 - wide : place.x + 12;
    readout.style.translate = `${Math.max(0, left)}px ${Math.max(0, Math.min(place.y - 20, high - 64))}px`;
  }
  function nearest(x) {
    let low = 0, up = places.length - 1;
    while (low < up) { const middle = (low + up) >> 1; if (places[middle].x < x) low = middle + 1; else up = middle; }
    return low > 0 && x - places[low - 1].x < places[low].x - x ? low - 1 : low;
  }
  svg.addEventListener('pointermove', event => { if (places.length) mark(nearest(event.clientX - svg.getBoundingClientRect().left)); });
  svg.addEventListener('pointerleave', () => mark(-1));
  svg.addEventListener('blur', () => mark(-1));
  svg.addEventListener('keydown', event => {
    const last = places.length - 1, next = { ArrowRight: Math.min(last, at + 1), ArrowLeft: at < 0 ? last : Math.max(0, at - 1), Home: 0, End: last, Escape: -1 }[event.key];
    if (next === undefined || last < 0) return;
    event.preventDefault();
    mark(next);
  });

  let width = 0, fresh = true;
  function paint(again = false) {
    if (again) fresh = true;
    width = node.clientWidth;
    if (!width) return;
    svg.replaceChildren();
    places = draw(svg, width, fresh) || [];
    if (places.length) fresh = false;
    hair = s('line', { class: 'hair', y1: 0, y2: high - 20, visibility: 'hidden' });
    dot = s('circle', { class: 'dot', r: 4, visibility: 'hidden' });
    svg.append(hair, dot);
    mark(-1);
  }
  new ResizeObserver(() => { if (node.clientWidth !== width) paint(); }).observe(node);
  return { node, paint, name: summary => svg.setAttribute('aria-label', `${label}. ${summary}`) };
}

function axes(svg, { width, high, left, right, top, bottom }, lines, ticks, x, y) {
  for (const [value, name] of lines) svg.append(s('line', { class: 'grid', x1: left, x2: width - right, y1: y(value), y2: y(value) }), ...(left ? [s('text', { class: 'axis', x: left - 8, y: y(value) + 4, 'text-anchor': 'end' }, name)] : []));
  for (const tick of ticks) {
    const place = x(tick.at), anchor = place < 24 ? 'start' : place > width - 24 ? 'end' : 'middle';
    svg.append(s('text', { class: 'axis', x: place, y: high - 4, 'text-anchor': anchor }, tick.label));
  }
}

// How full one limit was. set({ points, from, to }) takes a line from core/series.
export function timeChart({ label, high = 190, small = false }) {
  let data = null;
  const box = { high, left: small ? 0 : 40, right: 48, top: 10, bottom: 24 };
  const chart = frame({ label, high, draw: (svg, width, fresh) => {
    if (!data?.points.length) return [];
    const { points, from, to } = data, inner = width - box.left - box.right, tall = high - box.top - box.bottom;
    const x = time => box.left + (time - from) / (to - from) * inner, y = value => box.top + (1 - value / 100) * tall;
    axes(svg, { ...box, width }, small ? [[0, ''], [100, '']] : [[0, '0%'], [50, '50%'], [100, '100%']], timeTicks(from, to, inner), x, y);
    const line = points.map(point => [x(point.at), y(point.percent)]), last = points.at(-1), [endX, endY] = line.at(-1), marks = s('g');
    svg.append(marks);
    marks.append(s('path', { class: 'wash', d: `${path(line)}L${round(endX)} ${y(0)}L${round(line[0][0])} ${y(0)}Z` }), s('path', { class: 'stroke', d: path(line) }));
    // Red only where the limit was reached.
    const over = points.flatMap((point, index) => index && point.percent >= 100 && points[index - 1].percent >= 100 ? [path([line[index - 1], line[index]])] : []);
    if (over.length) marks.append(s('path', { class: 'stroke over', d: over.join('') }));
    marks.append(s('circle', { class: `end${last.percent >= 100 ? ' over' : ''}`, cx: endX, cy: endY, r: 4 }), s('text', { class: 'value', x: endX + 10, y: Math.max(14, Math.min(endY + 4, y(0) - 1)) }, percent(last.percent)));
    if (fresh) unroll(marks);
    return points.filter(point => point.read).map(point => ({ x: x(point.at), y: y(point.percent), value: `${percent(point.percent)} used`, note: moment(point.at) }));
  } });
  return { node: chart.node, set: next => { const other = next.to - next.from !== data?.to - data?.from, { points } = next; data = next; chart.name(points.length ? `${percent(points.at(-1).percent)} used now, ${percent(Math.max(...points.map(point => point.percent)))} at the highest.` : 'No readings.'); chart.paint(other); } };
}

const nice = value => [5, 10, 20, 30, 50, 100, 200, 500].find(step => value <= step) || Math.ceil(value / 100) * 100;

// One column per day. set(days) takes days from core/series.
export function dayChart({ label, high = 190 }) {
  let days = [];
  const box = { high, left: 40, right: 4, top: 18, bottom: 24 };
  const chart = frame({ label, high, draw: (svg, width, fresh) => {
    if (!days.length) return [];
    const inner = width - box.left - box.right, tall = high - box.top - box.bottom, slot = inner / days.length, wide = Math.max(2, Math.min(24, slot - Math.max(2, slot * .3)));
    const top = Math.max(...days.map(day => day.used)), limit = nice(top), y = value => box.top + (1 - value / limit) * tall, x = index => box.left + slot * (index + .5);
    const ticks = timeTicks(days[0].at, days.at(-1).at + HOUR, inner).map(tick => ({ ...tick, index: days.findIndex(day => day.at === tick.at) })).filter(tick => tick.index >= 0);
    axes(svg, { ...box, width }, [[0, '0%'], [limit / 2, percent(limit / 2)], [limit, percent(limit)]], ticks.map(tick => ({ at: tick.index, label: tick.label })), x, y);
    return days.map((day, index) => {
      const place = { x: x(index), y: y(day.used), value: day.known ? `${day.used}% of the weekly limit` : 'No reading', note: new Date(day.at).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' }), dot: false };
      const left = x(index) - wide / 2, height = y(0) - y(day.used), bend = Math.min(4, wide / 2, height);
      place.mark = s('path', { class: 'column', d: height > 0 ? `M${round(left)} ${y(0)}V${round(y(day.used) + bend)}q0 ${-bend} ${bend} ${-bend}h${round(wide - 2 * bend)}q${bend} 0 ${bend} ${bend}V${y(0)}Z` : `M${round(left)} ${y(0)}h${round(wide)}` });
      svg.append(place.mark);
      if (fresh) { place.mark.style.transformOrigin = `0 ${y(0)}px`; slide(place.mark, 'scaleY(0)', { duration: 700, delay: Math.min(index * 16, 400), fill: 'backwards' }); }
      if (top > 0 && day.used === top && days.findIndex(other => other.used === top) === index) {
        const name = s('text', { class: 'value', x: x(index), y: y(day.used) - 6, 'text-anchor': index < 1 ? 'start' : index > days.length - 2 ? 'end' : 'middle' }, percent(day.used));
        svg.append(name);
        if (fresh) appear(name, 0, height);
      }
      return place;
    });
  } });
  return { node: chart.node, set: next => { const other = next.length !== days.length; days = next; const top = days.reduce((best, day) => day.used > best.used ? day : best, { used: 0 }); chart.name(top.used ? `Most on ${new Date(top.at).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}, ${top.used} percent.` : 'Nothing used.'); chart.paint(other); } };
}

// The small trend inside a tile. It says nothing the tile does not say in words.
export function spark() {
  const line = s('path', { class: 'stroke', 'vector-effect': 'non-scaling-stroke' }), node = s('svg', { class: 'spark', viewBox: '0 0 100 32', preserveAspectRatio: 'none', 'aria-hidden': 'true' }, line);
  return { node, set: ({ points, from, to }) => { if (points.length && !line.hasAttribute('d')) unroll(node); line.setAttribute('d', path(points.map(point => [(point.at - from) / (to - from) * 100, 30 - point.percent / 100 * 28]))); } };
}
