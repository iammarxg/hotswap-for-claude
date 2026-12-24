// AI connections and handoffs. A handoff runs here, so it goes on after the
// popup closes; its text lives in session storage and pages follow it there.
import { handoffPrompt, presetText, PRESETS, RESUME } from '../core/prompts.js';
import { cleanBase, cleanConnection, generate, inputLimit, listModels, originPattern, pickModel, providerOf } from '../core/providers.js';
import { offlineHandoff, toMarkdown, toPrompt } from '../core/transcript.js';
import { summaryFileSection } from '../export/data.js';
import { openPath, switchTo } from './accounts.js';
import { wish } from './consent.js';
import { currentTab, exportsJobs } from './exports.js';
import { release } from './origins.js';
import { fail } from './serial.js';
import { change, read, session } from './store.js';
import { getSecret, hasSecret, removeSecret, setSecret } from './vault.js';

const JOB = 'handoff', ORIGIN_RULE = 9001;
const secretOf = id => id === 'gemini' ? 'gemini' : `connection:${id}`;
const all = async () => (await read('connections')).connections.map(cleanConnection).filter(Boolean);

async function find(id) {
  const connection = (await all()).find(item => item.id === id);
  if (!connection) throw fail('This AI connection no longer exists.', 'missing');
  return connection;
}

// Asking for the list of models needs the address only, no chat goes along.
async function allowed(base, { chat = true } = {}) {
  if (!await chrome.permissions.contains(chat ? wish(originPattern(base), 'chat') : { origins: [originPattern(base)] })) throw fail('HotSwap needs your permission to reach this service.', 'permission');
}

// Local servers refuse requests that name an unknown origin.
async function openLocal(connection) {
  if (!connection.base.startsWith('http://')) return;
  const rule = { id: ORIGIN_RULE, priority: 1, action: { type: 'modifyHeaders', requestHeaders: [{ header: 'origin', operation: 'remove' }] }, condition: { urlFilter: `|${new URL(connection.base).origin}/`, initiatorDomains: [new URL(chrome.runtime.getURL('')).hostname], resourceTypes: ['xmlhttprequest'] } };
  try { await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [ORIGIN_RULE], addRules: [rule] }); } catch { /* the server may accept us anyway */ }
}

// 1.x had one Gemini key. It becomes the first connection.
export async function adoptGemini() {
  const { meta } = await read('meta');
  if (meta.geminiAdopted) return;
  const found = await hasSecret('gemini');
  await change(['connections', 'meta'], draft => {
    draft.meta.geminiAdopted = true;
    if (found && !draft.connections.some(item => item.id === 'gemini')) draft.connections.push(cleanConnection({ id: 'gemini', provider: 'gemini', createdAt: Date.now() }));
  });
}

const limitsOf = model => ({ model: model.id, input: model.input || null, output: model.output || null, effort: !!model.effort });
const brief = models => models.slice(0, 400).map(({ id, name, input }) => ({ id, name, input }));

export async function connect({ provider: type, key = '', base, name, model }) {
  const provider = providerOf(type);
  if (!provider) throw fail('Unknown provider.', 'provider');
  if (!provider.local && !provider.custom && !String(key).trim()) throw fail('Enter an API key.', 'key');
  if ((await all()).length >= 20) throw fail('Twenty AI connections are the maximum.', 'full');
  const root = (provider.custom || provider.local) && base ? cleanBase(base) : provider.base || cleanBase(base);
  await allowed(root);
  await openLocal({ base: root });
  let models = [];
  try { models = await listModels({ provider: type, base: root, key: String(key).trim() }); } catch (error) {
    // Some compatible services have no model list. A typed name is enough there.
    if (!(provider.custom && error.code === 'model' && model)) throw error;
  }
  const chosen = models.find(item => item.id === model) || (model ? { id: model } : pickModel(provider, models));
  if (!chosen) throw fail(provider.local ? `${provider.name} is running but has no model yet. Download one there first.` : `${provider.name} offers no chat model for this key.`, 'model');
  const id = type === 'gemini' && !(await all()).some(item => item.id === 'gemini') ? 'gemini' : crypto.randomUUID();
  if (String(key).trim()) await setSecret(secretOf(id), key);
  const connection = cleanConnection({ id, provider: type, base: root, name, ...limitsOf(chosen), createdAt: Date.now() });
  await change(['connections', 'settings'], draft => {
    draft.connections.push(connection);
    // The first connection is used right away; later ones are a choice.
    if (draft.connections.length === 1) draft.settings.handoffConnection = id;
  });
  return { connection, models: brief(models) };
}

const keyOf = connection => getSecret(secretOf(connection.id));

export async function modelsOf({ id }) {
  const connection = await find(id);
  await allowed(connection.base, { chat: false });
  await openLocal(connection);
  return brief(await listModels({ provider: connection.provider, base: connection.base, key: await keyOf(connection) }));
}

export async function updateConnection({ id, model, name }) {
  const connection = await find(id);
  let limits = null;
  if (model && model !== connection.model) {
    limits = { model, input: null, output: null, effort: false };
    try { const found = (await listModels({ provider: connection.provider, base: connection.base, key: await keyOf(connection) })).find(item => item.id === model); if (found) limits = limitsOf(found); } catch { /* the name alone also works */ }
  }
  await change(['connections'], draft => {
    draft.connections = draft.connections.map(item => item.id === id ? cleanConnection({ ...item, ...(limits || {}), ...(name ? { name } : {}) }) : item);
  });
}

export async function disconnect({ id }) {
  const connection = (await all()).find(item => item.id === id);
  await change(['connections', 'settings'], draft => {
    draft.connections = draft.connections.filter(item => item.id !== id);
    if (draft.settings.handoffConnection === id) draft.settings.handoffConnection = draft.connections[0]?.id || null;
  });
  await removeSecret(secretOf(id));
  if (connection) await release(originPattern(connection.base));
}

// ---- Handoffs ------------------------------------------------------------

let running = null;

// Streaming alone does not count as activity, and the worker stops after 30
// idle seconds.
function stayAwake() {
  const timer = setInterval(() => { chrome.runtime.getPlatformInfo().catch(() => {}); }, 15000);
  return () => clearInterval(timer);
}

async function write(job, connection, snapshot, publish) {
  const { settings } = await read('settings');
  const custom = settings.customPrompts, instructions = presetText(job.preset, custom);
  const files = summaryFileSection(snapshot), key = await keyOf(connection);
  await allowed(connection.base);
  await openLocal(connection);
  let limit = inputLimit(connection);
  for (let attempt = 0; ; attempt++) {
    const transcript = toPrompt(snapshot, Math.max(2000, limit - files.length));
    await publish({ status: 'writing', omitted: transcript.omitted, shortened: transcript.shortened, text: '' });
    try {
      return await generate({ connection, key, prompt: handoffPrompt(instructions, snapshot, transcript.text + files), signal: running.controller.signal, onText: text => { publish({ text }, true); } });
    } catch (error) {
      // The model's real limit can be lower than what it reports.
      if (error.code !== 'too-long' || attempt >= 3) throw error;
      limit = Math.floor(Math.min(limit, JSON.stringify(snapshot.messages).length) / 2);
    }
  }
}

async function run(job, tab, connection) {
  const awake = stayAwake();
  let state = job, last = 0;
  const publish = async (patch, often = false) => {
    if (running?.id !== job.id) return;
    state = { ...state, ...patch };
    if (often && Date.now() - last < 160) return;
    last = Date.now();
    await session.set(JOB, state);
  };
  try {
    const snapshot = await exportsJobs.readConversation(tab, { includeFiles: job.includeFiles });
    await publish({ title: snapshot.title, messages: snapshot.messages.length });
    if (running?.controller.signal.aborted) throw fail('Stopped.', 'stopped');
    const result = connection ? await write(job, connection, snapshot, publish) : { text: offlineHandoff(snapshot), model: null, cut: false };
    await publish({ status: 'done', text: result.text, model: result.model, cut: result.cut, finishedAt: Date.now() });
    if (connection) await change(['connections'], draft => { const item = draft.connections.find(entry => entry.id === connection.id); if (item) item.lastUsedAt = Date.now(); });
  } catch (error) {
    if (error.code === 'stopped') { if (running?.id === job.id) await session.remove(JOB); } else await publish({ status: 'error', text: '', error: error.message, code: error.code || 'error' });
  } finally {
    awake();
    if (running?.id === job.id) running = null;
  }
}

export async function startHandoff({ preset, connection: connectionId = null, includeFiles = true }) {
  const tab = await currentTab(), { settings } = await read('settings');
  if (!/^https:\/\/claude\.ai\/chat\//.test(tab?.url || '')) throw fail('Open a Claude conversation first.', 'no-chat');
  const connection = connectionId ? await find(connectionId) : null;
  const known = [...PRESETS, ...settings.customPrompts].find(item => item.id === preset) || PRESETS[0];
  await stopHandoff();
  const id = crypto.randomUUID();
  running = { id, controller: new AbortController() };
  const job = { id, status: 'reading', preset: known.id, presetName: known.name, connection: connection && { id: connection.id, name: connection.name, model: connection.model }, includeFiles: includeFiles !== false, title: (tab.title || '').replace(/\s*[-–]\s*Claude.*$/, ''), text: '', startedAt: Date.now() };
  await session.set(JOB, job);
  await change(['settings'], draft => { Object.assign(draft.settings, { handoffPreset: known.id, handoffConnection: connection?.id || null, handoffFiles: job.includeFiles }); });
  run(job, tab, connection);
  return { id };
}

export async function stopHandoff() {
  if (!running) return;
  running.controller.abort();
  running = null;
  await session.remove(JOB);
}

export const clearHandoff = async () => { await stopHandoff(); await session.remove(JOB); };

// A stopped worker cannot finish its job. Say so instead of showing it forever.
export async function recoverHandoff() {
  const job = await session.get(JOB);
  if (job && !running && (job.status === 'reading' || job.status === 'writing')) await session.set(JOB, { ...job, status: 'error', text: '', error: 'The browser stopped this summary. Start it again.', code: 'interrupted' });
}

export async function copyChat() {
  const snapshot = await exportsJobs.readConversation(await currentTab(), { partial: true });
  return { text: toMarkdown(snapshot), messages: snapshot.messages.length, title: snapshot.title };
}

// Runs in the page. It fills the message box the way a paste does and never
// sends: long text becomes a "Pasted text" card, short text appears as typed.
async function pasteIntoComposer(text) {
  const until = Date.now() + 15000;
  let box;
  while (!(box = document.querySelector('[data-testid="chat-input"][contenteditable="true"], .ProseMirror[contenteditable="true"]')) && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 150));
  if (!box) return { ok: false };
  const cards = () => document.querySelectorAll('[data-testid="file-thumbnail"]').length, before = cards();
  box.focus();
  const data = new DataTransfer();
  data.setData('text/plain', text);
  // Firefox ignores clipboardData here and takes the text itself.
  box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, dataType: 'text/plain', data: text, bubbles: true, cancelable: true }));
  for (let tries = 0; tries < 20; tries++) {
    if (cards() > before || box.textContent.trim()) return { ok: true };
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return { ok: false };
}

async function loaded(tabId, path) {
  for (let tries = 0; tries < 80; tries++) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === 'complete' && new URL(tab.url).pathname === path) return true;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  return false;
}

// Opens a new chat, in another account if asked, and puts the text in the box.
export async function continueWith({ id = null, text, ...answers }) {
  if (typeof text !== 'string' || !text.trim() || text.length > 2000000) throw fail('There is nothing to continue with.', 'empty');
  const awake = stayAwake();
  try {
    if (id) await switchTo(id, { ...answers, path: '/new' }); else await openPath('/new');
    await new Promise(resolve => setTimeout(resolve, 300));
    const tabs = await chrome.tabs.query({ url: 'https://claude.ai/*', active: true });
    const tab = tabs.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0];
    if (!tab || !await loaded(tab.id, '/new')) return { inserted: false };
    const [reply] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: 'MAIN', func: pasteIntoComposer, args: [RESUME + text] });
    return { inserted: !!reply?.result?.ok };
  } finally { awake(); }
}
