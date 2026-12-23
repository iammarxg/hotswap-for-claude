// How an account looks, the same on every page.
import { duration, forecastText, initials, percent, resetText } from '../core/format.js';
import { h, icon, show, slide, text } from './dom.js';

export function meter(label, thin = false) {
  const bar = h('i'), node = h('div', { class: `meter${thin ? ' thin' : ''}`, role: 'meter', ariaLabel: label, ariaValueMin: '0', ariaValueMax: '100' }, bar);
  let fresh = true;
  return { node, set: value => {
    const known = Number.isFinite(value);
    // The first number slides in, later ones move on from there (theme.css).
    if (known && fresh) { fresh = false; slide(bar, 'translateX(-100%)', { duration: 800 }); }
    node.style.setProperty('--p', known ? Math.max(value > 0 ? 3 : 0, value) : 0);
    node.classList.toggle('full', known && value >= 100);
    node.classList.toggle('none', !known);
    node.ariaValueNow = known ? String(Math.round(value)) : null;
    node.ariaValueText = known ? `${percent(value)} used` : 'not known';
  } };
}

// For work that takes a while. progress() in dom.js moves it.
export const progressBar = () => h('div', { class: 'meter', role: 'progressbar', ariaLabel: 'Progress', ariaValueMin: '0', ariaValueMax: '100' }, h('i'));

// One limit in full: name, number, bar, reset and where it is heading.
export function limitBlock(label) {
  const value = h('strong', { class: 'num' }), bar = meter(label), reset = h('p', { class: 'small muted' }), ahead = h('p', { class: 'small' });
  const node = h('div', { class: 'limit' }, h('p', { class: 'value' }, value, h('span', { class: 'muted small' }, ` ${label.toLowerCase()}`)), bar.node, reset, ahead);
  return { node, set: (limit, forecast, now) => {
    text(value, limit ? percent(limit.percent) : '–');
    node.classList.toggle('over', !!limit && limit.percent >= 100);
    bar.set(limit?.percent);
    text(reset, limit ? resetText(limit, now) : 'No reading yet');
    text(ahead, limit?.percent >= 100 ? '' : forecastText(forecast, now));
    ahead.classList.toggle('muted', forecast?.state !== 'short');
    show(ahead, ahead.textContent);
  } };
}

// One limit on one line, for lists.
export function limitLine(label, name = label) {
  const value = h('span', { class: 'num' }), bar = meter(name, true);
  const node = h('div', { class: 'line' }, h('span', { class: 'muted' }, label), bar.node, value);
  return { node, set: limit => { bar.set(limit?.percent); text(value, limit ? percent(limit.percent) : '–'); node.classList.toggle('over', !!limit && limit.percent >= 100); } };
}

export function avatar() {
  const node = h('span', { class: 'avatar', ariaHidden: 'true' });
  return { node, set: (label, on = false) => { text(node, initials(label)); node.classList.toggle('on', on); } };
}

// Only shown when something is not as it should be.
export function statusBadge() {
  const node = h('span', { class: 'badge' });
  return { node, set: (account, now) => {
    const bad = account.status === 'signed-out' ? 'Signed out' : account.status === 'expired' ? 'Expired' : '';
    const soon = account.status === 'soon' && account.expiresAt ? `Sign-in ends in ${duration(account.expiresAt - now)}` : '';
    text(node, bad || soon);
    node.className = `badge ${bad ? 'bad' : 'wait'}`;
    show(node, bad || soon);
  } };
}

export const about = account => [account.plan?.name, account.org, account.email !== account.label && account.email].filter(Boolean).join(' · ');

export const iconButton = (name, label, onclick, extra = '') => h('button', { type: 'button', class: `ghost square ${extra}`, title: label, ariaLabel: label, onclick }, icon(name));

export function empty(name, title, body, ...actions) {
  return h('div', { class: 'empty' }, h('span', { class: 'art' }, icon(name)), h('h2', {}, title), body && h('p', { class: 'muted' }, body), actions.length > 0 && h('div', { class: 'row wrap' }, actions));
}
