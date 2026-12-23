// Backups through the real popup, with real files.
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { decryptBackup, ENCRYPTED_BACKUP_KIND } from '../../extension/backup/crypto.js';
import { person } from '../support/claude.mjs';
import { ROOT, until } from '../support/driver.mjs';
import { asked, pick, saveAccounts } from '../support/steps.mjs';

const PASSWORD = 'Throwaway installed test 2026!';
const nobody = { people: () => [person(1), person(2)] };
const fixture = async name => JSON.parse(await readFile(path.join(ROOT, 'tests/fixtures', name), 'utf8'));
const settings = async b => { const popup = await b.popup(); await popup.press('Settings'); await popup.sees('Remind me'); return popup; };

async function make(popup, password, repeated = password) {
  await popup.press('Create');
  await popup.fill('Password', password);
  await popup.fill('Repeat the password', repeated);
  await popup.press('Create backup');
}
const passwords = popup => popup.evaluate(() => [...document.querySelectorAll('dialog[open] input')].map(input => input.value));

export const create = {
  name: 'create an encrypted file',
  async run(b) {
    await saveAccounts(b, ['One', 'Two']);
    const popup = await settings(b);
    await make(popup, 'short');
    await popup.sees('at least 12 characters');
    assert.deepEqual(await passwords(popup), ['', ''], 'a refused password does not stay in the fields');
    await popup.press('Cancel');
    await make(popup, PASSWORD, `${PASSWORD}?`);
    await popup.sees('The two passwords are not the same');
    assert.deepEqual(await passwords(popup), ['', '']);
    assert.deepEqual(await b.files(), [], 'no file is written for a refused password');
    await popup.press('Cancel');
    await make(popup, PASSWORD);
    await popup.sees('Backup of 2 accounts saved');
    const [file, ...more] = await b.files();
    assert.deepEqual(more, [], 'success is only reported for a finished file');
    assert.match(file, /^hotswap-for-claude-backup-encrypted-\d+\.json$/);
    const content = await readFile(path.join(b.downloads, file), 'utf8');
    assert.ok(!/synthetic-session|example\.com/.test(content), 'nothing in the file is readable');
    const envelope = JSON.parse(content), payload = await decryptBackup(envelope, PASSWORD);
    assert.equal(envelope.version, 2);
    assert.deepEqual(payload.profiles.map(profile => [profile.label, profile.cookies.find(cookie => cookie.name === 'sessionKey').value]).sort(), [['One', 'synthetic-session-1'], ['Two', 'synthetic-session-2']]);
    await popup.sees('with 2 accounts.');
    await popup.close();
  },
};

export const restore = {
  name: 'restore after a look inside',
  ...nobody,
  async run(b) {
    const file = JSON.stringify(await fixture('releases/v1.3.2.json')), count = (await decryptBackup(JSON.parse(file), 'Throwaway test passphrase 2026!')).profiles.length;
    const popup = await b.popup();
    await popup.press('Restore a backup');
    await popup.sees('Remind me');
    await pick(popup, 'this is no backup');
    await popup.sees(/not a HotSwap backup|not valid|could not be read/i);
    await pick(popup, file);
    await popup.fill('Password of this backup', 'not the password');
    await popup.press('Open backup');
    await popup.sees('password');
    await until(() => popup.evaluate(() => document.querySelector('dialog[open] .error-text').textContent), 'the wrong password is reported');
    assert.deepEqual(await passwords(popup), ['']);
    assert.deepEqual(await b.accounts(), []);
    await popup.fill('Password of this backup', 'Throwaway test passphrase 2026!');
    await popup.press('Open backup');
    await popup.sees(`Restore ${count} account`);
    assert.deepEqual(await b.accounts(), [], 'looking inside changes nothing');
    await popup.press('Cancel');
    await popup.evaluate(() => new Promise(resolve => setTimeout(resolve, 300)));
    assert.deepEqual(await b.accounts(), [], 'and neither does stepping back');
    await pick(popup, file);
    await popup.fill('Password of this backup', 'Throwaway test passphrase 2026!');
    await popup.press('Open backup');
    await popup.sees(`Restore ${count} account`);
    await popup.press('Restore');
    await popup.sees('restored');
    assert.equal((await b.accounts()).length, count);
    // The same file again adds nothing.
    await pick(popup, file);
    await popup.fill('Password of this backup', 'Throwaway test passphrase 2026!');
    await popup.press('Open backup');
    await popup.sees(`Restore ${count} account`);
    await popup.press('Restore');
    await popup.sees('Nothing new to restore');
    assert.equal((await b.accounts()).length, count);
    await popup.close();
  },
};

export const older = {
  name: 'files from every earlier version',
  ...nobody,
  async run(b) {
    const popup = await settings(b), names = (await readdir(path.join(ROOT, 'tests/fixtures/releases'))).filter(name => name.endsWith('.json'));
    assert.equal(names.length, 11);
    const files = [
      ...await Promise.all(names.map(async name => [name, await fixture(`releases/${name}`), 'Throwaway test passphrase 2026!'])),
      ...await Promise.all(['v1-ascii.json', 'v1-spaces.json', 'v1-unicode-nfd.json'].map(async name => { const { envelope, password } = await fixture(name); return [name, envelope, password]; })),
    ];
    const locked = files.filter(([, content]) => content.kind === ENCRYPTED_BACKUP_KIND).length;
    assert.deepEqual([locked, files.length - locked], [6, 8], 'files were not encrypted before 1.3.0');
    const empty = [];
    for (const [name, content, password] of files) {
      const encrypted = content.kind === ENCRYPTED_BACKUP_KIND;
      await b.run(() => chrome.storage.local.set({ profiles: {} }));
      await pick(popup, JSON.stringify(content), name);
      if (encrypted) { await popup.fill('Password of this backup', password); await popup.press('Open backup'); }
      if (password && !(await decryptBackup(content, password).catch(() => content)).profiles.length) { await popup.sees('This backup holds no accounts'); empty.push(name); continue; }
      await popup.sees(/Restore \d+ accounts?\?/);
      if (!encrypted) await popup.sees('It is not encrypted');
      await popup.press('Restore');
      const all = await until(async () => { const list = await b.accounts(); return list.length && list; }, `${name} is restored`);
      assert.ok(all.every(account => account.label && account.cookies.length), name);
    }
    assert.deepEqual(empty, ['v1-unicode-nfd.json'], 'one old file has no accounts in it');
    await popup.close();
  },
};

const call = (popup, cmd, args = {}) => popup.evaluate(async message => chrome.runtime.sendMessage(message), { cmd, ...args });

export const once = {
  name: 'a look inside is good for one restore from the same window',
  ...nobody,
  async run(b) {
    const envelope = await fixture('releases/v1.3.2.json'), password = 'Throwaway test passphrase 2026!';
    for (const cmd of ['backup.export', 'backup.preview', 'backup.confirm']) assert.deepEqual([(await b.ask(cmd, { envelope, password, token: 'x' })).code], ['rejected'], `${cmd} is refused outside the popup`);
    let popup = await settings(b);
    const first = await call(popup, 'backup.preview', { envelope, password });
    assert.equal(first.ok, true);
    assert.equal((await call(popup, 'backup.confirm', { token: 'something else' })).ok, false);
    const second = await call(popup, 'backup.preview', { envelope, password });
    assert.equal((await call(popup, 'backup.confirm', { token: first.data.token })).ok, false, 'a newer look inside replaces the older one');
    await b.stopWorker();
    assert.equal((await until(() => call(popup, 'backup.confirm', { token: second.data.token }), 'the worker is back')).ok, false, 'a restarted worker has forgotten it');
    assert.deepEqual(await b.accounts(), []);
    await popup.close();
    popup = await settings(b);
    const third = await call(popup, 'backup.preview', { envelope, password });
    assert.equal((await call(popup, 'backup.confirm', { token: third.data.token })).ok, true);
    assert.equal((await call(popup, 'backup.confirm', { token: third.data.token })).ok, false, 'and it works only once');
    await popup.close();
  },
};

export const interrupted = {
  name: 'an interrupted download is not a backup',
  async run(b) {
    await saveAccounts(b, ['One']);
    await b.run(() => { chrome.downloads.onCreated.addListener(item => { chrome.downloads.cancel(item.id).catch(() => {}); }); });
    const popup = await settings(b);
    await make(popup, PASSWORD);
    await popup.sees('The file was not saved completely');
    assert.equal((await b.storage(['meta'])).meta.backupAt ?? null, null, 'it does not count as the last backup');
    await popup.close();
  },
};

export const full = {
  name: 'full storage changes nothing',
  ...nobody,
  // Firefox has no fixed size for this storage.
  only: ['chromium', 'brave'],
  async run(b) {
    await saveAccounts(b, ['One']);
    const popup = await settings(b), { payload } = await fixture('v1-ascii.json'), before = JSON.stringify(await b.accounts());
    payload.profiles[0].cookies[0].value = 'x'.repeat(65536);
    const { data } = await call(popup, 'backup.preview', { envelope: payload, password: '' });
    await b.run(async () => { const used = await chrome.storage.local.getBytesInUse(); await chrome.storage.local.set({ filler: 'x'.repeat(chrome.storage.local.QUOTA_BYTES - used - 1024) }); });
    const reply = await call(popup, 'backup.confirm', { token: data.token });
    assert.deepEqual([reply.ok, reply.code], [false, 'storage']);
    await b.run(() => chrome.storage.local.remove('filler'));
    assert.equal(JSON.stringify(await b.accounts()), before);
    await popup.close();
  },
};

export const reminder = {
  name: 'the way from the dashboard to a new file',
  async run(b) {
    await saveAccounts(b, ['One', 'Two']);
    await b.run(async () => { const { meta } = await chrome.storage.local.get('meta'); await chrome.storage.local.set({ meta: { ...meta, news: false, installedAt: Date.now() - 40 * 86400000 } }); });
    const popup = await b.popup();
    await popup.sees('You have no backup yet');
    await popup.press('Create a backup');
    await popup.sees('Remind me');
    await popup.close();
    await asked(b, 'app.dismiss', { what: 'backup' });
    const later = await b.popup();
    await later.press('Accounts');
    assert.ok(!(await later.text()).includes('You have no backup yet'), 'it can wait a week');
    await later.close();
  },
};
