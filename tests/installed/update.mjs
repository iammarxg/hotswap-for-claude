// The way most people get a new version: the browser replaces the old one in
// place, with everything it had saved.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { person } from '../support/claude.mjs';
import { ROOT, scratch, unzip, until } from '../support/driver.mjs';
import { asked } from '../support/steps.mjs';

const KEY = 'synthetic-service-key';

// A published version, from the project's own history, packaged as it was then.
async function released(version, target) {
  const folder = await scratch(`v${version}`), files = unzip(execFileSync('git', ['archive', '--format=zip', `v${version}:extension`], { cwd: ROOT, maxBuffer: 1e8 })), manifest = JSON.parse(files.get('manifest.json'));
  if (target === 'firefox') Object.assign(manifest, { background: { scripts: ['background.js'], type: 'module' }, browser_specific_settings: { gecko: { id: 'hotswap-for-claude@extension', strict_min_version: '142.0' } } });
  else manifest.background = { service_worker: 'background.js', type: 'module' };
  files.set('manifest.json', JSON.stringify(manifest));
  for (const [name, bytes] of files) if (!name.endsWith('/')) { await mkdir(path.dirname(path.join(folder, name)), { recursive: true }); await writeFile(path.join(folder, name), bytes); }
  return folder;
}

export const inPlace = {
  name: 'from 1.3.2, with accounts, settings and the Gemini key',
  options: async ({ target }) => ({ extension: await released('1.3.2', target), helper: 'popup.html' }),
  async run(b, { built, target }) {
    const old = async message => { const reply = await b.run(message => chrome.runtime.sendMessage(message), message); assert.equal(reply?.ok, true, `${message.type}: ${reply?.error}`); return reply; };
    const tab = await b.signIn(1), one = (await old({ type: 'ADD_CURRENT_ACCOUNT', label: 'Work' })).profile.id;
    await tab.goto('https://claude.ai/sign-in/2');
    const two = (await old({ type: 'ADD_CURRENT_ACCOUNT', label: 'Home' })).profile.id;
    await old({ type: 'PIN_PROFILE', profileId: one, pinned: true });
    await old({ type: 'SET_AUTO_REFRESH', enabled: true, intervalHours: 24 });
    await old({ type: 'SET_NOTIFICATIONS_ENABLED', enabled: false });
    await b.run(async key => { await chrome.storage.local.set({ theme: 'claude-light' }); const { saveGeminiApiKey } = await import(chrome.runtime.getURL('secret-vault.js')); await saveGeminiApiKey(key); }, KEY);
    const { profiles: before } = await b.storage(['profiles']);
    assert.equal(before[one].cookies.length, 3);
    b.problems.length = 0;

    await b.update(path.join(built, target));
    const view = await until(async () => { const next = await b.view(); return next?.accounts.length === 2 && next; }, 'the new version has taken over');
    assert.equal(await b.run(() => chrome.runtime.getManifest().version.split('.')[0]), '2');
    assert.deepEqual(view.accounts.map(({ id, label, pinned }) => [id, label, pinned]).sort(), [[one, 'Work', true], [two, 'Home', false]].sort());
    assert.equal(view.activeId, two);
    const { profiles, settings } = await b.storage(['profiles', 'settings']);
    assert.deepEqual(profiles[one].cookies, before[one].cookies, 'the saved sign-ins are the same');
    assert.deepEqual([settings.theme, settings.palette, settings.keepAlive, settings.keepAliveHours, settings.alertReset], ['light', 'claude', true, 24, false]);
    const left = Object.keys(await b.run(() => chrome.storage.local.get(null)));
    assert.deepEqual(left.filter(key => /theme|autoRefresh|AutoRefresh|resetNotifications|gemini|hotswap/i.test(key)), [], 'nothing old stays behind');

    b.site.others.set('generativelanguage.googleapis.com', () => ({ json: { models: [{ name: 'models/gemini-3.5-flash-lite', supportedGenerationMethods: ['generateContent'] }] } }));
    await until(async () => (await b.storage(['connections'])).connections?.length === 1, 'Gemini is a connection now');
    await asked(b, 'ai.models', { id: 'gemini' });
    assert.equal(b.site.outside.findLast(call => call.host === 'generativelanguage.googleapis.com').headers['x-goog-api-key'], KEY, 'the key still works');

    const popup = await b.popup();
    await popup.sees('Welcome to HotSwap 2');
    assert.deepEqual(await popup.evaluate(() => [document.documentElement.dataset.theme, document.documentElement.dataset.palette]), ['light', 'claude']);
    await popup.sees(/Home\s+Pro/);
    await popup.press("See what's new");
    await popup.press('Close');
    await until(async () => !(await popup.text()).includes('Welcome to HotSwap 2'), 'the notice is gone');
    await popup.press('Switch to Work');
    await popup.sees('Switched to Work');
    assert.equal(await b.live(), 'synthetic-session-1');
    await until(async () => (await tab.text()).includes('Hello, Person 1'), 'the open tab follows');
    await popup.close();
  },
};
