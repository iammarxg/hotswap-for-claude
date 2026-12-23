// The pretend claude.ai as a real HTTPS site for installed browsers: pages with
// a message box, a sign-in page, the API, files and streamed answers. Browsers
// send every other address here as well, so nothing ever leaves the computer and
// a test sees who else was contacted.
import https from 'node:https';
import { selfSigned } from './cert.mjs';
import { answer, sessionIn } from './claude.mjs';

const escape = text => String(text).replace(/[&<>"]/g, sign => `&#${sign.charCodeAt(0)};`);
const MONTH = 28 * 86400;

// The composer takes a paste the way the live one does: long text becomes a card.
const COMPOSER = `<div class="tiptap ProseMirror" role="textbox" contenteditable="true" data-testid="chat-input"></div><script>
const box = document.querySelector('[data-testid="chat-input"]');
box.addEventListener('paste', event => { event.preventDefault(); const text = event.clipboardData.getData('text/plain');
  if (text.length > 4000) { const card = document.createElement('div'); card.dataset.testid = 'file-thumbnail'; card.dataset.text = text; card.textContent = 'Pasted text, ' + text.split('\\n').length + ' lines'; box.before(card); }
  else { const line = document.createElement('p'); line.textContent = text; box.append(line); } });
</script>`;
const page = (title, body) => `<!doctype html><meta charset="utf-8"><title>${escape(title)}</title><style>body{font:15px system-ui;margin:2rem auto;max-width:40rem;background:#262624;color:#eee}[data-testid=chat-input]{min-height:5rem;border:1px solid #555;border-radius:12px;padding:1rem;margin-top:2rem}article{margin:1rem 0;white-space:pre-wrap}</style>${body}`;

export async function startSite(people) {
  const tls = selfSigned(['claude.ai', '*.claude.ai']);
  // files: path or id -> { bytes, name, size }. short: files whose first answer
  // is cut off. slow holds file answers back and down makes the API fail while
  // they are true. hold: ({ path, session }) => a promise an API answer waits
  // for. pages: chat id -> HTML instead of the usual page.
  // others: host -> ({ path, method, headers, body }) => { status, json, text, headers }.
  const site = { people, requests: [], notFound: [], files: new Map(), short: new Set(), slow: false, down: false, hold: null, pages: new Map(), renew: new Map(), others: new Map(), outside: [] };
  const server = https.createServer(tls, async (request, response) => {
    const url = new URL(request.url, 'https://claude.ai'), { cookie } = request.headers, session = sessionIn(cookie), who = people.find(item => item.session === session && !item.ended);
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString(), type = request.headers['sec-fetch-dest'], host = (request.headers.host || '').replace(/:\d+$/, '');
    if (host !== 'claude.ai') {
      const call = { host, path: url.pathname + url.search, method: request.method, headers: request.headers, body, origin: request.headers.origin || null }, handler = site.others.get(host);
      site.outside.push(call);
      const { status = 200, json, text = '', headers = {} } = handler ? await handler(call) : { status: 404 };
      response.writeHead(status, { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'content-type': json ? 'application/json' : 'text/plain', ...headers });
      return response.end(json ? JSON.stringify(json) : text);
    }
    site.requests.push({ path: url.pathname, query: url.search, session, method: request.method, page: type === 'document', origin: request.headers.origin || null });
    const send = (status, content, headers = {}) => { response.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...headers }); response.end(content); };

    const enter = /^\/sign-in\/(\d+)$/.exec(url.pathname);
    if (enter) {
      const next = people[Number(enter[1]) - 1], common = `Domain=.claude.ai; Path=/; Max-Age=${MONTH}; Secure; SameSite=Lax`;
      return send(302, '', { location: '/new', 'set-cookie': [`sessionKey=${next.session}; HttpOnly; ${common}`, `lastActiveOrg=${next.org}; ${common}`, `anthropic-device-id=device-${next.session}; ${common}`] });
    }
    if (!url.pathname.startsWith('/api/')) {
      if (url.pathname === '/favicon.ico') return send(204, '');
      if (url.pathname === '/login') return send(200, page('Sign in - Claude', `<h1>Sign in</h1>${people.map((item, index) => `<p><a id="person${index + 1}" href="/sign-in/${index + 1}">${escape(item.account.email_address)}</a></p>`).join('')}`));
      if (!who) return send(302, '', { location: '/login' });
      const chat = /^\/chat\/([\w-]+)$/.exec(url.pathname)?.[1], known = chat && who.full?.[chat];
      if (chat && !known) { site.notFound.push({ session, path: url.pathname }); return send(404, page('Not found - Claude', '<h1>This chat could not be found</h1>')); }
      if (site.pages.has(chat)) return send(200, page(`${known.name} - Claude`, site.pages.get(chat)));
      if (url.pathname === '/manual.bin') return send(200, 'an ordinary download', { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="manual.bin"' });
      if (known) return send(200, page(`${known.name} - Claude`, `<main data-autoscroll-container="true"><div data-testid="transcript-list">${known.chat_messages.slice(-2).map(message => `<article>${escape(message.content[0].text)}</article>`).join('')}</div></main>${COMPOSER}`));
      return send(200, page('Claude', `<h1>Hello, ${escape(who.account.full_name)}</h1>${COMPOSER}`));
    }

    if (/\/completion$/.test(url.pathname) && who) {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      const [session5h, week] = who.usage.limits, windowOf = item => ({ status: 'within_limit', resets_at: Math.floor(Date.parse(item?.resets_at || Date.now() + 3600000) / 1000), utilization: (item?.percent || 0) / 100 });
      response.write('event: message_start\ndata: {"type":"message_start"}\n\n');
      response.write(`event: message_limit\ndata: ${JSON.stringify({ type: 'message_limit', message_limit: { type: 'within_limit', windows: { '5h': windowOf(who.free?.session || session5h), '7d': windowOf(who.free?.weekly || week) } } })}\n\n`);
      return response.end('event: message_stop\ndata: {"type":"message_stop"}\n\n');
    }
    const file = /\/files\/([\w-]+)\/contents$/.exec(url.pathname)?.[1] || (url.pathname.endsWith('/wiggle/download-file') && url.searchParams.get('path'));
    if (file && who) {
      while (site.slow) await new Promise(resolve => setTimeout(resolve, 50));
      const { bytes, name = file.split('/').pop(), size = bytes?.length } = site.files.get(file) || {};
      return bytes ? send(200, site.short.delete(file) ? bytes.subarray(0, 4) : bytes, { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="${name}"`, 'x-served-file-size': String(size) }) : send(404, 'missing');
    }
    await site.hold?.({ path: url.pathname, session });
    if (site.down) return send(503, 'temporarily unavailable');
    const { status, json } = answer(people, { url: url.href, cookie, body }), lines = site.renew.get(session);
    send(status, JSON.stringify(json), { 'content-type': 'application/json', ...(lines && status === 200 ? { 'set-cookie': lines } : {}) });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  site.port = server.address().port;
  site.close = () => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); };
  return site;
}
