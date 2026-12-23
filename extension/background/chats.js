// Chats of any saved account for the dashboard. Titles and text pass through to
// the page that asked and are never stored.
import { isId } from '../core/cookies.js';
import { normalizeConversation } from '../export/data.js';
import { withAccess } from './access.js';
import { switchTo } from './accounts.js';
import { claude } from './claude.js';
import { fail } from './serial.js';

const text = (value, max) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';

function clean(chat) {
  if (!isId(chat?.uuid)) return null;
  return {
    id: chat.uuid, title: text(chat.name, 300) || 'Untitled chat', updatedAt: Date.parse(chat.updated_at) || 0, createdAt: Date.parse(chat.created_at) || 0,
    model: text(chat.model, 80), starred: chat.is_starred === true, archived: chat.is_archived === true, project: text(chat.project?.name, 120) || null,
  };
}

export const listChats = ({ id, offset = 0 }) => withAccess(id, async ({ profile, org }) => {
  if (!Number.isInteger(offset) || offset < 0 || offset > 100000) throw fail('Invalid position.', 'range');
  const body = await claude.chats(profile, org, { limit: 100, offset });
  const list = Array.isArray(body) ? body : Array.isArray(body?.data) ? body.data : [];
  return { chats: list.map(clean).filter(Boolean), more: body?.has_more === true };
});

export const searchChats = ({ id, query }) => withAccess(id, async ({ profile, org }) => {
  const words = text(query, 500);
  if (words.length < 2) throw fail('Type at least two letters.', 'short');
  const body = await claude.search(profile, org, words);
  return { chats: (Array.isArray(body?.data) ? body.data : []).map(item => { const chat = clean(item?.conversation); return chat && { ...chat, snippet: text(item.matched_snippet?.text, 400) }; }).filter(Boolean) };
});

export const readChat = ({ id, chat }) => withAccess(id, async ({ profile, org }) => {
  if (!isId(chat)) throw fail('Unknown chat.', 'missing');
  const snapshot = normalizeConversation(await claude.chat(profile, org, chat), { chatId: chat, orgId: org });
  // Extension messages end at 64 MB. The export in the chat itself has no such limit.
  if (JSON.stringify(snapshot).length > 48 * 1024 * 1024) throw fail('This chat is too large here. Open it and export it from there.', 'too-large');
  return snapshot;
});

export async function openChat({ id, chat, ...answers }) {
  if (!isId(chat)) throw fail('Unknown chat.', 'missing');
  return switchTo(id, { ...answers, path: `/chat/${chat}` });
}
