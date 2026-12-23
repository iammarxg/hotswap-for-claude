// Turns one normalized conversation into the formats people save or paste.
import { escapeHtml, parseMarkdown, toHtml } from './markdown.js';

import { buildExportMarkdown as toMarkdown } from '../export/data.js';

export { toMarkdown };

const speaker = message => message.role === 'user' ? 'You' : 'Claude';
const isPartial = snapshot => !snapshot.completeness?.complete || snapshot.attachments.some(file => file.status === 'failed');
const filesOf = snapshot => new Map(snapshot.attachments.map(file => [file.id, file]));

export function toText(snapshot) {
  const files = filesOf(snapshot);
  const lines = [snapshot.title, snapshot.url, `Exported ${snapshot.exportedAt}`, ''];
  if (isPartial(snapshot)) lines.push('INCOMPLETE EXPORT: some content or files could not be read.', '');
  for (const message of snapshot.messages) {
    lines.push(`${speaker(message)}:`, message.text || '(no text)');
    const names = (message.attachmentIds || []).map(id => files.get(id)?.filename).filter(Boolean);
    if (names.length) lines.push(`[Files: ${names.join(', ')}]`);
    lines.push('');
  }
  return lines.join('\n');
}

export function toJson(snapshot) {
  const files = filesOf(snapshot);
  return JSON.stringify({
    format: 'hotswap-conversation', version: 1, title: snapshot.title, url: snapshot.url, exportedAt: snapshot.exportedAt, updatedAt: snapshot.updatedAt || null,
    complete: !isPartial(snapshot), warnings: snapshot.warnings || [],
    messages: snapshot.messages.map(message => ({
      id: message.id, role: message.role, text: message.text, ...(message.thought?.text ? { thinking: message.thought.text } : {}),
      files: (message.attachmentIds || []).map(id => files.get(id)).filter(Boolean).map(file => ({ name: file.filename, type: file.mimeType || null, bytes: file.sizeBytes ?? file.expectedBytes ?? null })),
    })),
  }, null, 2);
}

const PAGE_STYLE = `:root{color-scheme:light dark;--bg:#fff;--text:#0a0a0a;--muted:#6b6b6b;--soft:#f2f2f2;--line:rgba(0,0,0,.1)}@media(prefers-color-scheme:dark){:root{--bg:#000;--text:#fafafa;--muted:#8a8a8a;--soft:#141414;--line:rgba(255,255,255,.12)}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:16px/1.65 Inter,system-ui,-apple-system,"Segoe UI",sans-serif;overflow-wrap:anywhere}main{max-width:46rem;margin:0 auto;padding:3.5rem 1.25rem 6rem}
header{border-bottom:1px solid var(--line);padding-bottom:1.5rem;margin-bottom:2rem}h1{font-size:1.75rem;line-height:1.2;letter-spacing:-.025em;margin:0 0 .5rem}header p,.who,figcaption,.files{color:var(--muted);font-size:.8125rem;margin:0}a{color:inherit;text-underline-offset:3px}
article{margin:0 0 2rem}.who{font-weight:500;margin-bottom:.35rem}.you .body{background:var(--soft);border-radius:16px;padding:.85rem 1.1rem;white-space:pre-wrap}.you .body p{margin:0}
.body>:first-child{margin-top:0}.body>:last-child{margin-bottom:0}h3,h4,h5,h6{line-height:1.3;letter-spacing:-.015em;margin:1.6em 0 .5em}pre{background:var(--soft);border-radius:10px;padding:.9rem 1rem;overflow-x:auto;margin:0}code{font:.875em/1.6 ui-monospace,"Cascadia Code",Menlo,Consolas,monospace}p code,li code,td code{background:var(--soft);border-radius:5px;padding:.12em .35em}
figure{margin:1.1em 0}figcaption{margin-bottom:.3rem}blockquote{margin:1.1em 0;padding-left:1rem;border-left:2px solid var(--line);color:var(--muted)}.table{overflow-x:auto;margin:1.1em 0}table{border-collapse:collapse;font-size:.9375rem}th,td{border-bottom:1px solid var(--line);padding:.45rem .9rem .45rem 0;text-align:left;vertical-align:top}hr{border:0;border-top:1px solid var(--line);margin:2em 0}
.task{list-style:none;margin-left:-1.4rem}.box{display:inline-block;width:1rem;height:1rem;border:1px solid var(--muted);border-radius:4px;font-size:.7rem;line-height:1rem;text-align:center;margin-right:.45rem;vertical-align:-.1rem}details{color:var(--muted);margin-bottom:.8rem}summary{cursor:pointer;font-size:.875rem}.files{margin-top:.6rem}.warn{border:1px solid;border-radius:10px;padding:.7rem 1rem;margin-bottom:2rem}
@media print{main{padding:0}pre{white-space:pre-wrap}}`;

export function toWebPage(snapshot) {
  const files = filesOf(snapshot);
  const body = snapshot.messages.map(message => {
    const names = (message.attachmentIds || []).map(id => files.get(id)?.filename).filter(Boolean);
    const thinking = message.thought?.text ? `<details><summary>Thinking</summary>${toHtml(parseMarkdown(message.thought.text))}</details>` : '';
    const content = message.role === 'user' ? `<p>${escapeHtml(message.text)}</p>` : toHtml(parseMarkdown(message.text));
    return `<article class="${message.role === 'user' ? 'you' : 'claude'}"><p class="who">${speaker(message)}</p>${thinking}<div class="body">${content}</div>${names.length ? `<p class="files">Files: ${names.map(escapeHtml).join(', ')}</p>` : ''}</article>`;
  }).join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${escapeHtml(snapshot.title)}</title>
<style>${PAGE_STYLE}</style>
</head>
<body><main>
<header><h1>${escapeHtml(snapshot.title)}</h1><p><a href="${escapeHtml(snapshot.url)}">Open in Claude</a> · Exported ${escapeHtml(new Date(snapshot.exportedAt).toLocaleString())} · ${snapshot.messages.length} messages</p></header>
${isPartial(snapshot) ? '<p class="warn">Incomplete export: some content or files could not be read.</p>' : ''}
${body}
</main></body>
</html>
`;
}

// The formats with one file per chat.
export const FORMATS = {
  markdown: { name: 'Markdown', ext: 'md', type: 'text/markdown', build: toMarkdown },
  html: { name: 'Web page', ext: 'html', type: 'text/html', build: toWebPage },
  json: { name: 'JSON', ext: 'json', type: 'application/json', build: toJson },
  text: { name: 'Plain text', ext: 'txt', type: 'text/plain', build: toText },
};

// Transcript for an AI prompt or a paste. When it must be shortened, keep the
// opening request and as much of the end as fits, and say what was left out.
export function toPrompt(snapshot, limit = Infinity) {
  const parts = snapshot.messages.map(message => `${message.role === 'user' ? 'User' : 'Claude'}: ${message.text || '(no text)'}`);
  const size = parts.reduce((sum, part) => sum + part.length + 2, 0);
  if (size <= limit || parts.length < 3) {
    const whole = parts.join('\n\n');
    return { text: whole.length > limit ? `${whole.slice(0, Math.floor(limit * 0.3))}\n\n[…]\n\n${whole.slice(-Math.floor(limit * 0.65))}` : whole, omitted: 0, shortened: whole.length > limit };
  }
  const cut = (value, max) => value.length > max ? `${value.slice(0, max)} […]` : value;
  const first = cut(parts[0], Math.floor(limit * 0.2));
  let room = limit - first.length - 80;
  const kept = [];
  for (let index = parts.length - 1; index > 0 && room > 0; index--) {
    if (parts[index].length > room) { if (!kept.length) kept.unshift(`[…] ${parts[index].slice(-room)}`); break; }
    kept.unshift(parts[index]); room -= parts[index].length + 2;
  }
  const omitted = parts.length - 1 - kept.length;
  return { text: [first, ...(omitted ? [`[${omitted} messages left out]`] : []), ...kept].join('\n\n'), omitted, shortened: true };
}

// A handoff without any AI provider: the opening request, the files, and the
// most recent exchange in full. Nothing leaves the browser.
export function offlineHandoff(snapshot, limit = 24000) {
  const files = snapshot.attachments.map(file => file.filename);
  const asked = snapshot.messages.filter(message => message.role === 'user' && message.text).map(message => message.text.trim().split('\n')[0].slice(0, 160));
  const lines = [`# Handoff: ${snapshot.title}`, '', `${snapshot.messages.length} messages, from ${snapshot.url}`, ''];
  if (files.length) lines.push('## Files', ...files.slice(0, 40).map(name => `- ${name}`), ...(files.length > 40 ? [`- and ${files.length - 40} more`] : []), '');
  if (asked.length > 2) lines.push('## What I asked, in order', ...asked.slice(0, 60).map((line, index) => `${index + 1}. ${line}`), '');
  const used = lines.join('\n').length;
  const transcript = toPrompt(snapshot, Math.max(4000, limit - used));
  lines.push(transcript.omitted ? `## Conversation (${transcript.omitted} middle messages left out)` : '## Conversation', '', transcript.text);
  return lines.join('\n');
}
