// Turns untrusted Claude responses into one plain conversation shape. No
// browser or account access.
export function safeFilename(value) {
  // Invisible formatting characters go too: Firefox refuses names with them.
  let name = String(value || 'file').split(/[\\/]/).pop().replace(/[\x00-\x1f\x7f<>:"|?*]/g, '-').replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '');
  if (/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(name)) name = `_${name}`;
  if (name.length > 180) {
    const ext = name.match(/\.[^.]{1,16}$/)?.[0] || '';
    name = name.slice(0, 180 - ext.length).replace(/[\ud800-\udbff]$/, '') + ext;
  }
  return name || 'file';
}

// A chat or account name as part of a file name. A slash in it is no folder.
export const titleName = (title, max = 80) => safeFilename(String(title || 'Claude chat').replace(/[\\/]+/g, '-')).slice(0, max).replace(/[\ud800-\udbff. ]+$/, '');

export function downloadFilename(header, fallback) {
  const encoded = /filename\*\s*=\s*([^;]+)/i.exec(header || '');
  if (encoded) {
    try { return safeFilename(decodeURIComponent(encoded[1].trim().replace(/^"|"$/g, '').replace(/^[^']*'[^']*'/, ''))); } catch { /* use the plain name */ }
  }
  const ordinary = /filename\s*=\s*(?:"((?:\\.|[^"\\])*)"|([^;]+))/i.exec(header || '');
  return safeFilename(ordinary ? (ordinary[1] ?? ordinary[2]).replace(/\\(.)/g, '$1').trim() : fallback);
}

export function attachmentUrl(file, snapshot) {
  if (!snapshot.orgId || !snapshot.chatId) throw new Error('Missing source identity');
  const org = encodeURIComponent(snapshot.orgId), chat = encodeURIComponent(snapshot.chatId);
  // Blob uploads live in the conversation's own file system; asking for them by
  // file id answers 404.
  if ((file.source === 'generated' || (file.source === 'upload' && file.fileKind === 'blob')) && file.filePath) return `https://claude.ai/api/organizations/${org}/conversations/${chat}/wiggle/download-file?path=${encodeURIComponent(file.filePath.replace(/^computer:\/\//, ''))}`;
  if (file.source === 'upload' && file.fileUuid) return `https://claude.ai/api/organizations/${org}/files/${encodeURIComponent(file.fileUuid)}/contents`;
  if (file.source === 'direct') {
    const url = new URL(file.url, 'https://claude.ai');
    if (url.origin === 'https://claude.ai' && url.pathname.startsWith('/api/')) return url.href;
  }
  throw new Error('Original file URL unavailable');
}

const ARTIFACT_EXTENSIONS = { 'text/html': '.html', 'image/svg+xml': '.svg', 'application/vnd.ant.react': '.jsx', 'text/markdown': '.md' };
const ROOT_MESSAGE = /^00000000-0000-[04]000-[08]000-000000000000$/;

export function normalizeConversation(payload, context = {}) {
  if (!payload || !Array.isArray(payload.chat_messages) || payload.uuid !== context.chatId) throw new Error('Conversation identity or schema mismatch');
  const warnings = [];
  const warn = code => { if (!warnings.includes(code)) warnings.push(code); };
  if (context.isStreaming) warn('ONGOING_GENERATION');

  const byId = new Map();
  for (const message of payload.chat_messages) {
    if (!message || typeof message.uuid !== 'string' || byId.has(message.uuid)) { warn('INVALID_MESSAGE_ID'); continue; }
    byId.set(message.uuid, message);
  }
  // Walk from the newest message to the first one: that is the branch on screen.
  const chain = [], seen = new Set();
  let id = payload.current_leaf_message_uuid;
  if (!byId.has(id)) warn('MISSING_CURRENT_LEAF');
  while (byId.has(id)) {
    if (seen.has(id)) { warn('CYCLIC_MESSAGE_PARENTS'); break; }
    seen.add(id);
    const message = byId.get(id);
    chain.push(message);
    id = message.parent_message_uuid;
  }
  chain.reverse();
  if (chain.length && id && !ROOT_MESSAGE.test(id)) warn('MISSING_PARENT_MESSAGE');

  const files = new Map();
  const addFile = (descriptor, messageId) => {
    const file = { ...descriptor, filename: safeFilename(descriptor.filename), status: 'pending', messageIds: [messageId] };
    file.id = file.source === 'upload' ? `upload:${file.fileUuid}` : file.source === 'generated' ? `generated:${file.filePath}` : `direct:${file.url || `${messageId}:${file.filename}`}`;
    const existing = files.get(file.id);
    if (existing) {
      if (!existing.messageIds.includes(messageId)) existing.messageIds.push(messageId);
      return existing.id;
    }
    files.set(file.id, file);
    return file.id;
  };

  const messages = chain.map((message, order) => {
    if (message.truncated) warn('TRUNCATED_MESSAGE');
    const blocks = Array.isArray(message.content) ? message.content.filter(block => block && typeof block === 'object') : [];
    const visible = block => !block.hidden && !block.thinking_hidden;
    const text = blocks.filter(block => block.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n\n') || (typeof message.text === 'string' ? message.text : '');
    const thoughts = blocks.filter(block => block.type === 'thinking' && visible(block) && typeof block.thinking === 'string').map(block => block.thinking).join('\n\n');
    if (blocks.some(block => visible(block) && (block.truncated || (block.type === 'text' && typeof block.start_timestamp === 'string' && block.stop_timestamp === null)))) warn('UNFINISHED_OR_TRUNCATED_CONTENT');

    const attachmentIds = [];
    for (const upload of [...(message.files || []), ...(message.attachments || [])]) {
      const candidate = upload.file_uuid || upload.uuid || upload.id;
      const fileUuid = typeof candidate === 'string' && /^[a-zA-Z0-9_-]{1,200}$/.test(candidate) ? candidate : null;
      const size = upload.size_bytes ?? upload.file_size;
      const extractedText = typeof upload.extracted_content === 'string' ? upload.extracted_content : '';
      const path = typeof upload.path === 'string' ? upload.path.replace(/^computer:\/\//, '') : '';
      const filePath = upload.file_kind === 'blob' && path.startsWith('/mnt/user-data/uploads/') && !path.split('/').some(part => part === '.' || part === '..') ? path : null;
      if (fileUuid) attachmentIds.push(addFile({ source: 'upload', fileUuid, fileKind: upload.file_kind || null, filePath, filename: upload.file_name || upload.filename || 'file', mimeType: upload.mime_type || upload.file_type || '', expectedBytes: Number.isSafeInteger(size) && size >= 0 ? size : null, extractedText }, message.uuid));
      else attachmentIds.push(addFile({ source: 'unresolved', filename: upload.file_name || upload.filename || 'attachment', extractedText }, message.uuid));
    }
    for (const block of blocks) {
      if (block.type === 'tool_use' && ['artifacts', 'artifact'].includes(block.name) && typeof block.input?.content === 'string') {
        const input = block.input;
        const extension = ARTIFACT_EXTENSIONS[input.type] || (typeof input.language === 'string' && /^[a-z0-9]+$/i.test(input.language) ? `.${input.language}` : '.txt');
        const name = String(input.title || input.id || 'artifact');
        attachmentIds.push(addFile({ source: 'inline', filename: /\.[a-z0-9]{1,12}$/i.test(name) ? name : name + extension, mimeType: input.type || 'text/plain', inlineText: input.content }, message.uuid));
      }
      if (block.type === 'tool_result' && Array.isArray(block.content)) {
        for (const resource of block.content) {
          if (resource?.type !== 'local_resource') continue;
          const path = typeof resource.file_path === 'string' ? resource.file_path.replace(/^computer:\/\//, '') : '';
          attachmentIds.push(addFile({ source: path ? 'generated' : 'unresolved', filePath: path, filename: path.split('/').pop() || resource.name || 'file', mimeType: resource.mime_type || '', expectedBytes: null }, message.uuid));
        }
      }
      if (!['text', 'thinking', 'tool_use', 'tool_result'].includes(block.type)) warn('UNSUPPORTED_CONTENT_BLOCK');
    }
    return { id: message.uuid, parentId: message.parent_message_uuid, order, role: message.sender === 'human' ? 'user' : 'assistant', text, thought: thoughts ? { text: thoughts } : null, attachmentIds: [...new Set(attachmentIds)] };
  });

  const attachments = [...files.values()];
  for (const file of attachments) {
    if (file.source === 'generated' && file.messageIds.length > 1) file.note = 'Repeated path: the server provides its currently available contents; historical revisions are not independently identified.';
  }
  return {
    title: String(payload.name || 'Claude conversation'), url: `https://claude.ai/chat/${context.chatId}`, chatId: context.chatId, orgId: context.orgId,
    leafId: payload.current_leaf_message_uuid, updatedAt: payload.updated_at || null, exportedAt: new Date().toISOString(), source: 'api', messages, attachments, warnings,
    completeness: { complete: warnings.length === 0, expectedMessages: chain.length, capturedMessages: messages.length },
  };
}

// The page fallback also crosses a trust boundary, so its shape is rebuilt
// instead of used as it came.
export function cleanPageSnapshot(raw, context = {}) {
  if (!raw || !Array.isArray(raw.messages) || !Array.isArray(raw.attachments) || raw.chatId !== context.chatId) throw new Error('Conversation identity or schema mismatch');
  const text = (value, max) => typeof value === 'string' ? value.slice(0, max) : '';
  return {
    title: text(raw.title, 500) || 'Claude conversation', url: `https://claude.ai/chat/${context.chatId}`, chatId: context.chatId, orgId: context.orgId || '', leafId: null, updatedAt: null, exportedAt: new Date().toISOString(), source: 'dom',
    messages: raw.messages.map((message, order) => ({ id: text(message?.id, 100) || `dom:${order + 1}`, parentId: null, order, role: message?.role === 'user' ? 'user' : 'assistant', text: text(message?.text, 50000000), thought: null, attachmentIds: Array.isArray(message?.attachmentIds) ? message.attachmentIds.filter(item => typeof item === 'string') : [] })),
    attachments: raw.attachments.map((file, index) => ({ id: text(file?.id, 200) || `dom-file:${index}`, source: 'unresolved', filename: safeFilename(text(file?.filename, 400)), status: 'pending', messageIds: Array.isArray(file?.messageIds) ? file.messageIds.filter(item => typeof item === 'string') : [] })),
    warnings: Array.isArray(raw.warnings) ? raw.warnings.filter(item => typeof item === 'string').map(item => item.slice(0, 100)) : ['DOM_COVERAGE_UNVERIFIED'],
    completeness: { complete: raw.completeness?.complete === true, expectedMessages: Number.isSafeInteger(raw.completeness?.expectedMessages) ? raw.completeness.expectedMessages : null, capturedMessages: raw.messages.length },
  };
}

export function summaryFileSection(snapshot, limit = 30000) {
  let remaining = limit;
  const parts = [];
  for (const file of snapshot.attachments) {
    const text = file.summaryText || file.extractedText || file.inlineText;
    if (typeof text !== 'string' || !text || remaining <= 0) continue;
    const excerpt = text.slice(0, remaining);
    parts.push(`--- File excerpt: ${file.filename} ---\n${excerpt}`);
    remaining -= excerpt.length;
  }
  return parts.length ? `\n\n--- ATTACHED FILE EXCERPTS ---\n${parts.join('\n\n')}` : '';
}

// Reports hold metadata only, even when file contents were left out.
const REPORT_KEYS = ['id', 'source', 'fileUuid', 'fileKind', 'filePath', 'filename', 'mimeType', 'expectedBytes', 'sizeBytes', 'status', 'messageIds', 'localPath', 'error', 'note'];
export function attachmentReport(file) {
  return Object.fromEntries(REPORT_KEYS.filter(key => Object.hasOwn(file, key)).map(key => [key, file[key]]));
}

export function buildExportMarkdown(snapshot) {
  const lines = [`# ${snapshot.title}`, '', `Source: ${snapshot.url}`, `Exported: ${snapshot.exportedAt}`, ''];
  if (!snapshot.completeness?.complete || snapshot.attachments.some(file => file.status === 'failed')) lines.push('> INCOMPLETE EXPORT: some content or files are missing. A ZIP export lists them in export-report.json.', '');
  const files = new Map(snapshot.attachments.map(file => [file.id, file]));
  for (const message of snapshot.messages) {
    lines.push(`## ${message.role === 'user' ? 'You' : 'Claude'}`, '');
    if (message.thought?.text) lines.push('<details><summary>Thinking</summary>', '', message.thought.text, '', '</details>', '');
    if (message.text) lines.push(message.text, '');
    for (const id of message.attachmentIds || []) {
      const file = files.get(id);
      if (!file) continue;
      const label = file.filename.replace(/[\\[\]]/g, '\\$&');
      if (file.status === 'saved' && file.localPath) lines.push(`- [${label}](${encodeURI(file.localPath).replace(/[()#?]/g, char => `%${char.charCodeAt(0).toString(16)}`)})`);
      else lines.push(`- ${label} (${file.status === 'skipped' || file.status === 'pending' ? 'file not included' : `unavailable: ${file.error || 'not recovered'}`})`);
    }
    lines.push('---', '');
  }
  return lines.join('\n');
}
