// Runs inside the claude.ai page. scripting.executeScript copies this function
// as text into the MAIN world, so everything it needs has to be inside it and
// it cannot use extension APIs. It only reads: downloads and page code are
// never touched. Asking for a chunk acknowledges the one before it. Chrome drops
// the reason when an injected function fails, so problems are returned as
// { failed: 'CODE' }.
export function exportClaudeConversationInPage(options = {}) {
 return (async () => {
  const TEXT_CHUNK = 512 * 1024, FILE_CHUNK = 256 * 1024;
  const MAX_CONVERSATION = 128 * 1024 * 1024;
  const REQUEST_MS = 60000, LEASE_MS = 120000, SCAN_MS = 30 * 60000;
  const shared = window.__hotSwapExportV3 || (window.__hotSwapExportV3 = { jobs: new Map(), closed: new Map() });
  for (const [id, time] of shared.closed) if (Date.now() - time > 30 * 60000) shared.closed.delete(id);

  const action = options.action || 'snapshot', { jobId } = options;
  if (typeof jobId !== 'string' || jobId.length > 100) throw new Error('INVALID_JOB');
  let state = shared.jobs.get(jobId);

  if (action === 'release' || action === 'cancel') {
    shared.closed.set(jobId, Date.now());
    if (state) {
      state.controller.abort();
      try { await state.reader?.cancel(); } catch { /* already closed */ }
      clearTimeout(state.lease);
      shared.jobs.delete(jobId);
    }
    return { released: true };
  }
  if (shared.closed.has(jobId)) throw new Error('CANCELLED');
  const chatId = location.pathname.match(/^\/chat\/([a-zA-Z0-9_-]+)$/)?.[1];
  if (!chatId || chatId !== options.chatId) throw new Error('SOURCE_NAVIGATED');

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const check = () => {
    if (state?.controller.signal.aborted) throw new Error('CANCELLED');
    if (location.pathname !== `/chat/${chatId}`) throw new Error('SOURCE_NAVIGATED');
  };
  // A job nobody asks about any more cleans itself up.
  const touch = () => {
    clearTimeout(state.lease);
    state.lease = setTimeout(() => { state.controller.abort(); state.reader?.cancel().catch(() => {}); shared.jobs.delete(jobId); }, LEASE_MS);
  };

  async function request(url) {
    check();
    // A new request ends a partly read file, for example after a size limit.
    try { await state.reader?.cancel(); } catch { /* already closed */ }
    state.reader = null;
    state.requestController?.abort();
    state.detachRequest?.();
    const controller = new AbortController(), abort = () => controller.abort();
    state.controller.signal.addEventListener('abort', abort, { once: true });
    state.detachRequest = () => state.controller.signal.removeEventListener('abort', abort);
    state.requestController = controller;
    const timer = setTimeout(abort, REQUEST_MS);
    try {
      const response = await fetch(url, { credentials: 'include', cache: 'no-store', signal: controller.signal });
      if (!response.ok || response.status === 206) {
        response.body?.cancel().catch(() => {});
        if (response.status === 429) await sleep(Math.min(60, Math.max(1, Number(response.headers.get('Retry-After')) || 1)) * 1000);
        throw new Error(`HTTP_${response.status}`);
      }
      if (new URL(response.url || url, location.origin).origin !== location.origin) throw new Error('UNEXPECTED_FILE_ORIGIN');
      return response;
    } catch (error) {
      if (state.controller.signal.aborted) throw new Error('CANCELLED');
      if (controller.signal.aborted) throw new Error('HTTP_TIMEOUT');
      throw error;
    } finally { clearTimeout(timer); }
  }

  async function readText(response) {
    const reader = response.body.getReader(), decoder = new TextDecoder(), parts = [];
    let bytes = 0;
    state.reader = reader;
    try {
      for (;;) {
        check(); touch();
        const timer = setTimeout(() => state.requestController.abort(), REQUEST_MS);
        let next;
        try { next = await reader.read(); } finally { clearTimeout(timer); }
        if (next.done) break;
        bytes += next.value.byteLength;
        if (bytes > MAX_CONVERSATION) { await reader.cancel(); throw new Error('CONVERSATION_TOO_LARGE'); }
        parts.push(decoder.decode(next.value, { stream: true }));
      }
      parts.push(decoder.decode());
      return parts.join('');
    } finally { state.reader = null; }
  }

  // ---- Fallback: read the page itself when Claude's API does not answer ----

  const settle = (calm = 200) => new Promise(resolve => {
    let quiet;
    const observer = new MutationObserver(() => { clearTimeout(quiet); quiet = setTimeout(done, calm); });
    const cap = setTimeout(done, 1800);
    function done() { clearTimeout(quiet); clearTimeout(cap); observer.disconnect(); resolve(); }
    observer.observe(document.querySelector('[data-testid="transcript-list"]') || document.body, { childList: true, subtree: true, characterData: true });
    quiet = setTimeout(done, calm);
  });

  function serialize(node) {
    if (node.nodeType === 3) return node.textContent;
    if (node.nodeType !== 1 || node.matches('button,.sr-only,[data-message-action-bar]')) return '';
    const tag = node.tagName.toLowerCase();
    if (tag === 'pre') {
      const code = node.querySelector('code') || node, text = code.textContent;
      const fence = '`'.repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map(match => match[0].length + 1)));
      const language = [...code.classList].find(name => name.startsWith('language-'))?.slice(9) || '';
      return `\n${fence}${language}\n${text}${text.endsWith('\n') ? '' : '\n'}${fence}\n`;
    }
    if (tag === 'table') {
      const rows = [...node.querySelectorAll('tr')].map(row => [...row.querySelectorAll('th,td')].map(cell => cell.textContent.trim().replace(/\|/g, '\\|').replace(/\n/g, '<br>')));
      if (!rows.length) return '';
      return `\n${[rows[0], rows[0].map(() => '---'), ...rows.slice(1)].map(row => `| ${row.join(' | ')} |`).join('\n')}\n`;
    }
    if (tag === 'br') return '\n';
    if (tag === 'img') return '';
    const inner = [...node.childNodes].map(serialize).join('');
    if (/^h[1-6]$/.test(tag)) return `\n${'#'.repeat(Number(tag[1]))} ${inner}\n\n`;
    if (tag === 'li') return `- ${inner.trim()}\n`;
    if (['p', 'div', 'blockquote'].includes(tag)) return inner ? `${inner}\n\n` : '';
    if (tag === 'strong' || tag === 'b') return `**${inner}**`;
    if (tag === 'em' || tag === 'i') return `_${inner}_`;
    if (tag === 'code') return `\`${inner}\``;
    return inner;
  }

  async function domSnapshot(reason) {
    const scroll = document.querySelector('[data-autoscroll-container="true"]') || document.scrollingElement;
    const original = scroll.scrollTop, messages = new Map(), seenAt = new Map(), warnings = [`API_UNAVAILABLE:${reason}`];
    let expected = 0, unknownIdentity = false, ordinal = 0;
    const capture = () => {
      for (const row of document.querySelectorAll('[data-testid="transcript-row"]')) {
        const article = row.querySelector('[role="article"]') || row;
        const posinset = article.getAttribute('aria-posinset'), dataIndex = row.getAttribute('data-index');
        const position = posinset != null ? Number(posinset) : dataIndex != null ? Number(dataIndex) + 1 : NaN;
        const total = Number(article.getAttribute('aria-setsize'));
        if (total > 0) expected = Math.max(expected, total);
        const indexed = Number.isSafeInteger(position) && position > 0;
        if (!indexed) unknownIdentity = true;
        const id = indexed ? `dom:${position}` : `unidentified:${ordinal++}`;
        const body = row.querySelector('[data-testid="user-message"],.font-claude-response-body,[data-testid="assistant-message"]') || article;
        const attachments = [...row.querySelectorAll('[data-testid="file-card-block"],[data-testid="file-thumbnail"]')].map((card, index) => ({
          id: `${id}:file:${index}`, source: 'unresolved', status: 'pending', messageIds: [id],
          filename: (card.querySelector('[data-testid="file-card-open"]')?.textContent || card.querySelector('button')?.textContent || 'attachment').trim(),
        }));
        if (indexed) seenAt.set(position, scroll.scrollTop);
        // Keep copies, not elements: rows are recycled, and one can show more later.
        messages.set(id, { id, order: indexed ? position : messages.size, role: row.getAttribute('data-perf-row') === 'human' ? 'user' : 'assistant', text: serialize(body).trim(), attachmentIds: attachments.map(item => item.id), attachments });
        if (row.getAttribute('data-perf-row-streaming') === 'true') warnings.push('ONGOING_GENERATION');
      }
    };
    let reachedEnd = false;
    try {
      scroll.scrollTop = 0;
      await settle();
      const started = Date.now();
      let previous = -1, stable = 0;
      while (Date.now() - started < SCAN_MS) {
        check(); touch(); capture();
        const end = Math.max(0, scroll.scrollHeight - scroll.clientHeight);
        if (scroll.scrollTop >= end - 2) {
          await settle(); capture();
          stable = Math.abs(scroll.scrollTop - previous) <= 2 ? stable + 1 : 0;
          if (stable >= 2) { reachedEnd = true; break; }
        }
        previous = scroll.scrollTop;
        scroll.scrollTop = Math.min(end, scroll.scrollTop + Math.max(100, scroll.clientHeight * 0.7));
        await settle();
      }
      // A busy computer draws rows late. Look again, longer, where some are missing.
      for (const calm of reachedEnd && !unknownIdentity ? [400, 800] : []) {
        const gaps = Array.from({ length: Math.min(expected, 100000) }, (_, index) => index + 1).filter(position => !messages.has(`dom:${position}`));
        for (const position of gaps.slice(0, 30)) {
          let near = position;
          while (near > 0 && !seenAt.has(near)) near--;
          for (const step of [0, 0.5, 1]) {
            if (messages.has(`dom:${position}`)) break;
            check(); touch();
            scroll.scrollTop = (seenAt.get(near) || 0) + step * scroll.clientHeight;
            await settle(calm);
            capture();
          }
        }
      }
    } finally { scroll.scrollTop = original; }
    const ordered = [...messages.values()].sort((a, b) => a.order - b.order);
    const contiguous = expected > 0 && ordered.length === expected && ordered.every((message, index) => message.order === index + 1);
    const complete = reachedEnd && contiguous && !unknownIdentity && !warnings.includes('ONGOING_GENERATION');
    if (!complete) warnings.push('DOM_COVERAGE_UNVERIFIED');
    return {
      source: 'dom', title: document.title.replace(/\s*-\s*Claude.*$/, ''), url: location.href, chatId, orgId: options.orgId || '', exportedAt: new Date().toISOString(),
      messages: ordered.map(({ attachments, ...message }) => message), attachments: ordered.flatMap(message => message.attachments), warnings: [...new Set(warnings)],
      completeness: { complete, expectedMessages: expected || null, capturedMessages: ordered.length },
    };
  }

  // ---- Actions ----

  if (action === 'snapshot') {
    if (state) throw new Error('JOB_ALREADY_STARTED');
    state = { controller: new AbortController(), textOffset: 0, orgId: options.orgId, reader: null };
    shared.jobs.set(jobId, state);
    touch();
    try {
      // The page already loaded this conversation, so its own request names the
      // organization it belongs to. The cookie can point somewhere else.
      const observed = performance.getEntriesByType('resource').map(item => item.name).find(url => url.includes(`/chat_conversations/${chatId}?`));
      const observedOrg = observed && new URL(observed).pathname.match(/^\/api\/organizations\/([^/]+)\/chat_conversations\//)?.[1];
      if (observedOrg && options.orgId && observedOrg !== options.orgId) throw new Error('SOURCE_ACCOUNT_CHANGED');
      state.orgId = observedOrg || options.orgId;
      if (!/^[a-zA-Z0-9_-]+$/.test(state.orgId || '')) throw new Error('ORGANIZATION_UNAVAILABLE');
      state.conversationUrl = `${location.origin}/api/organizations/${encodeURIComponent(state.orgId)}/chat_conversations/${chatId}?tree=True&rendering_mode=messages&render_all_tools=true&include_inline_comparison=true&renders_source_card=true&consistency=strong`;
      const response = await request(state.conversationUrl);
      if (Number(response.headers.get('Content-Length')) > MAX_CONVERSATION) throw new Error('CONVERSATION_TOO_LARGE');
      state.text = await readText(response);
      if (state.text.length > MAX_CONVERSATION) throw new Error('CONVERSATION_TOO_LARGE');
      const payload = JSON.parse(state.text);
      if (payload.uuid !== chatId || !Array.isArray(payload.chat_messages)) throw new Error('INVALID_CONVERSATION');
      state.source = 'api'; state.leafId = payload.current_leaf_message_uuid; state.updatedAt = payload.updated_at;
    } catch (error) {
      if (state.controller.signal.aborted || error.message === 'SOURCE_ACCOUNT_CHANGED') throw error;
      state.source = 'dom';
      state.text = JSON.stringify(await domSnapshot(/^HTTP_\d+$/.test(error.message) ? error.message : 'RESPONSE_UNAVAILABLE'));
    }
    touch();
    return { length: state.text.length, orgId: state.orgId || options.orgId || '', source: state.source, isStreaming: !!document.querySelector('[data-perf-row-streaming="true"],button[aria-label="Stop response"]') };
  }

  if (!state) throw new Error('JOB_EXPIRED');
  check(); touch();

  if (action === 'ping') return { alive: true };

  if (action === 'textChunk') {
    if (state.lastTextChunk?.offset === options.offset) return state.lastTextChunk;
    if (options.offset !== state.textOffset) throw new Error('CHUNK_OFFSET_MISMATCH');
    const offset = state.textOffset, text = state.text.slice(offset, offset + TEXT_CHUNK);
    state.textOffset += text.length;
    state.lastTextChunk = { offset, text, done: state.textOffset === state.text.length };
    return state.lastTextChunk;
  }

  if (action === 'textAck') {
    if (options.offset !== state.textOffset || !state.lastTextChunk?.done) throw new Error('CHUNK_OFFSET_MISMATCH');
    state.text = '';
    state.lastTextChunk = null;
    return { acknowledged: options.offset };
  }

  if (action === 'verify') {
    if (state.source !== 'api') return { unchanged: location.pathname === `/chat/${chatId}` };
    const payload = JSON.parse(await readText(await request(state.conversationUrl)));
    return { unchanged: payload.uuid === chatId && payload.current_leaf_message_uuid === state.leafId && payload.updated_at === state.updatedAt };
  }

  if (action === 'fileStart') {
    const url = new URL(options.url), org = encodeURIComponent(state.orgId);
    const upload = url.pathname.startsWith(`/api/organizations/${org}/files/`) && url.pathname.endsWith('/contents');
    const generated = url.pathname === `/api/organizations/${org}/conversations/${chatId}/wiggle/download-file`;
    if (url.origin !== location.origin || !(upload || generated)) throw new Error('INVALID_FILE_SOURCE');
    const response = await request(url.href);
    const disposition = response.headers.get('Content-Disposition') || '';
    if (!/^attachment\b/i.test(disposition)) throw new Error('NOT_AN_ATTACHMENT');
    const size = response.headers.get('X-Served-File-Size') || (!response.headers.get('Content-Encoding') && response.headers.get('Content-Length'));
    state.reader = response.body.getReader(); state.pending = new Uint8Array(0); state.fileOffset = 0; state.lastFileChunk = null;
    return { disposition, mimeType: response.headers.get('Content-Type'), expectedBytes: size && /^\d+$/.test(size) ? Number(size) : null };
  }

  if (action === 'fileChunk') {
    if (state.lastFileChunk?.offset === options.offset) return state.lastFileChunk;
    if (options.offset !== state.fileOffset || !state.reader) throw new Error('CHUNK_OFFSET_MISMATCH');
    const timer = setTimeout(() => state.requestController.abort(), REQUEST_MS);
    try {
      while (!state.pending.length) {
        const next = await state.reader.read();
        if (next.done) { state.reader = null; state.lastFileChunk = { offset: state.fileOffset, done: true, length: state.fileOffset }; return state.lastFileChunk; }
        state.pending = next.value;
      }
      const bytes = state.pending.subarray(0, FILE_CHUNK), offset = state.fileOffset;
      state.pending = state.pending.subarray(bytes.length);
      let binary = '';
      for (let index = 0; index < bytes.length; index += 8192) binary += String.fromCharCode(...bytes.subarray(index, index + 8192));
      state.fileOffset += bytes.length;
      state.lastFileChunk = { offset, done: false, base64: btoa(binary) };
      return state.lastFileChunk;
    } catch {
      throw new Error(state.controller.signal.aborted ? 'CANCELLED' : 'FILE_READ_INTERRUPTED');
    } finally { clearTimeout(timer); }
  }
  throw new Error('UNKNOWN_EXPORT_ACTION');
 })().catch(error => ({ failed: String(error?.message || 'READ_FAILED') }));
}
