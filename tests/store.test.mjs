import test from 'node:test';
import assert from 'node:assert/strict';
import { jarOf, person, until } from './support/browser.mjs';
import { startWorker } from './support/worker.mjs';

const ann = person(1), ben = person(2);
// What 1.3.2 leaves in storage.
const legacy = () => ({
  profiles: {
    a: { id: 'a', label: 'Work', email: 'person1@example.com', cookies: jarOf(ann), color: 'blue', pinned: true, createdAt: 10, updatedAt: 20, lastRefreshedAt: 30, usage: { subscriptionTier: 'claude_max_5x', capturedAt: '2026-12-01T10:00:00.000Z', limits: { session: { percentage: 42, resetsAt: '2036-12-01T12:00:00.000Z' }, weekly: null, opusWeekly: { percentage: 7, resetsAt: null } } } },
    b: { id: 'b', label: 'Free', email: null, cookies: jarOf(ben), createdAt: 11, updatedAt: 21, usage: null },
    broken: { label: 'no cookies' },
  },
  activeProfileId: 'a', theme: 'claude-dark', autoRefreshEnabled: false, autoRefreshIntervalHours: 24, lastAutoRefreshAt: 99, resetNotificationsEnabled: false, resetNotificationsSeen: { x: 1 },
  pref_includeAttachments: false, pref_includeSummaryContent: false, hotswap_sse_usage: { [ben.org]: { session: { percentage: 12, resetsAt: Date.now() + 3600000 } } }, lastSuccessfulExport: 'old', hotswapExportJobV2: { status: 'complete' },
  geminiApiKey: ' synthetic-gemini-key ',
});

test('data from 1.x moves over once, keeps every account and option, and hides the key', async () => {
  const browser = await startWorker({ people: [ann, ben], signedIn: ann, stored: legacy() });
  browser.events.installed.fire({ reason: 'update', previousVersion: '1.3.2' });
  await until(() => browser.local.connections?.length);
  const { profiles, usage, settings, activeProfileId, meta, connections } = browser.local;
  assert.deepEqual(Object.keys(profiles), ['a', 'b']);
  assert.deepEqual([profiles.a.label, profiles.a.pinned, profiles.a.createdAt, profiles.a.plan.name], ['Work', true, 10, 'Max 5x']);
  assert.ok(!('color' in profiles.a) && !('usage' in profiles.a) && !('lastRefreshedAt' in profiles.a));
  assert.equal(activeProfileId, 'a');
  assert.equal(usage.b.limits[0].percent, 12);
  assert.deepEqual([settings.theme, settings.palette, settings.keepAlive, settings.keepAliveHours, settings.alertReset, settings.exportFiles, settings.handoffFiles], ['dark', 'claude', false, 24, false, false, false]);
  assert.deepEqual([meta.schema, meta.news, meta.keepAliveAt], [2, '2.0.0', 99]);
  for (const key of ['theme', 'hotswap_sse_usage', 'autoRefreshEnabled', 'resetNotificationsSeen', 'hotswapExportJobV2', 'lastSuccessfulExport', 'geminiApiKey']) assert.ok(!(key in browser.local), `${key} is gone`);
  assert.deepEqual(connections.map(item => [item.id, item.provider, item.model]), [['gemini', 'gemini', 'gemini-3.5-flash-lite']]);
  assert.ok(!JSON.stringify(browser.local).includes('synthetic-gemini-key'));
  assert.equal(await (await browser.load('background/vault.js')).getSecret('gemini'), 'synthetic-gemini-key');
  assert.ok(!browser.tabs.length, 'an update opens nothing');
  await browser.ask('ai.disconnect', { id: 'gemini' });
  browser.events.startup.fire();
  await browser.ask('app.opened');
  assert.deepEqual(browser.local.connections, [], 'a removed key does not come back');
});

test('usage of 1.x is readable before the first new reading', async () => {
  const { migrate, buildView } = await (await startWorker()).load('background/store.js');
  const next = migrate(legacy()), account = buildView(next).accounts[0];
  assert.deepEqual(account.usage.limits.map(item => [item.key, item.percent]), [['session', 42], ['weekly:opus', 7]]);
  assert.equal(account.plan.name, 'Max 5x');
  assert.equal(account.status, 'ok');
});

test('a fresh install starts empty, without news, and shows the dashboard once', async () => {
  const browser = await startWorker({ people: [ann], signedIn: ann });
  browser.events.installed.fire({ reason: 'install' });
  await until(() => browser.local.view?.live);
  assert.deepEqual(browser.local.profiles, {});
  assert.equal(browser.local.meta.news, undefined);
  assert.equal(browser.local.view.live.state, 'unsaved');
  await until(() => browser.tabs.length === 1);
});

test('simultaneous changes never lose each other, and unchanged data is not written', async () => {
  const browser = await startWorker({ people: [ann, ben], saved: [ann, ben] });
  const { change } = await browser.load('background/store.js');
  await Promise.all(Array.from({ length: 40 }, (_, index) => change(['meta'], async draft => { await null; draft.meta[`n${index}`] = index; })));
  assert.equal(Object.keys(browser.local.meta).filter(key => /^n\d+$/.test(key)).length, 40);
  const writes = browser.writes;
  await change(['profiles', 'settings'], () => {});
  assert.equal(browser.writes, writes);
  await assert.rejects(change(['profiles'], draft => { delete draft.profiles['saved-1']; throw new Error('stop'); }), /stop/);
  assert.ok(browser.local.profiles['saved-1'], 'a failed change changes nothing');
});

test('secrets are sealed per name, never readable as text, and bad records fail closed', async () => {
  const browser = await startWorker();
  const vault = await browser.load('background/vault.js');
  await vault.setSecret('connection:x', 'synthetic-secret');
  assert.equal(await vault.getSecret('connection:x'), 'synthetic-secret');
  assert.equal(await vault.hasSecret('connection:y'), false);
  const rows = (globalThis.hotswapBrowsers[Object.keys(globalThis.hotswapBrowsers).at(-1)]).indexedDB.databases.get('hotswap-credentials').get('secrets');
  assert.equal(rows[0].value.key.extractable, false);
  assert.ok(!Buffer.from(rows[0].value.ciphertext).includes('synthetic-secret'));
  rows.push({ key: 'connection:z', value: rows[0].value });
  await assert.rejects(vault.getSecret('connection:z'), /Could not unlock/, 'a record only opens under its own name');
  for (const bad of ['', '   ', 'x'.repeat(8193), null]) await assert.rejects(vault.setSecret('connection:x', bad));
  await vault.removeSecret('connection:x');
  assert.equal(await vault.getSecret('connection:x'), '');
});
