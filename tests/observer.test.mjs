import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const read = name => readFile(new URL(`../extension/content/${name}`, import.meta.url), 'utf8');
const [observer, bridge] = await Promise.all([read('usage-observer.js'), read('bridge.js')]);
const ANSWER = 'https://claude.ai/api/organizations/org-1/chat_conversations/c/completion';

async function page(respond) {
  const sent = [];
  const native = async (...args) => respond(...args), window = { fetch: native, location: { origin: 'https://claude.ai' }, postMessage: (message, target) => sent.push({ message: JSON.parse(JSON.stringify(message)), target }) };
  const context = vm.createContext({ window, URL, TextDecoder, JSON });
  vm.runInContext(observer, context);
  const settle = () => new Promise(resolve => setTimeout(resolve, 20));
  return { window, context, sent, settle, native };
}
const stream = (text, size = 5) => new Response(new ReadableStream({ start(controller) { const bytes = new TextEncoder().encode(text); for (let at = 0; at < bytes.length; at += size) controller.enqueue(bytes.slice(at, at + size)); controller.close(); } }), { headers: { 'content-type': 'text/event-stream' } });
const refusal = body => new Response(JSON.stringify(body), { status: 429, headers: { 'content-type': 'application/json' } });

test('usage is read from an answer, while the page gets every byte itself', async () => {
  const text = 'event: completion\r\ndata: {"type":"text","text":"message_limit é"}\r\n\r\ndata: {"type":"message_limit","message_limit":{"windows":{"5h":{"utilization":0.424,"resets_at":1893456000},"7d":{"percent":12,"resets_at":"2030-01-07T00:00:00.000Z"}}}}\n\n';
  const { window, sent, settle } = await page(() => stream(text));
  assert.equal(await (await window.fetch(ANSWER, { method: 'POST' })).text(), text);
  await settle();
  assert.deepEqual(sent, [{ target: 'https://claude.ai', message: { type: 'HotSwapUsage', orgId: 'org-1', windows: { session: { percentage: 42.4, resetsAt: 1893456000000 }, weekly: { percentage: 12, resetsAt: 1893974400000 } } } }]);
});

test('a refused message marks the window that is full, not the others', async () => {
  const cases = [
    [{ error: { message_limit: { windows: { '5h': { status: 'exceeded_limit', resets_at: 1893456000 }, '7d': { status: 'within_limit', utilization: 0.3 } } } } }, [100, 30]],
    [{ error: { message: JSON.stringify({ type: 'exceeded_limit', representativeClaim: 'seven_day', windows: { '5h': { utilization: 0.5 }, '7d': { utilization: 0.99 } } }) } }, [50, 100]],
    [{ error: { message_limit: { windows: [{ kind: 'session', resets_at: 1893456000 }] } } }, [100, undefined]],
  ];
  for (const [body, expected] of cases) {
    const { window, sent, settle } = await page(() => refusal(body));
    assert.equal((await window.fetch(ANSWER)).status, 429);
    await settle();
    assert.deepEqual([sent[0].message.windows.session?.percentage, sent[0].message.windows.weekly?.percentage], expected, JSON.stringify(body));
  }
});

test('other traffic, broken data and errors pass through untouched', async () => {
  const limit = 'data: {"message_limit":{"windows":{"5h":{"utilization":0.1}}}}\n\n';
  for (const [url, answer] of [['https://claude.ai/api/organizations/org-1/usage', () => stream(limit)], ['https://evil.example/api/organizations/x/completion', () => stream(limit)], [ANSWER, () => new Response('{}')], [ANSWER, () => refusal({ error: { message: 'Slow down' } })], [ANSWER, () => stream('data: {"message_limit": broken\n\n')], [ANSWER, () => stream('data: {"message_limit":{"windows":{"5h":{"utilization":"lots"}}}}\n\n')]]) {
    const { window, sent, settle } = await page(answer);
    await (await window.fetch(url)).text();
    await settle();
    assert.deepEqual(sent, [], url);
  }
  const { window } = await page(() => { throw new TypeError('Failed to fetch'); });
  await assert.rejects(window.fetch(ANSWER), /Failed to fetch/);
});

test('the script installs once, accepts every kind of address and leaves downloads alone', async () => {
  const click = () => {}, create = () => {}, seen = [], native = async (...args) => { seen.push(args); return new Response('ok'); };
  const window = { fetch: native, location: { origin: 'https://claude.ai' }, postMessage() {} };
  const context = vm.createContext({ window, URL, TextDecoder, JSON, HTMLAnchorElement: { prototype: { click } }, document: { createElement: create } });
  vm.runInContext(observer, context);
  const patched = window.fetch;
  vm.runInContext(observer, context);
  assert.equal(window.fetch, patched);
  assert.equal(context.HTMLAnchorElement.prototype.click, click);
  assert.equal(context.document.createElement, create);
  for (const input of ['/api/x', new URL('https://claude.ai/a'), new Request('https://claude.ai/b'), undefined]) await window.fetch(input, 'extra');
  assert.deepEqual(seen.map(args => args[1]), ['extra', 'extra', 'extra', 'extra']);
});

test('the bridge passes two plain windows and nothing else', () => {
  const messages = [], listeners = new Set(), window = { location: { origin: 'https://claude.ai' }, addEventListener: (type, listener) => listeners.add(listener), removeEventListener: (type, listener) => listeners.delete(listener) };
  const runtime = { id: 'x', sendMessage: async message => { messages.push(JSON.parse(JSON.stringify(message))); } }, context = vm.createContext({ window, chrome: { runtime } });
  vm.runInContext(bridge, context);
  const post = (data, extra = {}) => { for (const listener of listeners) listener({ source: window, origin: 'https://claude.ai', data, ...extra }); };
  const good = { type: 'HotSwapUsage', orgId: 'org-1', windows: { session: { percentage: 5, resetsAt: 9, secret: 'x' }, weekly: null, cookie: 'x' }, extra: 'x' };
  post(good);
  assert.deepEqual(messages, [{ cmd: 'usage.stream', orgId: 'org-1', windows: { session: { percentage: 5, resetsAt: 9 }, weekly: null } }]);
  post(good, { source: {} }); post(good, { origin: 'https://evil.example' }); post(null); post({ type: 'other' });
  post({ ...good, orgId: '../x' }); post({ ...good, windows: { session: { percentage: '5' } } }); post({ ...good, windows: null });
  assert.equal(messages.length, 1);
  runtime.id = undefined;
  post(good);
  assert.deepEqual([messages.length, listeners.size], [1, 0], 'an outdated copy goes quiet');
});
