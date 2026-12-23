// Encrypted backups. This is the only page that may make or open them, because
// a backup holds the sign-ins themselves.
import { ago, plural } from '../core/format.js';
import { backupPasswordWarning, ENCRYPTED_BACKUP_KIND, validateBackupPassword } from '../backup/crypto.js';
import { readBackupFile } from '../backup/schema.js';
import { save } from '../ui/actions.js';
import { busy, select } from '../ui/controls.js';
import { copyText, h, icon, show, text } from '../ui/dom.js';
import { dialog, oops, toast } from '../ui/overlay.js';
import { call } from '../ui/rpc.js';
import { state } from '../ui/state.js';

// 25 letters and digits nobody mixes up, about 120 bits.
function suggestion() {
  const signs = 'abcdefghjkmnpqrstuvwxyz23456789', limit = 256 - 256 % signs.length, result = [];
  while (result.length < 25) for (const byte of crypto.getRandomValues(new Uint8Array(40))) if (byte < limit && result.length < 25) result.push(signs[byte % signs.length]);
  return result.join('').match(/.{5}/g).join('-');
}

const secret = (props = {}) => h('input', { type: 'password', maxLength: 1024, required: true, autocomplete: 'off', spellcheck: false, ...props });
const buttons = (label, close) => { const submit = h('button', { type: 'submit', class: 'primary' }, label); return { submit, node: h('div', { class: 'actions' }, submit, h('button', { type: 'button', class: 'ghost', onclick: () => close() }, 'Cancel')) }; };

export const createBackup = () => dialog(close => {
  const first = secret({ autocomplete: 'new-password', autofocus: true }), second = secret({ autocomplete: 'new-password' });
  const hint = h('p', { class: 'hint', role: 'status', ariaLive: 'polite' }), problem = h('p', { class: 'error-text', role: 'alert' }), foot = buttons('Create backup', close);
  const suggest = h('button', { type: 'button', class: 'link', onclick: async () => {
    const value = suggestion();
    first.type = second.type = 'text';
    first.value = second.value = value;
    first.setSelectionRange(0, 0);
    text(problem, '');
    text(hint, await copyText(value) ? 'Copied. Put it in your password manager before you go on.' : 'Write it down or save it before you go on.');
  } }, 'Suggest one');
  const clear = () => { first.value = second.value = ''; first.type = second.type = 'password'; };
  first.addEventListener('input', () => { text(problem, ''); text(hint, first.value ? backupPasswordWarning(first.value) : ''); });
  return h('form', { class: 'stack', onsubmit: event => {
    event.preventDefault();
    const password = first.value, repeated = second.value;
    // The fields are emptied after every attempt, also a failed one.
    clear();
    text(hint, '');
    try { validateBackupPassword(password); if (password !== repeated) throw new Error('The two passwords are not the same. Enter them again.'); } catch (error) { text(problem, error.message); first.focus(); return; }
    text(problem, '');
    busy(foot.submit, async () => {
      try { const { count } = await call('backup.export', { password }); close(); toast(`Backup of ${plural(count, 'account')} saved to your downloads`); } catch (error) { text(problem, error.message); }
    });
  } },
  h('h2', {}, 'Create a backup'), h('p', { class: 'muted' }, `One encrypted file with the sign-ins of ${plural(state.view?.accounts.length || 0, 'account')}. Keep it as safe as a password.`),
  h('div', { class: 'field' }, h('div', { class: 'spread' }, h('label', { htmlFor: 'backup-password' }, 'Password'), suggest), Object.assign(first, { id: 'backup-password' })),
  h('label', { class: 'field' }, 'Repeat the password', second), hint, problem, h('p', { class: 'hint' }, 'HotSwap does not keep this password. Without it, nobody can open the file, not even you.'), foot.node);
}, { label: 'Create a backup' });

const askPassword = envelope => dialog(close => {
  const input = secret({ autofocus: true }), problem = h('p', { class: 'error-text', role: 'alert' }), foot = buttons('Open backup', close);
  return h('form', { class: 'stack', onsubmit: event => {
    event.preventDefault();
    const password = input.value;
    input.value = '';
    text(problem, '');
    busy(foot.submit, async () => { try { close(await call('backup.preview', { envelope, password })); } catch (error) { text(problem, error.message); input.focus(); } });
  } }, h('h2', {}, 'Open the backup'), h('label', { class: 'field' }, 'Password of this backup', input), problem, foot.node);
}, { label: 'Open the backup' });

const confirmRestore = preview => dialog(close => {
  const from = [preview.from && `HotSwap ${preview.from}`, preview.exportedAt && Number.isFinite(Date.parse(preview.exportedAt)) && new Date(preview.exportedAt).toLocaleDateString(undefined, { dateStyle: 'long' })].filter(Boolean).join(', ');
  return h('div', { class: 'stack' }, h('h2', {}, `Restore ${plural(preview.count, 'account')}?`), from && h('p', { class: 'muted' }, `Made with ${from}.`),
    h('ul', { class: 'names', tabIndex: 0 }, preview.labels.map(label => h('li', { class: 'clip' }, label))),
    h('p', { class: 'hint' }, `They are added to the ones you have. Only go on if this file is yours: it signs this browser in as these accounts.${preview.encrypted ? '' : ' It is not encrypted, so delete it afterwards and make a new backup.'}`),
    h('div', { class: 'actions' }, h('button', { type: 'button', class: 'primary', autofocus: true, onclick: () => close(true) }, 'Restore'), h('button', { type: 'button', class: 'ghost', onclick: () => close() }, 'Cancel')));
}, { label: 'Restore a backup' });

async function restore(file) {
  try {
    const envelope = await readBackupFile(file);
    const preview = envelope?.kind === ENCRYPTED_BACKUP_KIND ? await askPassword(envelope) : await call('backup.preview', { envelope, password: '' });
    if (!preview) return;
    if (!preview.count) { await call('backup.cancel'); toast('This backup holds no accounts', { bad: true }); return; }
    if (!await confirmRestore(preview)) { await call('backup.cancel'); return; }
    const { imported, known, skipped } = await call('backup.confirm', { token: preview.token });
    toast([imported ? `${plural(imported, 'account')} restored` : 'Nothing new to restore', known && `${known} already here`, skipped && `${skipped} without a sign-in`].filter(Boolean).join(', '));
  } catch (error) { oops(error); }
}

export function backupGroup() {
  const info = h('p', { class: 'hint' }), note = h('p', { class: 'hint' }, 'If this window closes when you pick a file, right-click the HotSwap button, open the side panel and restore there.');
  const input = h('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: () => { const [file] = input.files; input.value = ''; if (file) restore(file); } });
  const create = h('button', { type: 'button', onclick: createBackup }, icon('download'), 'Create'), open = h('button', { type: 'button', onclick: () => input.click() }, icon('upload'), 'Restore');
  const reminder = select({ label: 'Remind me', value: state.settings.backupReminderDays, compact: true, options: [[7, 'Every week'], [30, 'Every month'], [90, 'Every 3 months'], [0, 'Never']].map(([value, label]) => ({ value, label })), onchange: value => save({ backupReminderDays: value }) });
  show(note, chrome.runtime.getURL('').startsWith('moz-') && document.documentElement.classList.contains('popup'));
  const node = h('section', { class: 'panel group', id: 'backup' }, h('h2', {}, 'Backup'), info, h('div', { class: 'actions' }, create, open, input), note, h('div', { class: 'setting' }, h('span', { class: 'grow' }, 'Remind me'), reminder.node));
  return { node, paint: () => {
    const { meta, view, settings } = state, now = Date.now();
    text(info, meta.backupAt ? `Last backup ${ago(meta.backupAt, now)}, with ${plural(meta.backupCount || 0, 'account')}.` : 'A password-protected file with all saved accounts, for a new computer or a reset browser.');
    create.disabled = !view?.accounts.length;
    reminder.set(settings.backupReminderDays);
  }, open: () => (create.disabled ? open : create).focus(), restore: () => open.focus() };
}
