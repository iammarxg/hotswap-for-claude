// Small Markdown reader for previews and web page exports. It produces plain
// data, so untrusted text can only ever become text nodes or escaped strings.
const WINDOW = 4000; // How far to look for a closing mark; keeps long input linear.
const MAX_DEPTH = 8;

const safeUrl = value => {
  try { const url = new URL(value); return ['https:', 'http:', 'mailto:'].includes(url.protocol) ? url.href : null; } catch { return null; }
};

export function parseInline(source, depth = 0) {
  const out = [];
  let plain = '', at = 0;
  const flush = () => { if (plain) { out.push({ t: 'text', s: plain }); plain = ''; } };
  const push = node => { flush(); out.push(node); };
  const closing = (mark, from) => {
    const end = Math.min(source.length, from + WINDOW);
    for (let index = source.indexOf(mark, from); index !== -1 && index < end; index = source.indexOf(mark, index + 1)) {
      if (index > from && !/\s/.test(source[index - 1]) && source[index - 1] !== '\\') return index;
    }
    return -1;
  };
  while (at < source.length) {
    const char = source[at];
    if (char === '\\' && at + 1 < source.length && /[\\`*_{}[\]()#+\-.!|~<>$]/.test(source[at + 1])) { plain += source[at + 1]; at += 2; continue; }
    if (char === '`') {
      let run = 1;
      while (source[at + run] === '`') run++;
      const mark = '`'.repeat(run);
      let end = source.indexOf(mark, at + run);
      while (end !== -1 && source[end + run] === '`') { while (source[end] === '`') end++; end = source.indexOf(mark, end); }
      if (end !== -1 && end - at < WINDOW) {
        const code = source.slice(at + run, end);
        push({ t: 'code', s: /^ .* $/s.test(code) && code.trim() ? code.slice(1, -1) : code });
        at = end + run; continue;
      }
      plain += mark; at += run; continue;
    }
    if (depth < MAX_DEPTH) {
      const two = source.slice(at, at + 2);
      const before = at ? source[at - 1] : ' ', word = /[\p{L}\p{N}]/u;
      if ((two === '**' || two === '__' || two === '~~') && source[at + 2] && !/\s/.test(source[at + 2]) && !(two === '__' && word.test(before))) {
        const end = closing(two, at + 2);
        if (end !== -1) { push({ t: two === '~~' ? 's' : 'b', c: parseInline(source.slice(at + 2, end), depth + 1) }); at = end + 2; continue; }
      } else if ((char === '*' || char === '_') && two !== '**' && two !== '__' && source[at + 1] && !/\s/.test(source[at + 1]) && !(char === '_' && word.test(before))) {
        let end = closing(char, at + 1);
        while (end !== -1 && (source[end + 1] === char || (char === '_' && word.test(source[end + 1] || ' ')))) end = end - at > WINDOW ? -1 : closing(char, end + 2);
        if (end !== -1) { push({ t: 'i', c: parseInline(source.slice(at + 1, end), depth + 1) }); at = end + 1; continue; }
      }
      const image = char === '!' && source[at + 1] === '[';
      if (char === '[' || image) {
        const start = at + (image ? 2 : 1), limit = Math.min(source.length, start + WINDOW);
        let level = 1, end = start;
        for (; end < limit; end++) { if (source[end] === '\\') end++; else if (source[end] === '[') level++; else if (source[end] === ']' && --level === 0) break; }
        if (level === 0 && source[end + 1] === '(') {
          let close = end + 2, parens = 1;
          for (; close < limit; close++) { if (source[close] === '(') parens++; else if (source[close] === ')' && --parens === 0) break; else if (source[close] === '\n') break; }
          if (parens === 0) {
            const href = safeUrl(source.slice(end + 2, close).trim().replace(/\s+["'(].*$/s, '').replace(/^<|>$/g, ''));
            const label = parseInline(source.slice(start, end), depth + 1);
            if (href) push({ t: 'a', href, c: label.length ? label : [{ t: 'text', s: href }] });
            else { flush(); out.push(...label); }
            at = close + 1; continue;
          }
        }
      }
    }
    if (char === 'h' && /^https?:\/\//.test(source.slice(at, at + 8)) && !/[\w/]/.test(at ? source[at - 1] : ' ')) {
      const found = /^https?:\/\/[^\s<>"'`\\^{|}]{1,2000}/.exec(source.slice(at, at + 2010))?.[0].replace(/[.,;:!?*_)\]]+$/, '');
      const href = found && safeUrl(found);
      if (href) { push({ t: 'a', href, c: [{ t: 'text', s: found }] }); at += found.length; continue; }
    }
    if (char === '\n') { if (/ {2}$/.test(plain)) { plain = plain.trimEnd(); push({ t: 'br' }); } else plain += '\n'; at++; continue; }
    plain += char; at++;
  }
  flush();
  return out;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^`]*)$/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])(\s+|$)(.*)$/;
const DIVIDER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const cells = line => {
  const parts = [];
  let cell = '', code = false;
  const body = line.trim().replace(/^\|/, '');
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '\\' && body[i + 1] === '|') { cell += '|'; i++; continue; }
    if (body[i] === '`') code = !code;
    if (body[i] === '|' && !code) { parts.push(cell.trim()); cell = ''; } else cell += body[i];
  }
  if (cell.trim()) parts.push(cell.trim());
  return parts;
};

export function parseMarkdown(source, depth = 0) {
  const lines = String(source).replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let at = 0;
  while (at < lines.length) {
    const line = lines[at];
    if (!line.trim()) { at++; continue; }
    const fence = FENCE.exec(line);
    if (fence) {
      const body = [];
      const end = new RegExp(`^ {0,3}${fence[1][0] === '`' ? '`' : '~'}{${fence[1].length},}\\s*$`);
      for (at++; at < lines.length && !end.test(lines[at]); at++) body.push(lines[at]);
      at++;
      blocks.push({ t: 'pre', lang: fence[2].trim().split(/\s+/)[0].slice(0, 30), s: body.join('\n') });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) { blocks.push({ t: 'h', n: heading[1].length, c: parseInline(heading[2]) }); at++; continue; }
    if (RULE.test(line)) { blocks.push({ t: 'hr' }); at++; continue; }
    if (/^ {0,3}>/.test(line) && depth < MAX_DEPTH) {
      const body = [];
      for (; at < lines.length && (/^ {0,3}>/.test(lines[at]) || (lines[at].trim() && !ITEM.test(lines[at]) && !FENCE.test(lines[at]) && !HEADING.test(lines[at]))); at++) body.push(lines[at].replace(/^ {0,3}> ?/, ''));
      blocks.push({ t: 'quote', c: parseMarkdown(body.join('\n'), depth + 1) });
      continue;
    }
    if (line.includes('|') && lines[at + 1]?.includes('-') && DIVIDER.test(lines[at + 1])) {
      const head = cells(line), align = cells(lines[at + 1]).map(cell => /^:.*:$/.test(cell) ? 'center' : /:$/.test(cell) ? 'right' : null);
      const rows = [];
      for (at += 2; at < lines.length && lines[at].includes('|') && lines[at].trim(); at++) rows.push(cells(lines[at]).slice(0, head.length).map(cell => parseInline(cell)));
      blocks.push({ t: 'table', align, head: head.map(cell => parseInline(cell)), rows });
      continue;
    }
    const item = ITEM.exec(line);
    if (item && depth < MAX_DEPTH) {
      const ordered = /\d/.test(item[2]), base = item[1].length, items = [];
      while (at < lines.length) {
        const next = ITEM.exec(lines[at]);
        if (!next || next[1].length > base + 1 || next[1].length < base || /\d/.test(next[2]) !== ordered) break;
        const inset = next[1].length + next[2].length + Math.min(4, Math.max(1, next[3].length));
        const body = [next[4]];
        for (at++; at < lines.length; at++) {
          if (!lines[at].trim()) {
            const after = lines.slice(at + 1, at + 3).find(value => value.trim());
            if (after && after.search(/\S/) > base) { body.push(''); continue; }
            break;
          }
          const indent = lines[at].search(/\S/);
          if (indent <= base + 1 && (ITEM.test(lines[at]) || FENCE.test(lines[at]) || HEADING.test(lines[at]) || RULE.test(lines[at]))) break;
          body.push(lines[at].slice(Math.min(indent, inset)));
        }
        const task = /^\[([ xX])\]\s+/.exec(body[0]);
        if (task) body[0] = body[0].slice(task[0].length);
        items.push({ task: task ? task[1] !== ' ' : null, c: parseMarkdown(body.join('\n'), depth + 1) });
        let skip = at;
        while (skip < lines.length && !lines[skip].trim()) skip++;
        const following = skip > at && ITEM.exec(lines[skip] || '');
        if (following && following[1].length >= base && following[1].length <= base + 1) at = skip;
      }
      blocks.push({ t: 'list', ordered, start: ordered ? Number.parseInt(item[2], 10) : null, items });
      continue;
    }
    const body = [line.replace(/^ {0,3}/, '')];
    for (at++; at < lines.length && lines[at].trim() && !FENCE.test(lines[at]) && !HEADING.test(lines[at]) && !RULE.test(lines[at]) && !/^ {0,3}>/.test(lines[at]) && !(ITEM.test(lines[at]) && depth < MAX_DEPTH); at++) body.push(lines[at]);
    blocks.push({ t: 'p', c: parseInline(body.join('\n')) });
  }
  return blocks;
}

export const escapeHtml = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

const inlineHtml = nodes => nodes.map(node => {
  if (node.t === 'text') return escapeHtml(node.s);
  if (node.t === 'code') return `<code>${escapeHtml(node.s)}</code>`;
  if (node.t === 'br') return '<br>';
  if (node.t === 'a') return `<a href="${escapeHtml(node.href)}" rel="noreferrer noopener">${inlineHtml(node.c)}</a>`;
  const tag = { b: 'strong', i: 'em', s: 's' }[node.t];
  return `<${tag}>${inlineHtml(node.c)}</${tag}>`;
}).join('');

export function toHtml(blocks) {
  return blocks.map(node => {
    if (node.t === 'p') return `<p>${inlineHtml(node.c)}</p>`;
    if (node.t === 'h') return `<h${Math.min(6, node.n + 2)}>${inlineHtml(node.c)}</h${Math.min(6, node.n + 2)}>`;
    if (node.t === 'pre') return `<figure>${node.lang ? `<figcaption>${escapeHtml(node.lang)}</figcaption>` : ''}<pre><code>${escapeHtml(node.s)}</code></pre></figure>`;
    if (node.t === 'hr') return '<hr>';
    if (node.t === 'quote') return `<blockquote>${toHtml(node.c)}</blockquote>`;
    if (node.t === 'table') {
      const cell = (tag, content, index) => `<${tag}${node.align[index] ? ` style="text-align:${node.align[index]}"` : ''}>${inlineHtml(content)}</${tag}>`;
      return `<div class="table"><table><thead><tr>${node.head.map((content, i) => cell('th', content, i)).join('')}</tr></thead><tbody>${node.rows.map(row => `<tr>${row.map((content, i) => cell('td', content, i)).join('')}</tr>`).join('')}</tbody></table></div>`;
    }
    const items = node.items.map(item => {
      const tight = item.c.length && item.c[0].t === 'p' ? inlineHtml(item.c[0].c) + toHtml(item.c.slice(1)) : toHtml(item.c);
      return `<li${item.task === null ? '' : ' class="task"'}>${item.task === null ? '' : `<span class="box" role="img" aria-label="${item.task ? 'Done' : 'To do'}">${item.task ? '✓' : ''}</span>`}${tight}</li>`;
    }).join('');
    return node.ordered ? `<ol${node.start !== 1 ? ` start="${node.start}"` : ''}>${items}</ol>` : `<ul>${items}</ul>`;
  }).join('\n');
}

// Same tree as DOM nodes, for the summary preview.
export function toNodes(blocks, doc) {
  const el = (tag, children = [], props = {}) => { const node = Object.assign(doc.createElement(tag), props); node.append(...children); return node; };
  const inline = nodes => nodes.map(node => {
    if (node.t === 'text') return doc.createTextNode(node.s);
    if (node.t === 'code') return el('code', [node.s]);
    if (node.t === 'br') return el('br');
    if (node.t === 'a') return el('a', inline(node.c), { href: node.href, target: '_blank', rel: 'noreferrer noopener' });
    return el({ b: 'strong', i: 'em', s: 's' }[node.t], inline(node.c));
  });
  return blocks.map(node => {
    if (node.t === 'p') return el('p', inline(node.c));
    if (node.t === 'h') return el(`h${Math.min(6, node.n + 2)}`, inline(node.c));
    if (node.t === 'pre') return el('pre', [el('code', [node.s])]);
    if (node.t === 'hr') return el('hr');
    if (node.t === 'quote') return el('blockquote', toNodes(node.c, doc));
    if (node.t === 'table') return el('table', [el('thead', [el('tr', node.head.map(cell => el('th', inline(cell))))]), el('tbody', node.rows.map(row => el('tr', row.map(cell => el('td', inline(cell))))))]);
    const list = el(node.ordered ? 'ol' : 'ul', node.items.map(item => {
      const body = item.c.length && item.c[0].t === 'p' ? [...inline(item.c[0].c), ...toNodes(item.c.slice(1), doc)] : toNodes(item.c, doc);
      return item.task === null ? el('li', body) : el('li', [el('span', [item.task ? '✓' : ''], { className: 'box' }), ...body], { className: 'task' });
    }));
    if (node.ordered && node.start !== 1) list.start = node.start;
    return list;
  });
}
