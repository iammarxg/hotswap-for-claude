// The form controls every page uses. Each returns { node, set(value) }, and a
// change made by the page itself never fires onchange.
import { fill, h, icon, text } from './dom.js';
import { light, place } from './overlay.js';

let count = 0;

export function toggle({ label, hint, value = false, onchange }) {
  const input = h('input', { type: 'checkbox', role: 'switch', checked: value, onchange: () => onchange(input.checked) });
  const note = h('span', { class: 'hint', hidden: !hint }, hint);
  const node = h('label', { class: 'toggle' }, h('span', { class: 'grow' }, h('span', { style: 'display:block' }, label), note), input, h('span', { class: 'track' }));
  return { node, input, set: next => { if (input.checked !== !!next) input.checked = !!next; }, hint: next => { text(note, next); note.hidden = !next; } };
}

// What slides under the chosen one of several equal places (theme.css). Returns a
// function that moves it. faces holds the content of every place once more.
export function slider(host, faces) {
  host.style.setProperty('--n', faces.length);
  host.append(h('span', { class: 'slider', ariaHidden: 'true' }, h('span', {}, faces.map(face => h('span', {}, face)))));
  return index => host.style.setProperty('--at', index);
}

// A few short choices side by side. Works with the arrow keys like radio buttons.
export function choice({ label, options, value, onchange, round = false }) {
  let current = value;
  const face = option => option.icon ? icon(option.icon) : option.label;
  const buttons = options.map(option => h('button', { type: 'button', role: 'radio', title: option.icon ? option.label : null, ariaLabel: option.icon ? option.label : null, onclick: () => pick(option.value) }, face(option)));
  const paint = () => { buttons.forEach((button, index) => { const on = options[index].value === current; button.ariaChecked = String(on); button.tabIndex = on ? 0 : -1; }); move(Math.max(0, options.findIndex(option => option.value === current))); };
  const pick = next => { if (next === current) return; current = next; paint(); onchange(next); };
  const node = h('div', { class: `seg${round ? ' round' : ''}`, role: 'radiogroup', ariaLabel: label, onkeydown: event => {
    const by = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!by) return;
    event.preventDefault();
    const at = (options.findIndex(option => option.value === current) + by + options.length) % options.length;
    pick(options[at].value);
    buttons[at].focus();
  } }, buttons), move = slider(node, options.map(face));
  paint();
  return { node, set: next => { if (next !== current) { current = next; paint(); } } };
}

// A dropdown: { value, label, note }. The list opens in the top layer, so a
// scrolling panel cannot cut it off.
export function select({ label, options = [], value, onchange, compact = false }) {
  const id = `select-${++count}`, shown = h('span');
  const button = h('button', { type: 'button', id, class: `trigger${compact ? ' compact' : ''}`, role: 'combobox', ariaExpanded: 'false', ariaHasPopup: 'listbox' }, shown, icon('down'));
  const list = h('div', { class: 'menu', role: 'listbox', id: `${id}-list`, ariaLabel: label, popover: 'manual' });
  button.setAttribute('aria-controls', list.id);
  let items = options, current = value, active = 0, open = false, typed = '', typedAt = 0;

  const paint = () => {
    const item = items.find(option => option.value === current) || items[0], longest = items.filter(other => other !== item).sort((a, b) => b.label.length - a.label.length).slice(0, 4);
    fill(shown, h('span', { class: 'clip on' }, item?.label || '\u00a0'), longest.map(other => h('span', { class: 'clip' }, other.label)));
    button.ariaLabel = `${label}: ${item?.label || 'none'}`;
    button.disabled = !items.length;
  };
  const mark = (index, scroll = true) => { const node = list.children[index]; active = index; light(list, node); if (node) { button.setAttribute('aria-activedescendant', node.id); if (scroll) node.scrollIntoView({ block: 'nearest' }); } };
  const outside = event => { if (!list.contains(event.target) && !button.contains(event.target)) hide(); };
  function hide() {
    if (!open) return;
    open = false;
    button.ariaExpanded = 'false';
    button.removeAttribute('aria-activedescendant');
    list.hidePopover();
    removeEventListener('pointerdown', outside, true);
    removeEventListener('blur', hide);
    removeEventListener('scroll', moved, true);
  }
  const moved = event => { if (!list.contains(event.target)) hide(); };
  function pick(index) { const next = items[index]; hide(); if (!next || next.value === current) return; current = next.value; paint(); onchange(current); }
  function reveal() {
    fill(list, items.map((item, index) => h('div', { role: 'option', id: `${id}-${index}`, ariaSelected: String(item.value === current), onpointermove: () => { if (active !== index) mark(index, false); }, onclick: () => pick(index) }, h('span', { class: 'grow' }, h('span', { class: 'clip', style: 'display:block' }, item.label), item.note && h('span', { class: 'note' }, item.note)), item.value === current && icon('check'))));
    if (!list.isConnected) (button.closest('dialog') || document.body).append(list);
    list.showPopover();
    place(list, button, { width: button.offsetWidth, end: button.getBoundingClientRect().left > innerWidth / 2 });
    open = true;
    button.ariaExpanded = 'true';
    mark(Math.max(0, items.findIndex(item => item.value === current)));
    addEventListener('pointerdown', outside, true);
    addEventListener('blur', hide);
    addEventListener('scroll', moved, true);
  }
  button.addEventListener('click', () => { if (open) hide(); else reveal(); });
  button.addEventListener('keydown', event => {
    const { key } = event, last = items.length - 1;
    if (!open) { if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(key)) { event.preventDefault(); reveal(); } return; }
    if (key === 'Tab') return hide();
    const step = { ArrowDown: Math.min(last, active + 1), ArrowUp: Math.max(0, active - 1), Home: 0, End: last }[key];
    if (step !== undefined) mark(step);
    else if (key === 'Enter' || key === ' ') pick(active);
    else if (key === 'Escape') hide();
    else if (key.length === 1) {
      typed = event.timeStamp - typedAt < 700 ? typed + key.toLowerCase() : key.toLowerCase();
      typedAt = event.timeStamp;
      const from = typed.length > 1 ? active : active + 1;
      const at = items.map((_, index) => (from + index) % items.length).find(index => items[index].label.toLowerCase().startsWith(typed));
      if (at !== undefined) mark(at);
    } else return;
    event.preventDefault();
    event.stopPropagation();
  });
  paint();
  return {
    node: button, get value() { return current; },
    set: next => { if (next !== current) { current = next; paint(); } },
    options: next => { if (JSON.stringify(next) === JSON.stringify(items)) return; items = next; if (!open) paint(); else hide(); },
  };
}

export const field = (label, control, hint) => h('label', { class: 'field', htmlFor: control.id || null }, h('span', {}, label), control, hint && h('span', { class: 'hint' }, hint));

// Runs work behind a button: one at a time, with a spinner in its place.
export async function busy(button, work) {
  if (button.classList.contains('busy')) return undefined;
  button.classList.add('busy');
  button.ariaBusy = 'true';
  try { return await work(); } finally { button.classList.remove('busy'); button.ariaBusy = 'false'; }
}
