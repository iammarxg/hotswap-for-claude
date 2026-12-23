// Builds pages from real nodes. No markup strings anywhere, so text from an
// account, a chat or an AI answer can never turn into HTML.
import { ICONS } from './icons.js';

const SVG = 'http://www.w3.org/2000/svg';
const clean = children => children.flat(Infinity).filter(child => child != null && child !== false && child !== '');

export function h(tag, props, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props || {})) {
    if (value == null) continue;
    if (name === 'class') node.className = value;
    else if (name === 'data') Object.assign(node.dataset, value);
    else if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
    else if (name in node) node[name] = value;
    else node.setAttribute(name, value);
  }
  node.append(...clean(children));
  return node;
}

export function icon(name, extra = '') {
  const svg = document.createElementNS(SVG, 'svg'), path = document.createElementNS(SVG, 'path');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', `icon ${extra}`.trim());
  svg.dataset.icon = name;
  svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

// Writes only what is different, so an update without news costs no layout.
export function text(node, value) {
  const next = value ?? '';
  if (node.textContent !== next) node.textContent = next;
  return node;
}
export const fill = (node, ...children) => { node.replaceChildren(...clean(children)); return node; };
export const show = (node, on) => { if (node.hidden === !!on) node.hidden = !on; return node; };

// ---- Motion ---------------------------------------------------------------

const calm = matchMedia('(prefers-reduced-motion: reduce)');
// The same curves as in theme.css.
const OUT = 'cubic-bezier(.22, 1, .36, 1)', GLIDE = 'linear(0, .015 2%, .067 4.5%, .177 8%, .527 17.5%, .674 22.3%, .784 26.8%, .87 31.5%, .937 37%, .982 43.5%, 1.007 52.5%, 1.007 72.8%, 1)';

const animate = (node, frames, options) => calm.matches ? null : node.animate(frames, { duration: 560, easing: GLIDE, ...options });

// Slides from somewhere to where the node is now.
export const slide = (node, transform, options) => animate(node, [{ transform }, {}], options);
// Draws a line from left to right.
export const unroll = node => animate(node, [{ clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0 0% 0 0)' }], { duration: 900, easing: OUT });

// New content comes in from the side it belongs to, or rises a little.
export function appear(node, x = 0, y = x ? 0 : 6) {
  animate(node, [{ opacity: 0, transform: `translate(${x}px, ${y}px)` }, {}], { duration: 420, easing: OUT });
  return node;
}

// Runs a change. What it moved glides there from where it was seen last, also
// when it was still on its way, and what is new rises in.
const moving = new WeakMap();
export function glide(parent, change) {
  if (calm.matches || !parent.isConnected) { change(); return; }
  const places = () => [...parent.children].map(node => [node, node.getBoundingClientRect()]), before = new Map(places());
  change();
  for (const node of parent.children) moving.get(node)?.cancel();
  for (const [node, { top, height }] of places()) {
    const old = before.get(node);
    if (!height) continue;
    if (!old?.height) appear(node);
    else if (Math.abs(old.top - top) >= 1) moving.set(node, slide(node, `translateY(${old.top - top}px)`));
  }
}

// Keeps one node per item: existing ones are updated and moved, not rebuilt, so
// focus, hover and running animations survive.
export function keyed(parent, items, keyOf, create, update, { gliding = false } = {}) {
  const keys = items.map(item => String(keyOf(item))), there = [...parent.children].map(node => node.dataset.key);
  const put = () => {
    const nodes = new Map([...parent.children].map(node => [node.dataset.key, node]));
    let last = null;
    for (const [index, item] of items.entries()) {
      const key = keys[index];
      let node = nodes.get(key);
      if (node) nodes.delete(key); else { node = create(item); node.dataset.key = key; }
      update?.(node, item);
      const next = last ? last.nextSibling : parent.firstChild;
      if (next !== node) parent.insertBefore(node, next);
      last = node;
    }
    for (const node of nodes.values()) node.remove();
  };
  // Measuring costs a layout, so only when something moves. The first time nothing does.
  if (gliding && there.length && keys.join('\n') !== there.join('\n')) glide(parent, put); else put();
}

// Moves a progress bar. Without a total it only shows that work goes on.
export function progress(node, done, total) {
  const value = total > 0 ? Math.min(100, done / total * 100) : null;
  node.classList.toggle('going', value === null);
  node.style.setProperty('--p', value ?? 0);
  node.ariaValueNow = value === null ? null : String(Math.round(value));
}

// ---------------------------------------------------------------------------

// One update per frame, however many changes arrive.
export function perFrame(run) {
  let waiting = false;
  return () => {
    if (waiting) return;
    waiting = true;
    // A hidden page gets no frames but still has to stay correct.
    (document.hidden ? setTimeout : requestAnimationFrame)(() => { waiting = false; run(); });
  };
}

export async function copyText(value) {
  try { await navigator.clipboard.writeText(value); return true; } catch { /* the page may have lost focus */ }
  const area = h('textarea', { value, class: 'sr' });
  (document.querySelector('dialog[open]') || document.body).append(area);
  area.select();
  const done = document.execCommand('copy');
  area.remove();
  return done;
}

export function saveFile(name, type, content) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  h('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
