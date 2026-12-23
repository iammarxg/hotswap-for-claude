// Toasts, dialogs and menus. All of them live in the browser's top layer, so
// nothing on a page can cover them or cut them off.
import { fill, glide, h, icon } from './dom.js';

let stack = null;
// Leaves by itself. One with a button shows how long that is still there, and
// calls gone when it left without anybody pressing it.
export function toast(message, { bad = false, action = null, gone = null, time = action ? 8000 : bad ? 6000 : 3500 } = {}) {
  stack ||= document.body.appendChild(h('div', { class: 'toasts', role: 'status', ariaLive: 'polite', popover: 'manual' }));
  let timer = 0, since = 0, left = time, over = false;
  const leave = () => {
    if (over) return;
    over = true;
    clearTimeout(timer);
    node.classList.add('leaving');
    setTimeout(() => { glide(stack, () => node.remove()); if (!stack.children.length && stack.matches(':popover-open')) stack.hidePopover(); }, 240);
  };
  const end = () => { if (over) return; leave(); gone?.(); };
  const node = h('div', { class: `toast${bad ? ' bad' : ''}`, style: `--time:${time}ms` }, icon(bad ? 'alert' : 'done'), h('span', { class: 'grow' }, message),
    action && [h('button', { type: 'button', onclick: () => { leave(); action.run(); } }, action.label), h('button', { type: 'button', class: 'square', title: 'Dismiss', ariaLabel: 'Dismiss', onclick: end }, icon('close')), h('i', { class: 'time' })]);
  // Opened again each time: that puts it above a dialog that came later.
  if (stack.matches(':popover-open')) stack.hidePopover();
  stack.append(node);
  while (stack.children.length > 3) stack.firstChild.remove();
  stack.showPopover();
  const run = () => { since = Date.now(); timer = setTimeout(end, left); };
  node.addEventListener('pointerenter', () => { clearTimeout(timer); left = Math.max(1500, left - (Date.now() - since)); });
  node.addEventListener('pointerleave', run);
  run();
  return leave;
}
export const oops = error => { toast(error.message, { bad: true }); };

// Opens a dialog and resolves with what close(value) was given, or null when it
// was dismissed. build(close) returns the content.
export function dialog(build, { wide = false, label } = {}) {
  return new Promise(resolve => {
    let answer = null;
    const node = h('dialog', { class: wide ? 'wide' : '', ariaLabel: label });
    // The answer counts at once. The browser reports "close" a frame later, and
    // a press in between would be lost.
    const close = (value = null) => { answer = value; node.close(); resolve(answer); };
    fill(node, build(close));
    // A click next to the dialog closes it. A drag that ends there does not.
    let outside = false;
    node.addEventListener('pointerdown', event => { outside = event.target === node; });
    node.addEventListener('click', event => { if (outside && event.target === node) close(); });
    node.addEventListener('close', () => { resolve(answer); setTimeout(() => node.remove(), 200); });
    document.body.append(node);
    node.showModal();
    node.querySelector('[autofocus]')?.focus();
  });
}

// A question with buttons. Resolves with the id of the chosen one.
export const ask = ({ title, body, actions, cancel = 'Cancel' }) => dialog(close => h('div', { class: 'stack' },
  h('h2', {}, title), [].concat(body || []).map(part => typeof part === 'string' ? h('p', { class: 'muted' }, part) : part),
  h('div', { class: 'actions' }, actions.map(({ id, label, kind = '' }, index) => h('button', { type: 'button', class: kind, autofocus: index === 0, onclick: () => close(id) }, label)), cancel && h('button', { type: 'button', class: 'ghost', onclick: () => close() }, cancel)),
), { label: title });

// Asks for one line of text. Resolves with it, or null.
export const askText = ({ title, body, label, value = '', placeholder = '', action = 'Save', max = 40 }) => dialog(close => {
  const input = h('input', { type: 'text', value, placeholder, maxLength: max, autocomplete: 'off', autofocus: true });
  queueMicrotask(() => setTimeout(() => input.select()));
  return h('form', { class: 'stack', onsubmit: event => { event.preventDefault(); close(input.value.trim()); } },
    h('h2', {}, title), body && h('p', { class: 'muted' }, body), h('label', { class: 'field' }, label, input),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'primary' }, action), h('button', { type: 'button', class: 'ghost', onclick: () => close() }, 'Cancel')));
}, { label: title });

// Puts a popover next to what opened it, on the side with more room.
export function place(node, anchor, { end = false, width = 0, high = 288 } = {}) {
  const box = anchor.getBoundingClientRect(), gap = 6, edge = 8;
  node.style.minWidth = `${width}px`;
  node.style.maxWidth = `${Math.min(416, innerWidth - 2 * edge)}px`;
  const need = Math.min(high, node.scrollHeight + 2), below = innerHeight - box.bottom - gap - edge, above = box.top - gap - edge, up = below < need && above > below;
  node.style.maxHeight = `${Math.max(96, Math.min(high, up ? above : below))}px`;
  node.style.setProperty('--from', up ? '6px' : '-6px');
  node.style.setProperty('--origin', `${up ? 'bottom' : 'top'} ${end ? 'right' : 'left'}`);
  const left = end ? box.right - node.offsetWidth : box.left;
  node.style.left = `${Math.max(edge, Math.min(left, innerWidth - node.offsetWidth - edge))}px`;
  node.style.top = up ? 'auto' : `${box.bottom + gap}px`;
  node.style.bottom = up ? `${innerHeight - box.top + gap}px` : 'auto';
}

// Moves the light of a list to a row, or turns it off.
export function light(list, row) {
  for (const node of list.children) node.classList.toggle('active', node === row);
  if (row) {
    list.style.setProperty('--lit-top', `${row.offsetTop}px`);
    list.style.setProperty('--lit-high', `${row.offsetHeight}px`);
    // It comes on where the pointer is. Only then it starts to slide.
    if (!list.classList.contains('lit')) getComputedStyle(list, '::before').transform;
  }
  list.classList.toggle('lit', !!row);
}

let openMenu = null;
export function closeMenu() { openMenu?.(); }

// items: { label, icon, note, danger, run } or null for a line.
export function menu(anchor, items, { label = 'More' } = {}) {
  if (openMenu?.anchor === anchor) return closeMenu();
  closeMenu();
  const host = anchor.closest('dialog') || document.body;
  const node = h('div', { class: 'menu', role: 'menu', ariaLabel: label, popover: 'manual' }, items.map(item => item
    ? h('button', { type: 'button', role: 'menuitem', tabIndex: -1, class: item.danger ? 'danger' : '', onfocus: event => { if (event.currentTarget.matches(':focus-visible')) light(node, event.currentTarget); }, onpointermove: event => { if (!event.currentTarget.matches('.active')) { light(node, event.currentTarget); event.currentTarget.focus({ preventScroll: true }); } }, onclick: () => { close(); item.run(); } }, item.icon && icon(item.icon), h('span', { class: 'grow' }, h('span', { class: 'clip', style: 'display:block' }, item.label), item.note && h('span', { class: 'note' }, item.note)))
    : h('div', { role: 'separator' })));
  const choices = () => [...node.querySelectorAll('[role=menuitem]')];
  const outside = event => { if (!node.contains(event.target) && !anchor.contains(event.target)) close(); };
  const close = () => {
    if (openMenu !== close) return;
    openMenu = null;
    const inside = node.contains(document.activeElement);
    removeEventListener('pointerdown', outside, true);
    removeEventListener('blur', close);
    removeEventListener('scroll', close, true);
    anchor.ariaExpanded = 'false';
    node.hidePopover();
    if (inside) anchor.focus({ preventScroll: true });
    setTimeout(() => node.remove(), 200);
  };
  close.anchor = anchor;
  node.addEventListener('pointerleave', () => light(node, null));
  node.addEventListener('keydown', event => {
    const list = choices(), at = list.indexOf(document.activeElement);
    const next = { ArrowDown: at + 1, ArrowUp: at < 0 ? -1 : at - 1, Home: 0, End: -1 }[event.key];
    if (next !== undefined) list.at(next % list.length)?.focus();
    else if (event.key === 'Escape' || event.key === 'Tab') close();
    else return;
    event.preventDefault();
    event.stopPropagation();
  });
  host.append(node);
  node.showPopover();
  place(node, anchor, { end: true, width: 176, high: 420 });
  openMenu = close;
  anchor.ariaExpanded = 'true';
  addEventListener('pointerdown', outside, true);
  addEventListener('blur', close);
  addEventListener('scroll', close, true);
  choices()[0]?.focus({ preventScroll: true });
}
