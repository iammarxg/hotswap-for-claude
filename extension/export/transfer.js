// Pulls a conversation and its files out of the claude.ai page in checked
// chunks. page(action, args) runs one step of reader.js in the source tab.
import { cleanPageSnapshot, normalizeConversation } from './data.js';

const MAX_CONVERSATION = 128 * 1024 * 1024;
const TEXT_CHUNK = 512 * 1024, FILE_CHUNK = 256 * 1024;
const BASE64_CHUNK = Math.ceil(FILE_CHUNK / 3) * 4;

export async function readSnapshot(page, chatId) {
  const meta = await page('snapshot');
  if (!Number.isSafeInteger(meta.length) || meta.length <= 0 || meta.length > MAX_CONVERSATION) throw new Error('INVALID_TRANSCRIPT_SIZE');
  const parts = [];
  let offset = 0;
  while (offset < meta.length) {
    const chunk = await page('textChunk', { offset });
    if (chunk.offset !== offset || typeof chunk.text !== 'string' || !chunk.text.length || chunk.text.length > TEXT_CHUNK) throw new Error('INVALID_TRANSCRIPT_CHUNK');
    parts.push(chunk.text);
    offset += chunk.text.length;
  }
  if (offset !== meta.length) throw new Error('INCOMPLETE_TRANSCRIPT_TRANSFER');
  await page('textAck', { offset });
  const raw = JSON.parse(parts.join('')), context = { chatId, orgId: meta.orgId, isStreaming: meta.isStreaming };
  const snapshot = meta.source === 'api' ? normalizeConversation(raw, context) : cleanPageSnapshot(raw, context);
  if (!snapshot.messages.length) throw new Error('NO_MESSAGES_RECOVERED');
  return snapshot;
}

async function* chunksOf(page) {
  let position = 0;
  for (;;) {
    const chunk = await page('fileChunk', { offset: position });
    if (chunk.offset !== position) throw new Error('FILE_OFFSET_MISMATCH');
    if (chunk.done) { if (chunk.length !== position) throw new Error('FILE_LENGTH_MISMATCH'); return; }
    if (typeof chunk.base64 !== 'string' || chunk.base64.length > BASE64_CHUNK) throw new Error('INVALID_FILE_CHUNK');
    const bytes = Uint8Array.from(atob(chunk.base64), char => char.charCodeAt(0));
    if (!bytes.length || bytes.length > FILE_CHUNK) throw new Error('INVALID_FILE_CHUNK');
    // The next chunk is only requested once the caller is done with this one.
    yield bytes;
    position += bytes.length;
  }
}

export async function openFile(page, url) {
  const { disposition, mimeType, expectedBytes } = await page('fileStart', { url });
  return { disposition, mimeType, expectedBytes, chunks: chunksOf(page) };
}

const READABLE = /^text\/|javascript|json|xml/i;
const READABLE_NAME = /\.(?:txt|md|html?|css|[cm]?js|ts|jsx|tsx|json|csv|ya?ml|xml|svg|py|sh|bat|sql)$/i;

// Adds the start of readable files, up to one shared budget. A file that cannot
// be read is marked and the conversation is used without it.
export async function addFileExcerpts(open, snapshot, urlOf, budget = 30000) {
  let remaining = budget;
  for (const file of snapshot.attachments) {
    if (remaining <= 0) break;
    const known = file.extractedText || file.inlineText;
    if (known) { remaining -= Math.min(remaining, known.length); continue; }
    if (!READABLE.test(file.mimeType || '') && !READABLE_NAME.test(file.filename)) continue;
    try {
      const decoder = new TextDecoder();
      let excerpt = '';
      for await (const bytes of (await open(urlOf(file, snapshot))).chunks) {
        excerpt += decoder.decode(bytes, { stream: true });
        if (excerpt.length >= remaining) break;
      }
      file.summaryText = excerpt.slice(0, remaining);
      remaining -= file.summaryText.length;
    } catch { file.summaryError = 'File excerpt unavailable'; }
  }
}
