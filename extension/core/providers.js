// AI providers a conversation can be sent to. No browser access: callers pass
// fetch, so every adapter runs in the unit tests.
//
// Model names change every few weeks. Lists are read live and a default is
// picked by pattern, so a new model never needs a new HotSwap version.
const OPENAI = 'openai', ANTHROPIC = 'anthropic', GEMINI = 'gemini';
const LOCAL_LIMIT = 40000, DEFAULT_LIMIT = 300000, MAX_LIMIT = 2000000;
const MAX_ANSWER = 400000;
const IDLE_MS = 150000;

export const PROVIDERS = [
  { id: 'gemini', name: 'Google Gemini', kind: GEMINI, base: 'https://generativelanguage.googleapis.com/v1beta', keys: 'https://aistudio.google.com/app/apikey', model: 'gemini-3.5-flash-lite', prefer: [/^gemini-3\.5-flash-lite$/, /^gemini-[\d.]+-flash-lite$/, /^gemini-[\d.]+-flash$/, /^gemini-/] },
  { id: 'claude', name: 'Claude API', kind: ANTHROPIC, base: 'https://api.anthropic.com/v1', keys: 'https://platform.claude.com/settings/keys', model: 'claude-opus-5-6', prefer: [/^claude-opus-5-6$/, /^claude-opus-[\d-]+$/, /^claude-/] },
  { id: 'openai', name: 'OpenAI', kind: OPENAI, base: 'https://api.openai.com/v1', keys: 'https://platform.openai.com/api-keys', prefer: [/^gpt-[\d.]+-terra$/, /^gpt-[\d.]+-sol$/, /^gpt-[\d.]+-mini$/, /^gpt-[\d.]+$/, /^gpt-/] },
  { id: 'openrouter', name: 'OpenRouter', kind: OPENAI, base: 'https://openrouter.ai/api/v1', keys: 'https://openrouter.ai/settings/keys', check: '/key', prefer: [/^openrouter\/auto$/] },
  { id: 'groq', name: 'Groq', kind: OPENAI, base: 'https://api.groq.com/openai/v1', keys: 'https://console.groq.com/keys', prefer: [/gpt-oss-120b$/, /llama-[\d.]+-70b/, /gpt-oss/, /qwen/, /llama/] },
  { id: 'mistral', name: 'Mistral', kind: OPENAI, base: 'https://api.mistral.ai/v1', keys: 'https://console.mistral.ai/api-keys', prefer: [/^mistral-medium-latest$/, /^mistral-large-latest$/, /^mistral-small-latest$/, /^mistral-/] },
  { id: 'deepseek', name: 'DeepSeek', kind: OPENAI, base: 'https://api.deepseek.com/v1', keys: 'https://platform.deepseek.com/api_keys', prefer: [/^deepseek-v[\d.]+-flash$/, /^deepseek-chat$/, /^deepseek-/] },
  { id: 'xai', name: 'xAI Grok', kind: OPENAI, base: 'https://api.x.ai/v1', keys: 'https://console.x.ai', prefer: [/^grok-[\d.]+-fast$/, /^grok-[\d.]+$/, /^grok-/] },
  { id: 'together', name: 'Together AI', kind: OPENAI, base: 'https://api.together.xyz/v1', keys: 'https://api.together.ai/settings/api-keys', prefer: [/gpt-oss-120b$/i, /llama-.*70b.*turbo/i, /deepseek-v/i, /qwen/i] },
  { id: 'cerebras', name: 'Cerebras', kind: OPENAI, base: 'https://api.cerebras.ai/v1', keys: 'https://cloud.cerebras.ai', prefer: [/gpt-oss-120b$/, /qwen/, /llama/] },
  { id: 'fireworks', name: 'Fireworks AI', kind: OPENAI, base: 'https://api.fireworks.ai/inference/v1', keys: 'https://app.fireworks.ai/settings/users/api-keys', prefer: [/gpt-oss-120b$/, /deepseek-v/, /qwen/, /llama/] },
  { id: 'cohere', name: 'Cohere', kind: OPENAI, base: 'https://api.cohere.ai/compatibility/v1', keys: 'https://dashboard.cohere.com/api-keys', prefer: [/^command-a/, /^command/] },
  { id: 'ollama', name: 'Ollama', kind: OPENAI, base: 'http://localhost:11434/v1', local: true, help: 'https://docs.ollama.com/faq', prefer: [/.*/] },
  { id: 'lmstudio', name: 'LM Studio', kind: OPENAI, base: 'http://localhost:1234/v1', local: true, help: 'https://lmstudio.ai/docs/developer/core/server', prefer: [/.*/] },
  { id: 'custom', name: 'Other (OpenAI-compatible)', kind: OPENAI, base: '', custom: true, prefer: [/.*/] },
];

const BY_ID = new Map(PROVIDERS.map(item => [item.id, item]));
export const providerOf = id => BY_ID.get(id) || null;

export class ProviderError extends Error {
  constructor(code, message, extra = {}) { super(message); this.name = 'ProviderError'; this.code = code; Object.assign(this, extra); }
}

const isLocalHost = host => host === 'localhost' || host === '127.0.0.1';

export function cleanBase(value) {
  let url;
  try { url = new URL(String(value || '').trim()); } catch { throw new ProviderError('address', 'Enter the full address, for example https://example.com/v1.'); }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocalHost(url.hostname))) throw new ProviderError('address', 'Use an https address, or http for a server on this computer.');
  if (url.username || url.password) throw new ProviderError('address', 'Leave the user name and password out of the address.');
  const path = url.pathname.replace(/\/+$/, '').replace(/\/(chat\/completions|completions|models|responses)$/, '');
  return url.origin + path;
}

// The permission pattern a page has to ask for before this address can be used.
export function originPattern(address) {
  const url = new URL(address);
  return `${url.protocol}//${url.hostname}/*`;
}

export function cleanConnection(value) {
  const provider = providerOf(value?.provider);
  if (!provider || typeof value.id !== 'string' || !/^[\w-]{1,60}$/.test(value.id)) return null;
  let base = provider.base;
  try { if ((provider.custom || provider.local) && value.base) base = cleanBase(value.base); } catch { return null; }
  if (!base) return null;
  const word = (item, max) => typeof item === 'string' && item.trim() ? item.trim().slice(0, max) : null;
  const count = item => Number.isInteger(item) && item > 0 ? item : null;
  return {
    id: value.id, provider: provider.id, base, name: word(value.name, 40) || provider.name, model: word(value.model, 200) || provider.model || null,
    input: count(value.input), output: count(value.output), effort: value.effort === true, createdAt: count(value.createdAt) || 0, lastUsedAt: count(value.lastUsedAt),
  };
}

// What a page may show. A damaged entry is left out instead of breaking it.
export const usable = connections => connections.map(cleanConnection).filter(Boolean);

// Never let a provider's reply show the key back to the page.
function clean(message, key) {
  let text = typeof message === 'string' ? message : '';
  if (key) text = text.split(key).join('[key]');
  return text.replace(/\b(sk|gsk|xai|key|AIza)[-_]?[A-Za-z0-9_*-]{8,}/g, '[key]').replace(/\s+/g, ' ').trim().slice(0, 220);
}

function messageOf(raw) {
  try {
    const body = JSON.parse(raw);
    const item = Array.isArray(body) ? body[0] : body;
    const found = [item?.error?.message, item?.error, item?.message, item?.detail, item?.detail?.[0]?.msg].find(value => typeof value === 'string');
    return found || '';
  } catch { return raw.trimStart().startsWith('<') ? '' : raw; }
}

const TOO_LONG = /context (length|window)|maximum context|too (long|large|many tokens)|exceeds? the (maximum|limit)|input token|prompt is too|reduce the length/i;

function errorFor(provider, status, raw, key) {
  const said = clean(messageOf(raw), key), name = provider.name;
  const detail = said ? ` ${name} said: ${said}` : '';
  if (status === 401 || (status === 400 && /api[ _-]?key/i.test(said)) || (status === 403 && provider.kind === GEMINI && /api[ _-]?key|unregistered callers/i.test(said))) return new ProviderError('key', `${name} did not accept this API key. Check it, or create a new one.`);
  if (status === 402 || /insufficient (balance|credit|quota)|credit balance is too low|exceeded your current quota/i.test(said)) return new ProviderError('credit', `This ${name} account has no credit left.`);
  if (status === 413 || ((status === 400 || status === 422) && TOO_LONG.test(said))) return new ProviderError('too-long', `This conversation is too long for the chosen ${name} model.`);
  if (status === 403) return new ProviderError('denied', provider.local ? `${name} refused the request. Allow browser extensions in its settings, then try again.` : `${name} refused this request.${detail}`);
  if (status === 404) return new ProviderError('model', `${name} does not offer this model.${detail}`);
  if (status === 429) return new ProviderError('busy', `${name} is limiting requests right now. Try again in a minute.`);
  if (status >= 500) return new ProviderError('server', `${name} has a problem right now (${status}). Try again in a minute.`);
  return new ProviderError('request', `${name} could not do this (${status}).${detail}`);
}

function headersFor(provider, key, json = false) {
  const headers = json ? { 'content-type': 'application/json' } : {};
  if (provider.kind === ANTHROPIC) Object.assign(headers, { 'x-api-key': key, 'anthropic-version': '2026-10-21', 'anthropic-dangerous-direct-browser-access': 'true' });
  else if (provider.kind === GEMINI) headers['x-goog-api-key'] = key;
  else if (key) headers.authorization = `Bearer ${key}`;
  return headers;
}

async function send(provider, url, init, { signal, fetch }) {
  try {
    return await fetch(url, { ...init, signal, credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' });
  } catch (error) {
    if (signal?.aborted) throw signal.reason instanceof ProviderError ? signal.reason : new ProviderError('stopped', 'Stopped.');
    throw new ProviderError('offline', provider.local ? `Could not reach ${provider.name}. Start it on this computer, then try again.` : `Could not reach ${provider.name}. Check your connection and try again.`);
  }
}

// ---- Models ---------------------------------------------------------------

const NOT_CHAT = /embed|whisper|tts|audio|realtime|image|dall-e|moderation|transcri|speech|voice|sora|veo|imagen|lyria|robotics|rerank|guard|ocr|aqa|nano-banana|computer-use|babbage|davinci|-live\b|deep-research|cyber/i;
const order = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
const number = (...values) => values.find(value => Number.isInteger(value) && value > 0) || null;

export function parseModels(provider, body) {
  if (provider.kind === GEMINI) {
    return (Array.isArray(body?.models) ? body.models : []).filter(item => typeof item?.name === 'string' && item.supportedGenerationMethods?.includes('generateContent'))
      .map(item => ({ id: item.name.replace(/^models\//, ''), name: item.displayName || null, input: number(item.inputTokenLimit), output: number(item.outputTokenLimit), effort: false, created: 0 }))
      .filter(item => !NOT_CHAT.test(item.id));
  }
  const list = Array.isArray(body) ? body : Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : [];
  return list.filter(item => typeof (item?.id || item?.name) === 'string' && (!item.type || provider.kind === ANTHROPIC || ['chat', 'language', 'model', 'llm'].includes(item.type)))
    .map(item => ({
      id: item.id || item.name, name: item.display_name || (item.id && item.name !== item.id ? item.name : null) || null,
      input: number(item.max_input_tokens, item.context_window, item.context_length, item.max_context_length), output: number(item.max_tokens, item.max_completion_tokens, item.top_provider?.max_completion_tokens),
      effort: item.capabilities?.effort?.supported === true, created: typeof item.created === 'number' ? item.created : Date.parse(item.created_at) / 1000 || 0,
    }))
    .filter(item => !NOT_CHAT.test(item.id));
}

export function sortModels(models) {
  return [...models].sort((a, b) => b.created - a.created || order.compare(b.id, a.id));
}

export function pickModel(provider, models) {
  for (const pattern of provider.prefer) {
    const found = models.filter(item => pattern.test(item.id)).sort((a, b) => order.compare(b.id, a.id));
    if (found.length) return provider.local || provider.custom ? sortModels(found)[0] : found[0];
  }
  return models[0] || null;
}

// Doubles as the check that a key works.
export async function listModels({ provider: id, base, key = '', signal, fetch = globalThis.fetch }) {
  const provider = providerOf(id);
  if (!provider) throw new ProviderError('provider', 'Unknown provider.');
  const root = base ? cleanBase(base) : provider.base;
  const read = async path => {
    const response = await send(provider, root + path, { headers: headersFor(provider, key) }, { signal, fetch });
    const raw = await response.text();
    if (!response.ok) throw errorFor(provider, response.status, raw, key);
    try { return JSON.parse(raw); } catch { throw new ProviderError('address', `This address did not answer like ${provider.custom ? 'an OpenAI-compatible service' : provider.name}.`); }
  };
  if (provider.check) await read(provider.check);
  const models = [];
  let next = provider.kind === GEMINI ? '/models?pageSize=1000' : provider.kind === ANTHROPIC ? '/models?limit=1000' : '/models';
  for (let page = 0; next && page < 5; page++) {
    const body = await read(next);
    models.push(...parseModels(provider, body));
    next = provider.kind === GEMINI && body.nextPageToken ? `/models?pageSize=1000&pageToken=${encodeURIComponent(body.nextPageToken)}` : provider.kind === ANTHROPIC && body.has_more && body.last_id ? `/models?limit=1000&after_id=${encodeURIComponent(body.last_id)}` : null;
  }
  return sortModels(models);
}

// ---- Generating -----------------------------------------------------------

// Characters of conversation that safely fit the model.
export function inputLimit(connection) {
  if (connection.input) return Math.min(MAX_LIMIT, Math.max(4000, Math.floor((connection.input - 12000) * 2.6)));
  return providerOf(connection.provider)?.local ? LOCAL_LIMIT : DEFAULT_LIMIT;
}

// These models can decline a request; Anthropic then answers with another one.
const CAN_FALL_BACK = /^claude-(fable-5(-[12])?|mythos-5-[12]|opus-5(-[56])?|sonnet-5-[56])$/;

export function buildRequest(connection, key, prompt, { fallback = true } = {}) {
  const provider = providerOf(connection.provider), base = connection.base || provider.base;
  const headers = headersFor(provider, key, true);
  if (provider.kind === GEMINI) {
    return { url: `${base}/models/${encodeURIComponent(connection.model)}:streamGenerateContent?alt=sse`, init: { method: 'POST', headers, body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }] }) } };
  }
  if (provider.kind === ANTHROPIC) {
    const body = { model: connection.model, max_tokens: Math.min(connection.output || 32000, 32000), stream: true, messages: [{ role: 'user', content: prompt }] };
    if (connection.effort) body.output_config = { effort: 'medium' };
    if (fallback && CAN_FALL_BACK.test(connection.model)) { headers['anthropic-beta'] = 'server-side-fallback-2026-07-01'; body.fallbacks = 'default'; }
    return { url: `${base}/messages`, init: { method: 'POST', headers, body: JSON.stringify(body) } };
  }
  return { url: `${base}/chat/completions`, init: { method: 'POST', headers, body: JSON.stringify({ model: connection.model, stream: true, messages: [{ role: 'user', content: prompt }] }) } };
}

export async function* readEvents(stream) {
  const reader = stream.getReader(), decoder = new TextDecoder();
  let buffer = '', data = [];
  const take = function* (final) {
    const lines = buffer.split(/\r\n|\n|\r/);
    // A trailing \r may be half of \r\n, so keep the last piece for later.
    buffer = final ? '' : lines.pop();
    for (const line of lines) {
      if (!line) { if (data.length) { yield data.join('\n'); data = []; } }
      else if (line.startsWith('data:')) data.push(line.slice(line[5] === ' ' ? 6 : 5));
    }
    if (final && data.length) { yield data.join('\n'); data = []; }
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      yield* take(done);
      if (done) return;
    }
  } finally { reader.cancel().catch(() => {}); }
}

const textOf = content => typeof content === 'string' ? content : Array.isArray(content) ? content.map(part => part?.type === 'text' || part?.type === undefined ? part?.text || '' : '').join('') : '';
const FINISH = { stop: 'stop', end_turn: 'stop', stop_sequence: 'stop', STOP: 'stop', length: 'length', max_tokens: 'length', model_context_window_exceeded: 'length', MAX_TOKENS: 'length', refusal: 'refused', content_filter: 'refused', SAFETY: 'refused', PROHIBITED_CONTENT: 'refused', BLOCKLIST: 'refused', SPII: 'refused', RECITATION: 'refused' };

// One provider event -> what changed. Unknown events change nothing.
export function readChunk(kind, body) {
  if (kind === ANTHROPIC) {
    if (body.type === 'error') return { error: body.error?.message || 'Unknown error', overloaded: body.error?.type === 'overloaded_error' };
    if (body.type === 'message_start') return { model: body.message?.model };
    if (body.type === 'content_block_start' && body.content_block?.type === 'fallback') return { model: body.content_block.to?.model };
    if (body.type === 'content_block_delta' && body.delta?.type === 'text_delta') return { text: body.delta.text };
    if (body.type === 'message_delta' && body.delta?.stop_reason) return { finish: FINISH[body.delta.stop_reason] || 'stop', detail: body.delta.stop_details?.explanation };
    return {};
  }
  if (body.error) return { error: typeof body.error === 'string' ? body.error : body.error.message || 'Unknown error', status: Number(body.error.code) || undefined };
  if (kind === GEMINI) {
    if (body.promptFeedback?.blockReason) return { finish: 'refused' };
    const candidate = body.candidates?.[0];
    const text = (candidate?.content?.parts || []).filter(part => !part.thought).map(part => part.text || '').join('');
    return { model: body.modelVersion, ...(text ? { text } : {}), ...(candidate?.finishReason ? { finish: FINISH[candidate.finishReason] || 'stop' } : {}) };
  }
  const choice = body.choices?.[0];
  const text = textOf(choice?.delta?.content ?? choice?.message?.content);
  return { model: body.model, ...(text ? { text } : {}), ...(choice?.finish_reason ? { finish: FINISH[choice.finish_reason] || 'stop' } : {}) };
}

async function* chunksOf(kind, response) {
  // Some compatible servers ignore "stream" and answer with one JSON body.
  if (!/event-stream/i.test(response.headers.get('content-type') || '') && /json/i.test(response.headers.get('content-type') || '')) {
    const body = await response.json();
    yield* (Array.isArray(body) ? body : [body]).map(item => readChunk(kind, item));
    return;
  }
  for await (const data of readEvents(response.body)) {
    if (data === '[DONE]') return;
    let body;
    try { body = JSON.parse(data); } catch { continue; }
    yield readChunk(kind, body);
  }
}

// Sends one prompt and streams the answer. A silent connection is dropped after
// a while instead of leaving the popup waiting forever.
export async function generate({ connection, key = '', prompt, onText, signal, fetch = globalThis.fetch, idle = IDLE_MS }) {
  const provider = providerOf(connection.provider);
  if (!provider) throw new ProviderError('provider', 'Unknown provider.');
  if (!connection.model) throw new ProviderError('model', `Choose a model for ${connection.name || provider.name} first.`);
  const controller = new AbortController();
  const stop = () => controller.abort(new ProviderError('stopped', 'Stopped.'));
  if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop, { once: true });
  let timer;
  const alive = () => { clearTimeout(timer); timer = setTimeout(() => controller.abort(new ProviderError('offline', `${provider.name} stopped answering. Try again.`)), idle); };
  const call = request => send(provider, request.url, request.init, { signal: controller.signal, fetch });
  try {
    alive();
    let response = await call(buildRequest(connection, key, prompt));
    if (response.status === 400 && provider.kind === ANTHROPIC && CAN_FALL_BACK.test(connection.model)) {
      // An account or region without the fallback beta still gets an answer.
      const raw = await response.text();
      if (!/fallback|beta/i.test(raw)) throw errorFor(provider, 400, raw, key);
      response = await call(buildRequest(connection, key, prompt, { fallback: false }));
    }
    if (!response.ok) throw errorFor(provider, response.status, await response.text().catch(() => ''), key);
    let text = '', model = connection.model, finish = null, detail = null;
    for await (const chunk of chunksOf(provider.kind, response)) {
      alive();
      if (chunk.error) throw chunk.overloaded ? errorFor(provider, 529, '', key) : errorFor(provider, chunk.status || 400, JSON.stringify({ error: chunk.error }), key);
      if (chunk.model) model = chunk.model;
      if (chunk.text) { text += chunk.text; if (text.length > MAX_ANSWER) { finish = 'length'; break; } onText?.(text); }
      if (chunk.finish) { finish = chunk.finish; detail = chunk.detail || detail; }
    }
    // A refused answer is not an answer, even when part of it had arrived.
    if (finish === 'refused') throw new ProviderError('refused', `${provider.name} declined to answer.${detail ? ` ${clean(detail, key)}` : ''}`);
    if (!text.trim()) throw new ProviderError('empty', `${provider.name} sent an empty answer. Try again or choose another model.`);
    return { text: text.trim(), model, cut: finish === 'length' };
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    if (controller.signal.aborted && controller.signal.reason instanceof ProviderError) throw controller.signal.reason;
    throw new ProviderError('offline', `The connection to ${provider.name} was lost. Try again.`);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}
