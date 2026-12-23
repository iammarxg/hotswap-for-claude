import test from 'node:test';
import assert from 'node:assert/strict';
import { person, until } from './support/browser.mjs';
import { startWorker } from './support/worker.mjs';

const ann = person(1), ben = person(2);
const start = () => startWorker({ people: [ann, ben], signedIn: ann, saved: [ann, ben], active: 'saved-1' });

test('every command only answers the pages it was made for', async () => {
  const browser = await start(), before = JSON.stringify(browser.local);
  const popup = {}, dashboard = { url: `${browser.root}dashboard.html#chats`, tab: { id: 3 } }, runner = { url: `${browser.root}export-runner.html#x`, tab: { id: 4 } };
  const claude = { url: 'https://claude.ai/chat/x', tab: { id: 5 }, frameId: 0 }, web = { url: 'https://example.com/', tab: { id: 6 }, frameId: 0 };
  const other = { url: `${browser.root}other.html` }, foreign = { id: 'another-extension', url: `${browser.root}popup.html` }, nameless = { url: undefined };
  const refused = async (cmd, sender, args = {}) => assert.equal((await browser.ask(cmd, args, sender)).code, 'rejected', `${cmd} from ${sender.url || 'popup'}`);
  for (const cmd of ['backup.export', 'backup.preview', 'backup.confirm', 'backup.cancel']) for (const sender of [dashboard, runner, claude, web, other, foreign, nameless, { url: `${browser.root}popup.html`, tab: { id: 9 } }]) await refused(cmd, sender);
  for (const cmd of ['accounts.switch', 'accounts.save', 'accounts.remove', 'settings.patch', 'handoff.start', 'ai.connect', 'app.diagnostics', 'export.start']) for (const sender of [runner, claude, web, other, foreign, nameless]) await refused(cmd, sender);
  for (const cmd of ['export.get', 'export.page', 'export.finish', 'export.download']) for (const sender of [popup, dashboard, claude, web, foreign]) await refused(cmd, sender);
  for (const cmd of ['channels.add', 'chats.read', 'history.clear']) for (const sender of [popup, runner, claude, web]) await refused(cmd, sender);
  for (const cmd of ['usage.stream', 'pill.state', 'pill.switch', 'pill.move']) for (const sender of [popup, dashboard, web, { ...claude, frameId: 1 }]) await refused(cmd, sender);
  for (const cmd of ['constructor', '__proto__', 'toString', '', undefined, 'accounts']) await refused(cmd, popup);
  assert.equal(JSON.stringify(browser.local), before);
});

test('the pill answers only while it is on and shows no address or cookie', async () => {
  const browser = await start(), page = { url: 'https://claude.ai/new', tab: { id: 5 }, frameId: 0 };
  assert.equal((await browser.ask('pill.state', {}, page)).code, 'off');
  assert.equal((await browser.ask('pill.switch', { id: 'saved-2' }, page)).code, 'off');
  const tab = browser.addTab('https://claude.ai/new');
  await browser.ask('settings.patch', { patch: { pagePill: true } });
  assert.deepEqual(browser.registered.map(item => item.id), ['hotswap-pill']);
  assert.equal(browser.scripts.at(-1).target.tabId, tab.id);
  const { data } = await browser.ask('pill.state', {}, page);
  assert.equal(data.name, 'Person 1');
  assert.deepEqual(data.others.map(item => item.name), ['Person 2']);
  assert.ok(!/@|synthetic-session/.test(JSON.stringify(data)));
  for (const place of [{ side: 'top', bottom: 5 }, { side: 'left', bottom: -1 }, { side: 'left', bottom: '5' }, { side: 'left', bottom: 9000 }, {}]) assert.equal((await browser.ask('pill.move', place, page)).code, 'rejected');
  assert.equal(browser.local.meta.pill, undefined);
  await browser.ask('pill.move', { side: 'left', bottom: 120, more: 'text' }, page);
  assert.deepEqual((await browser.ask('pill.state', {}, page)).data.place, { side: 'left', bottom: 120 });
  assert.equal((await browser.ask('pill.switch', { id: 'saved-2' }, page)).ok, true);
  assert.equal(browser.live(), ben.session);
  await browser.ask('settings.patch', { patch: { pagePill: false } });
  assert.equal(browser.registered.length, 0);
});

test('bugs are not shown word for word, and settings accept known values only', async () => {
  const browser = await start(), warn = console.warn, warned = [];
  console.warn = (...args) => warned.push(args.join(' '));
  try {
    const reply = await browser.ask('settings.patch', { patch: null });
    assert.equal(reply.ok, false);
    browser.storageFails = 'QuotaExceededError: secret-value';
    const failed = await browser.ask('accounts.rename', { id: 'saved-1', label: 'New' });
    assert.deepEqual([failed.code, failed.error], ['storage', 'The browser has no space left for HotSwap.']);
    browser.storageFails = null;
    chrome.cookies.getAll = async () => { throw new TypeError('synthetic-session-1 leaked'); };
    const broken = await browser.ask('accounts.save');
    assert.ok(!/synthetic/.test(broken.error + warned.join()), broken.error);
  } finally { console.warn = warn; }
  for (const patch of [{ theme: 'blue' }, { unknown: 1 }, { threshold: 81 }, { customPrompts: 'x' }]) assert.equal((await browser.ask('settings.patch', { patch })).ok, false);
  assert.equal((await browser.ask('settings.patch', { patch: { theme: 'light', threshold: 90 } })).data.threshold, 90);
});

test('the report for bug descriptions names nobody', async () => {
  const browser = await start();
  await browser.ask('accounts.refresh');
  await browser.ask('settings.patch', { patch: { customPrompts: [{ id: 'mine', name: 'Private prompt', text: 'private words' }] } });
  const { data } = await browser.ask('app.diagnostics');
  assert.match(data, /Accounts: 2 saved, active yes/);
  assert.match(data, /1\. plan pro, 3 cookies, signed out no, usage api, 2 limits/);
  assert.ok(!/Person|person|example|synthetic|private|Private|00000000/.test(data), data);
});

test('the dashboard opens once and is brought to the front afterwards', async () => {
  const browser = await start();
  browser.events.installed.fire({ reason: 'install' });
  await until(() => browser.tabs.some(tab => tab.url.endsWith('dashboard.html')));
  await browser.ask('app.dashboard', { page: 'connections' });
  await browser.ask('app.dashboard', { page: 'javascript:alert(1)' });
  assert.deepEqual(browser.tabs.map(tab => tab.url), [`${browser.root}dashboard.html#connections`].map(url => url));
});
