import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRequest, cleanBase, cleanConnection, generate, inputLimit, listModels, originPattern, parseModels, pickModel, PROVIDERS, providerOf, sortModels } from '../extension/core/providers.js';

const KEY = 'sk-synthetic-key-0123456789';
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const events = (list, { crlf = false, split = 0 } = {}) => {
  const text = list.map(item => `data: ${typeof item === 'string' ? item : JSON.stringify(item)}${crlf ? '\r\n\r\n' : '\n\n'}`).join('');
  const bytes = new TextEncoder().encode(text), size = split || bytes.length;
  return new Response(new ReadableStream({ start(controller) { for (let at = 0; at < bytes.length; at += size) controller.enqueue(bytes.slice(at, at + size)); controller.close(); } }), { headers: { 'content-type': 'text/event-stream' } });
};
const connect = (provider, extra = {}) => cleanConnection({ id: 'test', provider, model: 'test-model', ...extra });
const ask = (connection, answer, extra = {}) => generate({ connection, key: KEY, prompt: 'Hello', fetch: async (url, init) => answer(url, init), ...extra });
const chat = (...parts) => [...parts.map(content => ({ choices: [{ delta: { content } }], model: 'real-model' })), { choices: [{ delta: {}, finish_reason: 'stop' }] }, '[DONE]'];

test('every provider is reached over https, or on this computer, with a list of its own', () => {
  assert.ok(PROVIDERS.length >= 15);
  assert.equal(new Set(PROVIDERS.map(item => item.id)).size, PROVIDERS.length);
  for (const provider of PROVIDERS) {
    if (provider.custom) continue;
    const url = new URL(provider.base);
    assert.ok(url.protocol === 'https:' || (provider.local && url.hostname === 'localhost'), provider.id);
    assert.equal(cleanBase(provider.base), provider.base);
    if (!provider.local) assert.equal(new URL(provider.keys).protocol, 'https:');
  }
});

test('addresses: normal forms are accepted, anything risky is refused', () => {
  assert.equal(cleanBase(' https://llm.example.com/v1/chat/completions '), 'https://llm.example.com/v1');
  assert.equal(cleanBase('http://localhost:8080/v1/'), 'http://localhost:8080/v1');
  assert.equal(originPattern('http://localhost:8080/v1'), 'http://localhost/*');
  assert.equal(originPattern('https://llm.example.com:8443/v1'), 'https://llm.example.com/*');
  for (const bad of ['', 'example.com', 'http://example.com/v1', 'ftp://example.com', 'https://user:pass@example.com', 'javascript:alert(1)', 'http://localhost.evil.com']) assert.throws(() => cleanBase(bad), bad);
  assert.equal(cleanConnection({ id: 'x', provider: 'openai', base: 'https://evil.example/v1' }).base, 'https://api.openai.com/v1', 'a known provider keeps its address');
  assert.equal(cleanConnection({ id: 'x', provider: 'custom', base: 'http://evil.example' }), null);
  assert.equal(cleanConnection({ id: '../x', provider: 'openai' }), null);
});

test('keys travel in headers only, never in an address or body', () => {
  for (const provider of PROVIDERS) {
    const { url, init } = buildRequest(connect(provider.id, provider.custom ? { base: 'https://llm.example.com/v1' } : {}), KEY, 'Hello');
    assert.ok(!url.includes(KEY) && !init.body.includes(KEY), provider.id);
    assert.ok(Object.values(init.headers).some(value => value.includes(KEY)), provider.id);
  }
  const claude = buildRequest(connect('claude', { model: 'claude-opus-5-6', output: 128000, effort: true }), KEY, 'Hello'), body = JSON.parse(claude.init.body);
  assert.deepEqual([body.max_tokens, body.output_config, body.fallbacks, claude.init.headers['anthropic-beta']], [32000, { effort: 'medium' }, 'default', 'server-side-fallback-2026-07-01']);
  assert.ok(!('temperature' in body) && !('thinking' in body));
});

test('OpenAI-style streams: split bytes, both line endings, part lists and plain JSON answers', async () => {
  const connection = connect('openai');
  for (const options of [{}, { crlf: true }, { split: 1 }, { split: 7, crlf: true }]) {
    const seen = [], result = await ask(connection, () => events(chat('Hél', 'lo ', '世界'), options), { onText: text => seen.push(text) });
    assert.deepEqual(result, { text: 'Héllo 世界', model: 'real-model', cut: false });
    assert.equal(seen.at(-1), 'Héllo 世界');
  }
  assert.equal((await ask(connection, () => events(chat([{ type: 'thinking', thinking: 'hidden' }, { type: 'text', text: 'Shown' }])))).text, 'Shown');
  assert.equal((await ask(connection, () => json({ choices: [{ message: { content: 'Whole' }, finish_reason: 'length' }] }))).cut, true);
});

test('Gemini and Claude streams, with thinking left out', async () => {
  const gemini = await ask(connect('gemini', { model: 'gemini-x' }), url => { assert.match(url, /models\/gemini-x:streamGenerateContent\?alt=sse$/); return events([{ candidates: [{ content: { parts: [{ text: 'secret thought', thought: true }, { text: 'One ' }] } }], modelVersion: 'gemini-x-001' }, { candidates: [{ content: { parts: [{ text: 'two' }] }, finishReason: 'STOP' }] }]); });
  assert.deepEqual(gemini, { text: 'One two', model: 'gemini-x-001', cut: false });
  const stream = [{ type: 'message_start', message: { model: 'claude-opus-5-6' } }, { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'no' } }, { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Yes' } }, { type: 'message_delta', delta: { stop_reason: 'end_turn' } }, { type: 'message_stop' }];
  assert.deepEqual(await ask(connect('claude', { model: 'claude-opus-5-6' }), () => events(stream)), { text: 'Yes', model: 'claude-opus-5-6', cut: false });
});

test('Claude: a refused fallback header is dropped once, a refusal is never shown as an answer', async () => {
  const connection = connect('claude', { model: 'claude-opus-5-6' }), bodies = [];
  const answer = async (url, init) => { bodies.push(JSON.parse(init.body)); return bodies.length === 1 ? json({ error: { type: 'invalid_request_error', message: 'Unexpected value for the anthropic-beta header' } }, 400) : events([{ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Fine' } }, { type: 'message_delta', delta: { stop_reason: 'end_turn' } }]); };
  assert.equal((await ask(connection, answer)).text, 'Fine');
  assert.deepEqual(bodies.map(body => body.fallbacks), ['default', undefined]);
  await assert.rejects(ask(connection, () => events([{ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Partial' } }, { type: 'message_delta', delta: { stop_reason: 'refusal' } }])), { code: 'refused' });
  const switched = await ask(connection, () => events([{ type: 'message_start', message: { model: 'claude-opus-5-6' } }, { type: 'content_block_delta', delta: { type: 'text_delta', text: 'A' } }, { type: 'content_block_start', content_block: { type: 'fallback', to: { model: 'claude-opus-4-8' } } }, { type: 'content_block_delta', delta: { type: 'text_delta', text: 'B' } }, { type: 'message_delta', delta: { stop_reason: 'end_turn' } }]));
  assert.deepEqual([switched.text, switched.model], ['AB', 'claude-opus-4-8']);
});

test('errors get a clear reason and never repeat the key', async () => {
  const cases = [
    [401, { error: { message: `Incorrect API key provided: ${KEY}` } }, 'key'], [400, { error: { message: 'API key not valid' } }, 'key'], [402, {}, 'credit'], [429, { error: { message: 'You exceeded your current quota' } }, 'credit'],
    [429, { error: { message: 'slow down' } }, 'busy'], [400, { error: { message: 'maximum context length is 8192 tokens' } }, 'too-long'], [413, {}, 'too-long'], [404, { error: { message: `no model for ${KEY}` } }, 'model'],
    [403, { error: { message: `denied ${KEY}` } }, 'denied'], [500, {}, 'server'], [418, { detail: [{ msg: 'teapot' }] }, 'request'],
  ];
  for (const [status, body, code] of cases) {
    const error = await ask(connect('openai'), () => json(body, status)).then(() => null, problem => problem);
    assert.equal(error.code, code, `${status} ${JSON.stringify(body)}`);
    assert.ok(!error.message.includes(KEY), error.message);
  }
  await assert.rejects(ask(connect('openai'), () => events([{ error: { message: 'Rate limit', code: 429 } }])), { code: 'busy' });
  await assert.rejects(ask(connect('claude'), () => events([{ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }])), { code: 'server' });
  await assert.rejects(ask(connect('openai'), () => events(chat('  '))), { code: 'empty' });
  await assert.rejects(ask(connect('ollama'), () => { throw new TypeError('Failed to fetch'); }), { code: 'offline', message: /Start it on this computer/ });
});

test('stopping and silence end a stream', async () => {
  const forever = signal => new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"a"}}]}\n\n')); signal.addEventListener('abort', () => controller.error(signal.reason)); } }), { headers: { 'content-type': 'text/event-stream' } });
  const controller = new AbortController();
  await assert.rejects(ask(connect('openai'), (url, init) => forever(init.signal), { signal: controller.signal, onText: () => controller.abort() }), { code: 'stopped' });
  await assert.rejects(ask(connect('openai'), (url, init) => forever(init.signal), { idle: 40 }), { code: 'offline', message: /stopped answering/ });
  await assert.rejects(ask(connect('openai'), () => assert.fail('nothing is sent'), { signal: AbortSignal.abort() }), { code: 'stopped' });
});

test('model lists: only chat models, sensible defaults, all pages', async () => {
  const gemini = parseModels(providerOf('gemini'), { models: [{ name: 'models/gemini-3.5-flash-lite', supportedGenerationMethods: ['generateContent'], inputTokenLimit: 1048576 }, { name: 'models/gemini-embedding-001', supportedGenerationMethods: ['embedContent'] }, { name: 'models/gemini-3-pro-image', supportedGenerationMethods: ['generateContent'] }] });
  assert.deepEqual(gemini.map(item => [item.id, item.input]), [['gemini-3.5-flash-lite', 1048576]]);
  const openai = parseModels(providerOf('openai'), { data: ['whisper-1', 'gpt-6-mini', 'gpt-6', 'text-embedding-3-large', 'gpt-5.2-mini', 'dall-e-3', 'gpt-6-realtime'].map(id => ({ id })) });
  assert.deepEqual(openai.map(item => item.id), ['gpt-6-mini', 'gpt-6', 'gpt-5.2-mini']);
  assert.equal(pickModel(providerOf('openai'), openai).id, 'gpt-6-mini', 'the newest small model');
  assert.deepEqual(sortModels([{ id: 'a-2', created: 1 }, { id: 'a-10', created: 1 }, { id: 'b', created: 9 }]).map(item => item.id), ['b', 'a-10', 'a-2']);
  const paths = [];
  const models = await listModels({ provider: 'claude', key: KEY, fetch: async url => { paths.push(url.replace('https://api.anthropic.com/v1', '')); return json(paths.length === 1 ? { data: [{ id: 'claude-opus-5-6', type: 'model', max_input_tokens: 1000000, capabilities: { effort: { supported: true } } }], has_more: true, last_id: 'claude-opus-5-6' } : { data: [{ id: 'claude-haiku-5-5', type: 'model' }], has_more: false }); } });
  assert.deepEqual(paths, ['/models?limit=1000', '/models?limit=1000&after_id=claude-opus-5-6']);
  assert.deepEqual(pickModel(providerOf('claude'), models), { id: 'claude-opus-5-6', name: null, input: 1000000, output: null, effort: true, created: 0 });
  await assert.rejects(listModels({ provider: 'openrouter', key: KEY, fetch: async url => url.endsWith('/key') ? json({ error: { message: 'No auth credentials found' } }, 401) : json({ data: [] }) }), { code: 'key' }, 'its model list is public, so the key is checked on its own');
  await assert.rejects(listModels({ provider: 'custom', base: 'https://example.com', key: '', fetch: async () => new Response('<html>') }), { code: 'address' });
});

test('the text budget follows the model', () => {
  assert.equal(inputLimit(connect('ollama')), 40000);
  assert.equal(inputLimit(connect('openai')), 300000);
  assert.equal(inputLimit(connect('gemini', { input: 1048576 })), 2000000);
  assert.equal(inputLimit(connect('ollama', { input: 8192 })), 4000);
});
