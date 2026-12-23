// What the worker saves to disk, and what it gives back when it is done.
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveObjectURL } from 'node:buffer';
import { person, until, wait } from './support/browser.mjs';
import { startWorker } from './support/worker.mjs';

const ann = person(1), start = () => startWorker({ people: [ann], signedIn: ann, saved: [ann], active: 'saved-1' });

test('a file counts as saved once it is on disk, and nothing stays in memory', async t => {
  const browser = await start(), { saveText } = await browser.load('background/files.js'), revoked = t.mock.method(URL, 'revokeObjectURL').mock;
  chrome.downloads.download = async options => { const id = 7 + browser.downloads.length; browser.downloads.push({ id, state: 'in_progress', ...options }); return id; };
  const end = state => { const item = browser.downloads.at(-1); item.state = state; browser.events.downloads.fire({ id: item.id, state: { current: state } }); };
  let saved = null;
  const saving = saveText('{"a":1}', 'a.json').then(id => { saved = id; });
  await until(() => browser.downloads.length === 1);
  browser.events.downloads.fire({ id: 99, state: { current: 'complete' } });
  await wait(20);
  assert.deepEqual([saved, revoked.callCount()], [null, 0], "somebody else's file changes nothing");
  assert.equal(await resolveObjectURL(browser.downloads[0].url).text(), '{"a":1}');
  end('complete');
  await saving;
  assert.deepEqual([saved, revoked.callCount(), browser.downloads[0].saveAs], [7, 1, false]);
  const lost = saveText('x', 'b.json');
  await until(() => browser.downloads.length === 2);
  end('interrupted');
  await assert.rejects(lost, /not saved completely/);
  chrome.downloads.download = async () => { throw new Error('refused'); };
  await assert.rejects(saveText('x', 'c.json'), /refused/);
  assert.equal(revoked.callCount(), 3);
});

test('a worker without Blob addresses uses a data address', async t => {
  const browser = await start(), { saveText } = await browser.load('background/files.js'), { createObjectURL } = URL;
  URL.createObjectURL = undefined;
  t.after(() => { URL.createObjectURL = createObjectURL; });
  await saveText('"ü, 100 %"', 'a.json');
  const { url } = browser.downloads[0];
  assert.ok(url.startsWith('data:application/json;charset=utf-8,'));
  assert.equal(decodeURIComponent(url.slice(url.indexOf(',') + 1)), '"ü, 100 %"');
});

test('access to an address is given back only when nothing uses it any more', async () => {
  const browser = await start(), { release } = await browser.load('background/origins.js'), { setSecret } = await browser.load('background/vault.js'), origin = 'https://one.example/*';
  const connection = id => ({ id, provider: 'custom', base: 'https://one.example/v1', name: id, model: 'm', createdAt: 1 });
  browser.granted.add(origin);
  await chrome.storage.local.set({ connections: [connection('a')], channels: [{ id: 'c', type: 'webhook', name: 'Hook', kinds: [] }] });
  await setSecret('channel:c', JSON.stringify({ url: 'https://one.example/hook' }));
  await release(origin);
  assert.ok(browser.granted.has(origin), 'a connection uses it');
  await chrome.storage.local.set({ connections: [] });
  await release(origin);
  assert.ok(browser.granted.has(origin), 'an alert channel uses it');
  await chrome.storage.local.set({ channels: [] });
  await release(origin);
  assert.ok(!browser.granted.has(origin));
});
