// Saving the first account, adding the next one, and what is new in this version.
import { saveAccount, signIn } from './actions.js';
import { busy } from './controls.js';
import { h, icon, show, text } from './dom.js';
import { dialog, oops } from './overlay.js';
import { avatar } from './parts.js';
import { call } from './rpc.js';
import { state } from './state.js';

export const option = (name, title, body, run) => h('button', { type: 'button', class: 'option', onclick: run }, icon(name), h('span', { class: 'grow' }, title, h('small', {}, body)), icon('go'));
const restoreOption = run => option('upload', 'Restore a backup', 'A file from any version of HotSwap.', run);

// openBackup(section) shows "backup" or "restore" in the popup's settings, the
// only place that may handle backups.
export function addAccount(openBackup) {
  const live = state.view?.live, unsaved = live?.state === 'unsaved';
  return dialog(close => h('div', { class: 'stack' }, h('h2', {}, 'Add an account'), h('div', { class: 'options' },
    unsaved && option('plus', `Save ${live.email || 'the current account'}`, 'It is signed in on claude.ai right now.', () => { close(); saveAccount(); }),
    option('signin', 'Sign in to another account', 'The others stay signed in. HotSwap saves the new one by itself.', () => { close(); signIn(); }),
    restoreOption(() => { close(); openBackup('restore'); })),
  h('p', { class: 'hint' }, 'Do not use the "Log out" button on claude.ai to change accounts. It ends the saved session for good.')), { label: 'Add an account' });
}

export function firstAccount(openBackup) {
  const face = avatar(), who = h('strong', {}), sub = h('p', { class: 'muted small' }), input = h('input', { type: 'text', maxLength: 40, placeholder: 'Work, Personal…', autocomplete: 'off' });
  const button = h('button', { type: 'submit', class: 'primary' }, 'Save this account');
  const form = h('form', { class: 'panel stack', onsubmit: event => { event.preventDefault(); busy(button, () => saveAccount(input.value.trim())); } }, h('div', { class: 'row' }, face.node, h('div', { class: 'grow' }, who, sub)), h('label', { class: 'field' }, 'Name', input), button);
  const login = option('signin', 'Sign in to Claude', 'HotSwap saves the account by itself once you are in.', () => signIn()), other = option('signin', 'Use a different account', 'Opens the Claude sign-in page.', () => signIn());
  const node = h('div', { class: 'first' }, h('div', { class: 'empty' }, h('span', { class: 'art' }, icon('accounts')), h('h2', {}, 'Save your first account'), h('p', { class: 'muted' }, 'HotSwap keeps your Claude sign-ins in this browser, so you can change accounts with one click.')), form, h('div', { class: 'options' }, login, other, restoreOption(() => openBackup('restore'))));
  return { node, paint: live => {
    const unsaved = live?.state === 'unsaved';
    show(form, unsaved);
    show(login, !unsaved);
    show(other, unsaved);
    if (!unsaved) return;
    face.set(live.name || live.email || 'Claude');
    text(who, live.name || live.email || 'Claude account');
    text(sub, [live.plan?.name, live.name && live.email].filter(Boolean).join(' · '));
  } };
}

const NEWS = [
  ['swap', 'Safer switching', 'Usage of every account is read in the background. Your open Claude tabs and sign-in are never touched for it.'],
  ['overview', 'A dashboard', 'Usage over time, and one search across the chats of all your accounts.'],
  ['spark', 'Handoffs', 'Continue a chat in another account, summarized by the AI service you choose or a model on your own computer.'],
  ['bell', 'Alerts anywhere', 'On this computer, your phone, Telegram, Discord, Slack or a webhook.'],
  ['lock', 'Your backups still work', 'Files from every earlier version can be restored.'],
];

export const showNews = inDashboard => dialog(close => h('div', { class: 'stack' }, h('h2', {}, 'New in HotSwap 2'),
  NEWS.map(([name, title, body]) => h('div', { class: 'row', style: 'align-items:flex-start' }, icon(name), h('div', {}, h('h3', {}, title), h('p', { class: 'muted small' }, body)))),
  h('div', { class: 'actions' }, !inDashboard && h('button', { type: 'button', class: 'primary', onclick: () => { close(); call('app.dashboard').catch(oops); } }, 'Open the dashboard'), h('button', { type: 'button', class: inDashboard ? 'primary' : 'ghost', onclick: () => close() }, 'Close'))), { label: 'New in HotSwap 2' })
  .then(() => call('app.dismiss', { what: 'news' }).catch(() => {}));
