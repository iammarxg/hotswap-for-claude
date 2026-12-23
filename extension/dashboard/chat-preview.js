// Reads one chat of any account without switching to it.
import { ago, plural } from '../core/format.js';
import { parseMarkdown, toNodes } from '../core/markdown.js';
import { FORMATS } from '../core/transcript.js';
import { titleName } from '../export/data.js';
import { decide } from '../ui/actions.js';
import { busy } from '../ui/controls.js';
import { copyText, fill, h, icon, saveFile, show } from '../ui/dom.js';
import { dialog, menu, oops, toast } from '../ui/overlay.js';
import { iconButton } from '../ui/parts.js';
import { call } from '../ui/rpc.js';

const RECENT = 40;

function message(item, files) {
  const names = item.attachmentIds.map(id => files.get(id)?.filename).filter(Boolean), mine = item.role === 'user';
  return h('article', { class: `turn ${mine ? 'mine' : ''}` }, h('h3', {}, mine ? 'You' : 'Claude'),
    item.thought?.text && h('details', { class: 'thought' }, h('summary', {}, 'Thinking'), h('div', { class: 'prose' }, toNodes(parseMarkdown(item.thought.text), document))),
    mine ? h('p', { class: 'said' }, item.text || '(no text)') : h('div', { class: 'prose' }, item.text ? toNodes(parseMarkdown(item.text), document) : h('p', { class: 'muted' }, '(no text)')),
    names.length > 0 && h('p', { class: 'row wrap tight' }, names.map(name => h('span', { class: 'badge' }, name))));
}

export async function openChat(chat) {
  try {
    const result = await decide(answers => call('chats.open', { id: chat.account, chat: chat.id, ...answers }), 'open it');
    if (result) toast(result.already ? 'Opened in Claude' : `Switched to ${chat.label} and opened the chat`);
    return !!result;
  } catch (error) { oops(error); return false; }
}

export function preview(chat) {
  return dialog(close => {
    const body = h('div', { class: 'reading', tabIndex: 0, role: 'region', ariaLabel: 'Conversation' }, h('div', { class: 'row muted' }, h('span', { class: 'spinner' }), 'Reading the chat')), count = h('span');
    const go = h('button', { type: 'button', class: 'primary', autofocus: true, onclick: () => busy(go, async () => { if (await openChat(chat)) close(); }) }, icon('go'), 'Open in Claude');
    const copy = h('button', { type: 'button', onclick: async () => toast(await copyText(FORMATS.markdown.build(snapshot)) ? 'Copied as Markdown' : 'The browser did not allow copying.') }, icon('copy'), 'Copy');
    const save = h('button', { type: 'button', onclick: () => menu(save, Object.values(FORMATS).map(({ name, ext, type, build }) => ({ label: name, icon: 'file', run: () => saveFile(`${titleName(chat.title, 90)}.${ext}`, type, build(snapshot)) })), { label: 'Save as' }) }, icon('download'), 'Save as…');
    let snapshot = null;
    show(copy, false);
    show(save, false);
    call('chats.read', { id: chat.account, chat: chat.id }).then(result => {
      snapshot = result;
      for (const file of snapshot.attachments) file.status = 'skipped';
      const files = new Map(snapshot.attachments.map(file => [file.id, file])), all = snapshot.messages, late = all.slice(-RECENT);
      const earlier = all.length > late.length && h('button', { type: 'button', class: 'compact', onclick: event => event.target.replaceWith(...all.slice(0, -RECENT).map(item => message(item, files))) }, `Show ${plural(all.length - late.length, 'earlier message')}`);
      fill(body, !snapshot.completeness.complete && h('p', { class: 'hint' }, 'Part of this chat could not be read here.'), earlier, all.length ? late.map(item => message(item, files)) : h('p', { class: 'muted' }, 'This chat has no messages yet.'));
      count.textContent = ` · ${plural(all.length, 'message')}`;
      show(copy, all.length);
      show(save, all.length);
    }, error => fill(body, h('p', { class: 'error-text' }, error.message)));
    return h('div', { class: 'stack' }, h('header', { class: 'row', style: 'align-items:flex-start' }, h('div', { class: 'grow' }, h('h2', {}, chat.title), h('p', { class: 'muted small' }, [chat.label, chat.project, ago(chat.updatedAt)].filter(Boolean).join(' · '), count)), iconButton('close', 'Close', () => close())), body, h('div', { class: 'actions' }, go, copy, save));
  }, { wide: true, label: chat.title });
}
