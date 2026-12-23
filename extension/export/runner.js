// The export tab: reads through the worker, stages files, builds the result and
// hands it to the browser as a download.
import { progress } from '../ui/dom.js';
import { call } from '../ui/rpc.js';
import { FORMATS, toMarkdown, toWebPage } from '../core/transcript.js';
import { attachmentReport, attachmentUrl, downloadFilename, safeFilename, titleName } from './data.js';
import { readError } from './jobs.js';
import { openExportStaging } from './staging.js';
import { openFile, readSnapshot } from './transfer.js';
import { SimpleZip } from './zip.js';

const RETRY = /^(HTTP_(206|429|5\d\d|TIMEOUT)|FILE_LENGTH_MISMATCH|FILE_READ_INTERRUPTED|EXPORT_CONNECTION_LOST)$/;
const jobId = location.hash.slice(1);
const byId = id => document.getElementById(id);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
let cancelled = false, finished = false, downloadId = null, settled = false;

const send = (action, args = {}) => call(`export.${action}`, { jobId, ...args });
const page = async (action, args = {}) => {
  if (cancelled) throw new Error('CANCELLED');
  try { return await send('page', { action, ...args }); } catch (error) { throw new Error(error.code === 'offline' ? 'EXPORT_CONNECTION_LOST' : error.message); }
};

function show(text, done, total) {
  byId('progress').textContent = text;
  progress(byId('bar'), done, total);
}
async function report(text, done, total) {
  if (cancelled) throw new Error('CANCELLED');
  show(text, done, total);
  await send('progress', { text, done, total });
}
function end(title, text) {
  byId('title').textContent = title;
  byId('progress').textContent = text;
  byId('bar').hidden = true;
  byId('note').hidden = true;
  byId('cancel').hidden = true;
}

byId('cancel').addEventListener('click', async () => {
  cancelled = true;
  byId('cancel').disabled = true;
  try { await call('export.cancel'); } catch { /* the worker closes this tab */ }
});
const heartbeat = setInterval(() => {
  if (finished) return;
  send('get').then(job => { if (job.status === 'cancelled' || job.status === 'cancelling') cancelled = true; }, () => {});
  if (!cancelled) send('page', { action: 'ping' }).catch(() => {});
}, 10000);

function downloadEnd(id) {
  return new Promise((resolve, reject) => {
    const finish = ok => { chrome.downloads.onChanged.removeListener(changed); if (ok) resolve(); else reject(new Error('DOWNLOAD_INTERRUPTED')); };
    const changed = delta => {
      if (delta.id !== id) return;
      if (delta.state?.current === 'complete') finish(true);
      else if (delta.state?.current === 'interrupted' || delta.error) finish(false);
    };
    chrome.downloads.onChanged.addListener(changed);
    chrome.downloads.search({ id }).then(([item]) => {
      if (item?.state === 'complete') finish(true);
      else if (!item || item.state === 'interrupted') finish(false);
    }, () => finish(false));
  });
}

async function saveFile(snapshot, file, index, zip, staging) {
  const pathFor = name => `attachments/${String(index + 1).padStart(3, '0')}-${safeFilename(name)}`;
  const room = (path, size) => { try { zip.validateEntry(path, size); } catch { throw new Error('ZIP_CAPACITY_EXCEEDED'); } };
  if (file.source === 'inline' && typeof file.inlineText === 'string') {
    const blob = new Blob([file.inlineText], { type: file.mimeType || 'text/plain' }), path = pathFor(file.filename);
    room(path, blob.size);
    await zip.add(path, blob);
    return Object.assign(file, { status: 'saved', localPath: path, sizeBytes: blob.size });
  }
  await staging.clear(jobId, index);
  const source = await openFile(page, attachmentUrl(file, snapshot));
  file.filename = downloadFilename(source.disposition, file.filename);
  const path = pathFor(file.filename), expected = [source.expectedBytes, file.expectedBytes].filter(Number.isSafeInteger);
  for (const size of expected) room(path, size);
  let position = 0, part = 0;
  for await (const bytes of source.chunks) {
    room(path, position + bytes.length);
    // The next chunk is not requested before this one is stored.
    await staging.put(jobId, index, part++, bytes);
    position += bytes.length;
  }
  if (expected.some(size => size !== position)) throw new Error('FILE_LENGTH_MISMATCH');
  const blob = await staging.blob(jobId, index, source.mimeType || file.mimeType);
  if (blob.size !== position) throw new Error('STAGED_FILE_LENGTH_MISMATCH');
  await zip.add(path, blob);
  Object.assign(file, { status: 'saved', localPath: path, sizeBytes: position, mimeType: source.mimeType || file.mimeType });
}

async function saveFiles(job, snapshot, zip, staging) {
  const total = snapshot.attachments.length;
  for (const [index, file] of snapshot.attachments.entries()) {
    if (!job.includeFiles) { file.status = 'skipped'; continue; }
    await report(`Saving file ${index + 1} of ${total}: ${file.filename}`, index, total);
    for (let attempt = 0; attempt < 3; attempt++) {
      try { await saveFile(snapshot, file, index, zip, staging); delete file.error; break; } catch (error) {
        if (cancelled || error.message === 'CANCELLED') throw new Error('CANCELLED');
        Object.assign(file, { status: 'failed', localPath: null, error: /^[A-Z_0-9:]+$/.test(error.message) ? error.message : 'FILE_UNAVAILABLE' });
        if (!RETRY.test(file.error)) break;
        if (attempt < 2) await wait(1000 * (attempt + 1));
      } finally {
        try { await staging.clear(jobId, index); } catch { if (!snapshot.warnings.includes('EXPORT_STORAGE_CLEANUP_FAILED')) snapshot.warnings.push('EXPORT_STORAGE_CLEANUP_FAILED'); }
      }
    }
  }
}

async function buildZip(job, snapshot, staging) {
  // Keep room for the readable parts even when the files fill the archive.
  const reserved = new Blob([toMarkdown(snapshot), toWebPage(snapshot), JSON.stringify(snapshot.attachments.map(attachmentReport))]).size + 1024 * 1024 + snapshot.attachments.length * 4096;
  const zip = new SimpleZip({ reservedEntries: 3, reservedBytes: reserved });
  await saveFiles(job, snapshot, zip, staging);
  await verify(snapshot);
  const failed = snapshot.attachments.filter(file => file.status === 'failed').length;
  const complete = snapshot.completeness.complete && !failed;
  zip.releaseReservedSpace();
  await zip.add('transcript.md', toMarkdown(snapshot));
  await zip.add('transcript.html', toWebPage(snapshot));
  await zip.add('export-report.json', JSON.stringify({
    version: 1, complete, source: snapshot.source, chatId: snapshot.chatId, leafId: snapshot.leafId, exportedAt: snapshot.exportedAt, completeness: snapshot.completeness,
    messageCount: snapshot.messages.length, textLines: snapshot.messages.reduce((sum, message) => sum + message.text.split('\n').length, 0),
    warnings: [...new Set(snapshot.warnings)], files: snapshot.attachments.map(attachmentReport),
  }, null, 2));
  return { blob: zip.toBlob(), ext: 'zip', complete };
}

async function verify(snapshot) {
  let problem = null;
  try { if (!(await page('verify')).unchanged) problem = 'SOURCE_CHANGED_DURING_EXPORT'; } catch { problem = 'SOURCE_VERIFICATION_FAILED'; }
  if (cancelled) throw new Error('CANCELLED');
  if (problem) { snapshot.completeness.complete = false; snapshot.warnings.push(problem); }
}

async function buildText(job, snapshot) {
  for (const file of snapshot.attachments) file.status = 'skipped';
  await verify(snapshot);
  const format = FORMATS[job.format];
  return { blob: new Blob([format.build(snapshot)], { type: format.type }), ext: format.ext, complete: snapshot.completeness.complete };
}

async function startDownload(url, title, ext, complete) {
  const stamp = new Date().toLocaleString('sv-SE').slice(0, 16).replace(':', '.');
  const name = title => `HotSwap-Claude-Exports/${title} ${stamp}${complete ? '' : ' INCOMPLETE'}.${ext}`;
  try { return await chrome.downloads.download({ url, filename: name(titleName(title)), saveAs: false }); }
  // Some titles make a name one browser or system refuses.
  catch { return chrome.downloads.download({ url, filename: name('Claude chat'), saveAs: false }); }
}

async function run() {
  let staging, objectUrl, status = 'error', message = '';
  try {
    let job;
    // This page can load before the worker has noted its tab.
    for (let attempt = 0; attempt < 40 && !job; attempt++) { try { job = await send('get'); } catch { await wait(50); } }
    if (!job || !['starting', 'running'].includes(job.status)) throw new Error('EXPORT_JOB_UNAVAILABLE');
    await report('Reading the conversation');
    const snapshot = await readSnapshot(page, job.chatId);
    document.title = `Exporting ${snapshot.title}`;
    byId('title').textContent = snapshot.title;
    let result;
    if (job.format === 'zip') {
      staging = await openExportStaging();
      await staging.prune(jobId);
      result = await buildZip(job, snapshot, staging);
    } else result = await buildText(job, snapshot);
    await report(result.complete ? 'Saving' : 'Saving an incomplete export');
    objectUrl = URL.createObjectURL(result.blob);
    downloadId = await startDownload(objectUrl, snapshot.title, result.ext, result.complete);
    await send('download', { downloadId });
    await downloadEnd(downloadId);
    settled = true;
    const count = value => snapshot.attachments.filter(file => file.status === value).length;
    status = result.complete ? 'complete' : 'incomplete';
    await send('finish', { status, info: { title: snapshot.title, messages: snapshot.messages.length, filesSaved: count('saved'), filesFailed: count('failed') } });
    end(result.complete ? 'Export saved' : 'Export saved, with gaps', result.complete ? 'You can close this tab.' : job.format === 'zip' ? 'Some content or files could not be read. Open export-report.json in the ZIP to see which.' : 'Part of the conversation could not be read. Reload the chat and try again.');
  } catch (error) {
    status = cancelled || error.message === 'CANCELLED' ? 'cancelled' : 'error';
    message = status === 'cancelled' ? 'Export cancelled.' : error.message === 'DOWNLOAD_INTERRUPTED' ? 'The browser could not save the file.' : readError(error.message);
    end(status === 'cancelled' ? 'Export cancelled' : 'Export failed', message);
    try { await send('finish', { status, error: message }); } catch { /* already ended */ }
  } finally {
    finished = true;
    clearInterval(heartbeat);
    try { await send('page', { action: 'release' }); } catch { /* the page has moved on */ }
    if (downloadId !== null && !settled) {
      try { await chrome.downloads.cancel(downloadId); } catch { /* already settled */ }
      try { await downloadEnd(downloadId); } catch { /* interruption confirmed */ }
    }
    // The browser reads from this address until the download has settled.
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    if (staging) { try { await staging.clear(jobId); } catch { /* pruned by the next export */ } finally { staging.close(); } }
    // Nobody is looking and nothing is left to read here.
    const tab = status === 'complete' && await chrome.tabs.getCurrent();
    if (tab && !tab.active) chrome.tabs.remove(tab.id);
  }
}
run();
