// Several chats in one ZIP, from any mix of accounts. It holds the text only:
// original files can be read from an open chat, not from here.
import { FORMATS } from '../core/transcript.js';
import { titleName } from '../export/data.js';
import { SimpleZip } from '../export/zip.js';
import { call } from '../ui/rpc.js';

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const day = time => time ? new Date(time).toLocaleDateString('sv-SE') : '';

async function read(chat) {
  for (let attempt = 0; ; attempt++) {
    try { return await call('chats.read', { id: chat.account, chat: chat.id }); } catch (error) {
      if (attempt >= 2 || !['busy', 'server', 'offline'].includes(error.code)) throw error;
      await pause(3000 * (attempt + 1));
    }
  }
}

// chats: { id, title, updatedAt, account, label }. report(done) returns false to
// stop; what was read until then is still saved.
export async function exportChats(chats, format, report) {
  const zip = new SimpleZip(), { ext, build } = FORMATS[format], saved = [], failed = [], used = new Set();
  for (const [index, chat] of chats.entries()) {
    if (report(index) === false) break;
    try {
      const snapshot = await read(chat);
      for (const file of snapshot.attachments) file.status = 'skipped';
      const name = `${titleName(chat.label, 60)}/${`${day(chat.updatedAt)} ${titleName(chat.title, 90)}`.trim()}`;
      let path = name;
      for (let copy = 2; used.has(path.toLowerCase()); copy++) path = `${name} (${copy})`;
      used.add(path.toLowerCase());
      await zip.add(`${path}.${ext}`, build(snapshot));
      saved.push({ chat, path: `${path}.${ext}`, complete: snapshot.completeness.complete });
    } catch (error) { failed.push({ chat, reason: error.message }); }
  }
  const link = path => encodeURI(path).replace(/[()#?]/g, sign => `%${sign.charCodeAt(0).toString(16)}`), plain = value => value.replace(/[\\[\]]/g, '\\$&');
  await zip.add('index.md', ['# Claude chats', '', `Exported ${new Date().toLocaleString()} with HotSwap. Text only, without the original files.`, '',
    ...saved.map(({ chat, path, complete }) => `- [${plain(chat.title)}](${link(path)}), ${plain(chat.label)}, ${day(chat.updatedAt)}${complete ? '' : ' (part of it could not be read)'}`),
    ...(failed.length ? ['', '## Not saved', '', ...failed.map(({ chat, reason }) => `- ${plain(chat.title)}, ${plain(chat.label)}: ${reason}`)] : []), ''].join('\n'));
  return { blob: zip.toBlob(), saved: saved.length, failed };
}
