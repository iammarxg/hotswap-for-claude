import test from 'node:test';
import assert from 'node:assert/strict';
import { person, until, uuid } from './support/browser.mjs';
import { startWorker } from './support/worker.mjs';

const ann = person(1), ben = person(2), CHAT = uuid(900);
const ok = async promise => { const reply = await promise; assert.equal(reply.ok, true, reply.error); return reply.data; };

async function start({ format = 'zip', running = true } = {}) {
  const browser = await startWorker({ people: [ann, ben], signedIn: ann, saved: [ann, ben], active: 'saved-1' });
  const source = browser.addTab(`https://claude.ai/chat/${CHAT}`, { active: true });
  browser.run = async () => ({ released: true });
  if (!running) return { browser, source };
  const { id } = await ok(browser.ask('export.start', { format })), tab = browser.tabs.find(item => item.url.includes('export-runner.html'));
  const runner = { url: tab.url, tab: { id: tab.id } };
  return { browser, source, id, tab, runner, send: (action, args = {}, sender = runner) => browser.ask(`export.${action}`, { jobId: id, ...args }, sender) };
}
const job = browser => browser.session.exportJob;

test('only the tab opened for a job can read for it, and only from the same chat and account', async () => {
  const { browser, source, id, tab, runner, send } = await start();
  assert.equal(tab.url, `${browser.root}export-runner.html#${id}`);
  for (const sender of [{ ...runner, tab: { id: 99 } }, { ...runner, tab: undefined }]) assert.equal((await send('page', { action: 'snapshot' }, sender)).ok, false);
  assert.equal((await browser.ask('export.page', { jobId: 'other', action: 'snapshot' }, runner)).ok, false);
  assert.equal((await send('page', { action: 'eval' })).ok, false);
  assert.equal(browser.scripts.length, 0);
  source.url = `https://claude.ai/chat/${uuid(901)}`;
  assert.equal((await send('page', { action: 'snapshot' })).error, 'SOURCE_NAVIGATED');
  source.url = `https://claude.ai/chat/${CHAT}`;
  browser.signIn(ben);
  assert.equal((await send('page', { action: 'snapshot' })).error, 'SOURCE_ACCOUNT_CHANGED');
  assert.equal(browser.scripts.length, 0);
  browser.signIn(ann);
  await ok(send('page', { action: 'snapshot' }));
  assert.deepEqual(browser.scripts[0].args[0], { action: 'snapshot', offset: undefined, url: undefined, jobId: id, chatId: CHAT, orgId: ann.org });
});

test('a problem in the page keeps its reason', async () => {
  const { browser, send } = await start();
  browser.run = async () => ({ failed: 'HTTP_404' });
  assert.equal((await send('page', { action: 'fileStart', url: 'https://claude.ai/api/x' })).error, 'HTTP_404');
  browser.run = async () => null;
  assert.equal((await send('page', { action: 'ping' })).error, 'READER_DID_NOT_ANSWER');
});

test('one export at a time; switching asks first and then ends it cleanly', async () => {
  const { browser, tab } = await start();
  assert.equal((await browser.ask('export.start', { format: 'zip' })).code, 'export-running');
  assert.equal((await browser.ask('accounts.switch', { id: 'saved-2' })).code, 'export-running');
  assert.equal(browser.live(), ann.session);
  await ok(browser.ask('accounts.switch', { id: 'saved-2', stopExport: true }));
  assert.equal(browser.live(), ben.session);
  assert.equal(job(browser).status, 'cancelled');
  assert.ok(!browser.tabs.some(item => item.id === tab.id), 'its tab is closed');
  assert.equal(browser.scripts[0].args[0].action, 'cancel', 'reads in the page ended before the switch');
});

test('stopping an export and giving up an unsaved account are separate answers', async () => {
  const { browser } = await start(), stranger = person(7);
  browser.people.push(stranger);
  browser.signIn(stranger);
  assert.equal((await browser.ask('accounts.switch', { id: 'saved-2', force: true })).code, 'export-running');
  const refused = await browser.ask('accounts.switch', { id: 'saved-2', stopExport: true });
  assert.equal(refused.code, 'unsaved');
  assert.equal(browser.live(), stranger.session, 'the account nobody saved is still signed in');
  await ok(browser.ask('accounts.switch', { id: 'saved-2', saveUnsaved: true }));
  assert.equal(browser.live(), ben.session);
});

test('background reads do not disturb a running export', async () => {
  const { browser } = await start(), before = JSON.stringify([...browser.jar]);
  assert.equal((await ok(browser.ask('accounts.refresh'))).refreshed, 2);
  assert.equal(JSON.stringify([...browser.jar]), before);
  assert.equal(job(browser).status, 'starting');
});

test('a late answer cannot bring a cancelled export back', async () => {
  const { browser, send } = await start();
  let answer;
  browser.run = async ({ args: [{ action }] }) => action === 'snapshot' ? new Promise(resolve => { answer = resolve; }) : { released: true };
  const reading = send('page', { action: 'snapshot' });
  await until(() => answer);
  await ok(browser.ask('export.cancel'));
  answer({ source: 'api', orgId: ann.org, length: 10 });
  await reading;
  assert.equal(job(browser).status, 'cancelled');
  assert.equal((await send('finish', { status: 'complete' })).ok, false);
  assert.equal((await send('page', { action: 'release' })).ok, true, 'cleaning up stays possible');
  assert.equal(job(browser).status, 'cancelled');
});

test('only the export\'s own download can be tied to it', async () => {
  const { browser, send } = await start();
  browser.downloads.push({ id: 42, url: 'https://example.test/unrelated.pdf' }, { id: 43, url: `blob:${browser.root}x`, byExtensionId: 'other' }, { id: 44, url: `blob:${browser.root}x`, byExtensionId: browser.id });
  for (const downloadId of [42, 43, 99, 'x']) assert.equal((await send('download', { downloadId })).ok, false);
  await ok(send('download', { downloadId: 44 }));
  await ok(send('finish', { status: 'complete', info: { title: 'T', messages: 2, filesSaved: 1, filesFailed: 0, secret: 'x' } }));
  assert.deepEqual([job(browser).status, job(browser).info], ['complete', { title: 'T', messages: 2, filesSaved: 1, filesFailed: 0 }]);
  await until(() => browser.local.lastExport);
  assert.equal(browser.local.lastExport.downloadId, 44);
  await ok(browser.ask('export.show'));
  assert.equal(browser.shown, 44);
});

test('closing tabs: the runner cancels, the chat only marks what was read', async () => {
  const { browser, source, tab } = await start();
  await chrome.tabs.remove(source.id);
  await until(() => /chat tab was closed/.test(job(browser).progress.text));
  assert.equal(job(browser).status, 'starting');
  await chrome.tabs.remove(tab.id);
  await until(() => job(browser).status === 'cancelled');
});

test('a job whose tab is gone after a crash is cleared, a fresh one is left alone', async () => {
  const { browser, tab } = await start();
  browser.tabs = browser.tabs.filter(item => item.id !== tab.id);
  const { exportsJobs } = await browser.load('background/exports.js');
  await exportsJobs.recover();
  assert.equal(job(browser).status, 'starting');
  job(browser).createdAt -= 60000;
  await exportsJobs.recover();
  assert.equal(job(browser).status, 'cancelled');
});

test('an export needs an open chat and a known format', async () => {
  const { browser, source } = await start({ running: false });
  assert.equal((await browser.ask('export.start', { format: 'exe' })).code, 'format');
  source.url = 'https://claude.ai/new';
  assert.equal((await browser.ask('export.start', { format: 'zip' })).code, 'no-chat');
  assert.equal((await browser.ask('export.show')).code, 'missing');
});
