// All settings with room to explain them, plus what only fits here: your own
// handoff prompts and the usage history.
import { size } from '../background/history.js';
import { ago, plural } from '../core/format.js';
import { PRESETS } from '../core/prompts.js';
import { save } from '../ui/actions.js';
import { select } from '../ui/controls.js';
import { copyText, fill, h, icon, keyed, show, text } from '../ui/dom.js';
import { openPopupAt } from '../ui/open-popup.js';
import { ask, dialog, oops, toast } from '../ui/overlay.js';
import { iconButton } from '../ui/parts.js';
import { call } from '../ui/rpc.js';
import { editShortcuts, settingsGroup, shortcutRows } from '../ui/settings-form.js';
import { state } from '../ui/state.js';
import { showNews } from '../ui/welcome.js';

const SOURCE = 'https://github.com/iammarxg/hotswap-for-claude';
const group = (title, ...content) => h('section', { class: 'panel group' }, h('h2', {}, title), content);
const small = (label, name, run) => h('button', { type: 'button', class: 'compact', onclick: run }, name && icon(name), label);

const editPrompt = item => dialog(close => {
  const name = h('input', { type: 'text', value: item?.name || '', placeholder: 'Code review handoff', maxLength: 40, required: true, autocomplete: 'off', autofocus: true });
  const body = h('textarea', { value: item?.text || PRESETS[0].text, maxLength: 8000, required: true, class: 'tall' });
  const base = select({ label: 'Start from', value: PRESETS[0].id, options: PRESETS.map(({ id, name, note }) => ({ value: id, label: name, note })), onchange: id => { body.value = PRESETS.find(preset => preset.id === id).text; } });
  return h('form', { class: 'stack', onsubmit: event => { event.preventDefault(); if (name.value.trim() && body.value.trim()) close({ name: name.value.trim(), text: body.value.trim() }); } },
    h('h2', {}, item ? 'Edit prompt' : 'New prompt'), h('p', { class: 'muted small' }, 'Tells the AI service what to write about a chat. HotSwap adds the chat itself at the end.'),
    h('div', { class: 'pair' }, h('label', { class: 'field' }, 'Name', name), !item && h('label', { class: 'field', htmlFor: base.node.id }, 'Start from', base.node)), h('label', { class: 'field' }, 'Instructions', body),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'primary' }, 'Save'), h('button', { type: 'button', class: 'ghost', onclick: () => close() }, 'Cancel')));
}, { wide: true, label: item ? 'Edit prompt' : 'New prompt' });

function promptsGroup() {
  const list = h('ul', { class: 'settings' }), none = h('p', { class: 'hint' }, `HotSwap comes with ${plural(PRESETS.length, 'prompt')}. Add your own when you want something else.`);
  const put = prompts => save({ customPrompts: prompts });
  const change = async id => { const { customPrompts: all } = state.settings, item = all.find(prompt => prompt.id === id), next = await editPrompt(item); if (next) await put(all.map(prompt => prompt.id === id ? { ...prompt, ...next } : prompt)); };
  const drop = async id => { const item = state.settings.customPrompts.find(prompt => prompt.id === id); if (await ask({ title: `Delete "${item.name}"?`, body: 'It cannot be brought back.', actions: [{ id: 'yes', label: 'Delete', kind: 'danger' }] })) await put(state.settings.customPrompts.filter(prompt => prompt.id !== id)); };
  const add = small('New prompt', 'plus', async () => { const next = await editPrompt(null); if (next) await put([...state.settings.customPrompts, { id: crypto.randomUUID(), ...next }]); });
  const node = group('Handoff prompts', none, list, h('div', { class: 'actions' }, add));
  return { node, paint: () => {
    const prompts = state.settings.customPrompts;
    show(none, !prompts.length);
    add.disabled = prompts.length >= 20;
    keyed(list, prompts, prompt => prompt.id, ({ id }) => h('li', { class: 'setting' }, h('div', { class: 'grow' }, h('p', { class: 'clip' }), h('p', { class: 'hint clip' })), iconButton('edit', 'Edit', () => change(id)), iconButton('remove', 'Delete', () => drop(id))), (node, prompt) => { const [title, line] = node.firstChild.children; text(title, prompt.name); text(line, prompt.text.replace(/\s+/g, ' ')); });
  } };
}

function backupGroup() {
  const info = h('p', { class: 'hint' });
  return { node: group('Backup', info, h('div', { class: 'actions' }, small('Create a backup', 'download', () => openPopupAt('settings', 'backup')), small('Restore one', 'upload', () => openPopupAt('settings', 'restore')))), paint: () => {
    const { backupAt, backupCount } = state.meta;
    text(info, `${backupAt ? `Last backup ${ago(backupAt)}, with ${plural(backupCount || 0, 'account')}.` : 'You have no backup yet.'} Backups hold your sign-ins, so only the HotSwap popup may make or open them.`);
  } };
}

function historyGroup() {
  const info = h('p', { class: 'hint' }), clear = small('Delete history', 'remove', async () => {
    if (!await ask({ title: 'Delete the usage history?', body: 'The charts start again from now. Accounts and settings stay.', actions: [{ id: 'yes', label: 'Delete', kind: 'danger' }] })) return;
    try { await call('history.clear'); toast('The usage history is empty'); } catch (error) { oops(error); }
    look();
  });
  const look = async () => { const count = await size().catch(() => 0); text(info, count ? `${plural(count, 'reading')} from the last 90 days, only in this browser.` : 'Readings of the last 90 days are kept here, only in this browser.'); clear.disabled = !count; };
  return { node: group('Usage history', info, h('div', { class: 'actions' }, clear)), look };
}

export function build(root) {
  const main = ['look', 'switching', 'background'].map(settingsGroup), alerts = settingsGroup('alerts'), prompts = promptsGroup(), backup = backupGroup(), history = historyGroup(), keys = h('div', { class: 'settings' });
  const link = (label, href) => h('a', { href, target: '_blank', rel: 'noreferrer' }, label);
  const report = h('button', { type: 'button', class: 'link', onclick: async () => { try { toast(await copyText(await call('app.diagnostics')) ? 'Copied. It holds no names, keys or chats.' : 'The browser did not allow copying.'); } catch (error) { oops(error); } } }, 'Copy diagnostics');
  const shortcuts = group('Shortcuts', keys, h('p', { class: 'hint' }, 'In the address bar, type "hs" and a space to switch by name.'), h('div', { class: 'actions' }, small('Change shortcuts', null, () => editShortcuts().catch(oops))));
  fill(root, h('header', { class: 'head' }, h('div', { class: 'grow' }, h('h1', {}, 'Settings'), h('p', { class: 'muted' }, 'Every change is saved right away.'))),
    h('div', { class: 'two' }, h('div', { class: 'stack' }, main.map(item => item.node), shortcuts), h('div', { class: 'stack' }, alerts.node, backup.node, prompts.node, history.node)),
    h('p', { class: 'foot' }, h('span', {}, `Version ${chrome.runtime.getManifest().version}`), h('button', { type: 'button', class: 'link', onclick: () => showNews(true) }, "What's new"), link('Help', `${SOURCE}#readme`), link('Report a problem', `${SOURCE}/issues`), report));
  const loadKeys = async () => fill(keys, await shortcutRows());
  loadKeys();
  addEventListener('focus', loadKeys);
  return { paint: (_, id) => {
    for (const item of [...main, alerts, prompts, backup]) item.paint();
    if (id !== undefined) history.look();
  } };
}
