// Runs one export at a time. The record lives in session storage: it survives a
// worker restart and disappears with the browser. A runner tab does the work,
// so an export goes on after the popup closes. Pages follow the record through
// storage.onChanged.
import { attachmentUrl } from './data.js';
import { exportClaudeConversationInPage } from './reader.js';
import { openExportStaging } from './staging.js';
import { chatIdOf, ENDED, isRunning } from './status.js';
import { addFileExcerpts, openFile, readSnapshot } from './transfer.js';
import { EXPORT_FORMATS } from '../core/settings.js';

export const JOB_KEY = 'exportJob';
const PAGE_ACTIONS = new Set(['snapshot', 'textChunk', 'textAck', 'fileStart', 'fileChunk', 'verify', 'release', 'ping']);


function fail(message, code) { return Object.assign(new Error(message), { code }); }

export function createExportJobs({ liveOrg, onSaved = () => {} }) {
  let writes = Promise.resolve(), cancelling = null;
  const load = async () => (await chrome.storage.session.get(JOB_KEY))[JOB_KEY] || null;
  const save = job => chrome.storage.session.set({ [JOB_KEY]: job });

  // A finished or replaced job can no longer be changed.
  function update(id, patch, whileCancelling = false) {
    const operation = writes.then(async () => {
      const current = await load();
      if (current?.id !== id || !isRunning(current) || (current.status === 'cancelling' && !whileCancelling)) throw new Error('CANCELLED');
      const next = { ...current, ...patch };
      await save(next);
      return next;
    });
    writes = operation.catch(() => {});
    return operation;
  }

  async function callPage(job, action, args = {}) {
    const tab = await chrome.tabs.get(job.sourceTabId), ending = action === 'release' || action === 'cancel';
    if (ending && !tab.url?.startsWith('https://claude.ai/')) return { released: true };
    if (!ending) {
      if (chatIdOf(tab.url) !== job.chatId) throw new Error('SOURCE_NAVIGATED');
      const org = await liveOrg();
      if (job.orgId && org && job.orgId !== org) throw new Error('SOURCE_ACCOUNT_CHANGED');
    }
    const [reply] = await chrome.scripting.executeScript({ target: { tabId: job.sourceTabId }, world: 'MAIN', func: exportClaudeConversationInPage, args: [{ action, offset: args.offset, url: args.url, jobId: job.id, chatId: job.chatId, orgId: job.orgId || '' }] });
    if (!reply?.result) throw new Error('READER_DID_NOT_ANSWER');
    if (reply.result.failed) throw new Error(String(reply.result.failed));
    return reply.result;
  }

  async function cancel(id) {
    const job = await load();
    if (!isRunning(job) || (id && id !== job.id)) return;
    if (cancelling?.id === job.id) return cancelling.done;
    const done = (async () => {
      const current = await update(job.id, { status: 'cancelling' }, true);
      // Reads in the page have to end before an account switch goes on.
      try { await callPage(current, 'cancel'); } catch { /* the page has moved on */ }
      if (current.downloadId != null) { try { await chrome.downloads.cancel(current.downloadId); } catch { /* already settled */ } }
      await update(job.id, { status: 'cancelled', error: 'Export cancelled.' }, true);
      if (current.runnerTabId) { try { await chrome.tabs.remove(current.runnerTabId); } catch { /* already closed */ } }
      // The closed tab could not clean up after itself.
      try { const staging = await openExportStaging(); try { await staging.prune(null); } finally { staging.close(); } } catch { /* pruned by the next export */ }
    })();
    cancelling = { id: job.id, done };
    try { await done; } finally { if (cancelling?.done === done) cancelling = null; }
  }

  // A worker or browser crash can leave a job behind without its runner.
  async function recover() {
    const job = await load();
    if (!isRunning(job) || Date.now() - job.createdAt < 30000) return;
    try {
      const runner = job.runnerTabId && await chrome.tabs.get(job.runnerTabId);
      if (runner?.url !== chrome.runtime.getURL(`export-runner.html#${job.id}`)) throw new Error('missing');
    } catch { await cancel(job.id); }
  }

  async function start({ tab, format = 'zip', includeFiles = true }) {
    const chatId = chatIdOf(tab?.url);
    if (!chatId) throw fail('Open a Claude conversation first.', 'no-chat');
    if (!EXPORT_FORMATS.includes(format)) throw fail('Unknown export format.', 'format');
    await recover();
    if (isRunning(await load())) throw fail('An export is already running.', 'export-running');
    const job = { id: crypto.randomUUID(), sourceTabId: tab.id, chatId, orgId: await liveOrg(), format, includeFiles: format === 'zip' && includeFiles !== false, status: 'starting', progress: { text: 'Reading the conversation' }, createdAt: Date.now() };
    await save(job);
    let runner;
    try {
      runner = await chrome.tabs.create({ url: chrome.runtime.getURL(`export-runner.html#${job.id}`), active: false, windowId: tab.windowId });
      return await update(job.id, { runnerTabId: runner.id });
    } catch (error) {
      if (runner) { try { await chrome.tabs.remove(runner.id); } catch { /* already closed */ } }
      if (error.message === 'CANCELLED') return load();
      await update(job.id, { status: 'error', error: 'Could not open the export tab.' });
      throw fail('Could not open the export tab.', 'runner');
    }
  }

  // Only the tab that was opened for this job may drive it.
  async function forRunner(jobId, tabId) {
    const job = await load();
    if (!job || job.id !== jobId || job.runnerTabId !== tabId) throw new Error('EXPORT_REQUEST_REJECTED');
    return job;
  }

  const runner = {
    async get({ jobId }, tabId) { return forRunner(jobId, tabId); },
    async page({ jobId, action, offset, url }, tabId) {
      const job = await forRunner(jobId, tabId);
      if (!PAGE_ACTIONS.has(action)) throw new Error('INVALID_EXPORT_ACTION');
      if (action !== 'release' && (!isRunning(job) || job.status === 'cancelling')) throw new Error('CANCELLED');
      const result = await callPage(job, action, { offset, url });
      if (action === 'snapshot' && !job.orgId && result.orgId) await update(job.id, { orgId: result.orgId });
      return result;
    },
    async progress({ jobId, text, done, total }, tabId) {
      await forRunner(jobId, tabId);
      const count = value => Number.isSafeInteger(value) && value >= 0 ? value : undefined;
      await update(jobId, { status: 'running', progress: { text: String(text || '').slice(0, 200), done: count(done), total: count(total) } });
    },
    async download({ jobId, downloadId }, tabId) {
      await forRunner(jobId, tabId);
      if (!Number.isSafeInteger(downloadId)) throw new Error('INVALID_DOWNLOAD');
      const [item] = await chrome.downloads.search({ id: downloadId });
      if (!item?.url?.startsWith(`blob:${chrome.runtime.getURL('')}`) || (item.byExtensionId && item.byExtensionId !== chrome.runtime.id)) throw new Error('INVALID_DOWNLOAD_OWNER');
      await update(jobId, { downloadId });
    },
    async finish({ jobId, status, info, error }, tabId) {
      const job = await forRunner(jobId, tabId);
      if (!ENDED.has(status)) throw new Error('INVALID_OUTCOME');
      const saved = status === 'complete' || status === 'incomplete';
      const result = saved ? { title: String(info?.title || '').slice(0, 300), messages: Number(info?.messages) || 0, filesSaved: Number(info?.filesSaved) || 0, filesFailed: Number(info?.filesFailed) || 0 } : null;
      await update(jobId, { status, info: result, error: saved ? '' : String(error || 'Export failed.').slice(0, 300) });
      if (saved) await onSaved({ downloadId: job.downloadId, title: result.title, at: Date.now() });
    },
  };

  async function onTabRemoved(tabId) {
    const job = await load();
    if (!isRunning(job)) return;
    if (tabId === job.runnerTabId) return cancel(job.id);
    // The runner keeps what it already has and saves a marked partial export.
    if (tabId === job.sourceTabId) { try { await update(job.id, { progress: { text: 'The chat tab was closed. Saving what was read' } }); } catch { /* just ended */ } }
  }

  // Reads a conversation without a runner, for summaries and copying.
  async function readConversation(tab, { includeFiles = false, partial = false } = {}) {
    const chatId = chatIdOf(tab?.url);
    if (!chatId) throw fail('Open a Claude conversation first.', 'no-chat');
    const job = { id: crypto.randomUUID(), sourceTabId: tab.id, chatId, orgId: await liveOrg() };
    const page = (action, args) => callPage(job, action, args);
    try {
      const snapshot = await readSnapshot(page, chatId);
      if (!partial && !snapshot.completeness.complete) throw fail(snapshot.warnings.includes('ONGOING_GENERATION') ? 'Claude is still writing. Try again when the answer is finished.' : 'Part of this conversation could not be read. Export it to see what is missing.', 'incomplete');
      if (includeFiles) await addFileExcerpts(url => openFile(page, url), snapshot, attachmentUrl);
      if (!(await page('verify')).unchanged) throw fail('The conversation changed while it was read. Try again.', 'changed');
      return snapshot;
    } catch (error) {
      if (error.code) throw error;
      throw fail(readError(error.message), 'read');
    } finally { try { await page('release'); } catch { /* the page has moved on */ } }
  }

  return { load, start, cancel, recover, runner, onTabRemoved, readConversation };
}

// Codes from the page, in words.
export function readError(code) {
  if (code === 'SOURCE_NAVIGATED') return 'The chat tab moved to another page. Open the conversation again.';
  if (code === 'SOURCE_ACCOUNT_CHANGED') return 'The account changed while the conversation was read. Reload the chat and try again.';
  if (code === 'NO_MESSAGES_RECOVERED') return 'This conversation has no messages yet.';
  if (code === 'CONVERSATION_TOO_LARGE') return 'This conversation is too large to read.';
  if (code === 'CANCELLED') return 'Export cancelled.';
  if (/^HTTP_(401|403|404)$/.test(code)) return 'Claude did not let this account read the conversation. Reload the page and try again.';
  if (code === 'HTTP_429') return 'Claude is limiting requests right now. Try again in a minute.';
  return 'The conversation could not be read. Reload the page and try again.';
}
