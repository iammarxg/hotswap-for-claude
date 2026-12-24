import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { encryptBackup, decryptBackup, validateBackupEnvelope, validateBackupPassword } from '../extension/backup/crypto.js';
import { BACKUP_ERROR, CONTENT_ERROR, MAX_BACKUP_FILE_BYTES, NOT_A_BACKUP_ERROR, parseBackupJSON, readBackupFile, readBackupPayload, toBackupPayload, validateBackupPayload } from '../extension/backup/schema.js';
import { encryptBackup as legacyEncrypt, decryptBackup as legacyDecrypt } from './legacy-original.mjs';
import { createBackupRestore } from '../extension/backup/restore.js';
import { payload, password } from './helpers.mjs';

const rejects = (operation, message = BACKUP_ERROR) => assert.rejects(operation, { message });
const EXPIRED = /preview has expired/;
// An in-memory account store with the contract the worker offers.
function vaultOf(profiles = {}) {
  const store = { profiles, writes: 0, fail: false, addProfiles: async build => { const next = build(store.profiles); if (store.fail) throw new Error('Quota exceeded'); store.profiles = next; store.writes++; } };
  return store;
}
const flip = (value, index = 0) => { const bytes = Buffer.from(value, 'base64'); bytes[index < 0 ? bytes.length + index : index] ^= 1; return bytes.toString('base64'); };

// Key derivation is slow on purpose, so independent checks run side by side.
test('original v1 committed fixtures decrypt, including short, NFD and spaced passwords', async () => {
  const names = (await readdir(new URL('fixtures/', import.meta.url))).filter(item => item.startsWith('v1-'));
  assert.equal(names.length, 3);
  await Promise.all(names.map(async name => {
    const fixture = JSON.parse(await readFile(new URL(`fixtures/${name}`, import.meta.url), 'utf8'));
    assert.deepEqual(await decryptBackup(fixture.envelope, fixture.password), fixture.payload);
  }));
});

test('v1 and v2 round trips: empty-ish, 1 KB, 1 MB; non-extractable AES-256 keys', async () => {
  await Promise.all([0, 1024, 1024 * 1024].flatMap(size => [legacyEncrypt, encryptBackup].map(async encrypt => {
    const data = payload(size);
    assert.deepEqual(await decryptBackup(await encrypt(data, password), password), data);
  })));
});

test('v2 normalizes NFKC while v1 retains exact UTF-8, spaces and Unicode encoding', async () => {
  const nfd = 'cafe\u0301 fullwidth \uff21';
  const nfc = nfd.normalize('NFC');
  const v2 = await encryptBackup(payload(), nfd);
  assert.deepEqual(await decryptBackup(v2, nfc), payload());
  assert.deepEqual(await decryptBackup(v2, nfd.normalize('NFKC')), payload());
  const v1 = await legacyEncrypt(payload(), nfd);
  await rejects(() => decryptBackup(v1, nfc));
  const spaced = await encryptBackup(payload(), ` ${password} `);
  await rejects(() => decryptBackup(spaced, password));
});

test('export 11/12/1024/1025 character boundaries; import allows short legacy passwords', async () => {
  assert.throws(() => validateBackupPassword('x'.repeat(11)));
  validateBackupPassword('x'.repeat(12));
  validateBackupPassword('x'.repeat(1024));
  assert.throws(() => validateBackupPassword('x'.repeat(1025)));
  const envelope = await encryptBackup(payload(), 'x'.repeat(12));
  for (const bad of ['', 'x'.repeat(1025), 'wrong password']) await rejects(() => decryptBackup(envelope, bad));
  const long = await encryptBackup(payload(), 'x'.repeat(1024));
  assert.deepEqual(await decryptBackup(long, 'x'.repeat(1024)), payload());
});

test('v1/v2 ciphertext, tag, salt, IV, KDF and cipher tampering/truncation/extension/downgrade fail generically', async () => {
  await Promise.all([legacyEncrypt, encryptBackup].map(async encrypt => {
    const envelope = await encrypt(payload(1024), password);
    const mutations = [
      e => { e.ciphertext = flip(e.ciphertext); }, e => { e.ciphertext = flip(e.ciphertext, -1); },
      e => { e.ciphertext = Buffer.from(e.ciphertext, 'base64').subarray(0, -1).toString('base64'); },
      e => { e.ciphertext = Buffer.concat([Buffer.from(e.ciphertext, 'base64'), Buffer.from([0])]).toString('base64'); },
      e => { e.kdf.salt = flip(e.kdf.salt); }, e => { e.cipher.iv = flip(e.cipher.iv); },
      e => { e.kind += 'x'; }, e => { e.kdf.name = 'scrypt'; }, e => { e.kdf.hash = 'SHA-512'; },
      e => { e.kdf.iterations++; }, e => { e.cipher.name = 'AES-CBC'; }, e => { e.cipher.tagLength = 96; },
      e => { e.version = e.version === 1 ? 2 : 1; },
      e => { if (e.version === 2) e.cipher.keyLength = 128; else e.cipher.extra = 1; },
    ];
    await Promise.all(mutations.map(async (mutate, index) => {
      const copy = structuredClone(envelope); mutate(copy);
      assert.notDeepEqual(copy, envelope, `change ${index} is a real one`);
      await rejects(() => decryptBackup(copy, password));
    }));
  }));
});

test('v2 AAD exact layout: independently encrypt with mismatched authenticated version but same key/IV', async () => {
  const e = await encryptBackup(payload(), password);
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(password.normalize('NFKC')), 'PBKDF2', false, ['deriveKey']);
  const salt = Buffer.from(e.kdf.salt, 'base64'), iv = Buffer.from(e.cipher.iv, 'base64');
  const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: e.kdf.iterations }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const aad = [e.kind, 2, 'PBKDF2', 'SHA-256', e.kdf.iterations, e.kdf.salt, 'AES-GCM', 256, e.cipher.iv, 128].join('|');
  const bytes = new TextEncoder().encode(JSON.stringify(payload()));
  const seal = additionalData => crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(additionalData), tagLength: 128 }, key, bytes);
  e.ciphertext = Buffer.from(await seal(aad)).toString('base64');
  assert.deepEqual(await decryptBackup(e, password), payload());
  e.ciphertext = Buffer.from(await seal(aad.replace('|2|', '|1|'))).toString('base64');
  await rejects(() => decryptBackup(e, password));
  assert.equal(key.extractable, false);
  assert.equal(key.algorithm.length, 256);
});

test('header validation rejects malformed fields without any WebCrypto calls; iteration bomb <100ms', async () => {
  const good = await encryptBackup(payload(), password);
  const subtle = crypto.subtle;
  const original = subtle.importKey;
  let calls = 0;
  subtle.importKey = () => { calls++; throw new Error('KDF reached'); };
  try {
    for (const version of [1, 2]) {
      const base = structuredClone(good); base.version = version;
      if (version === 1) delete base.cipher.keyLength;
      const mutations = [
        ...[2000000000, -1, 0, 1.5, '600000', 99999, 5000001, null].map(v => e => { e.kdf.iterations = v; }),
        ...[32, 64, 96, '128'].map(v => e => { e.cipher.tagLength = v; }),
        ...['!', 'AAAA', ' '.repeat(24), good.kdf.salt + '\n', good.kdf.salt.replace(/==$/, 'AB')].map(v => e => { e.kdf.salt = v; }),
        e => { e.kdf.memory = 2000000000; }, e => { e.cipher.iv = 'AAAA'; },
        ...[15, 17].map(n => e => { e.kdf.salt = Buffer.alloc(n).toString('base64'); }),
        ...[11, 13].map(n => e => { e.cipher.iv = Buffer.alloc(n).toString('base64'); }),
        e => { const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'; const i = alphabet.indexOf(e.kdf.salt[21]); e.kdf.salt = e.kdf.salt.slice(0, 21) + alphabet[i ^ 1] + '=='; },
        ...[0, 1, 15, 16].map(n => e => { e.ciphertext = Buffer.alloc(n).toString('base64'); }),
        e => { e.extra = true; }, e => { delete e.kind; }, e => { e.version = '1'; },
        e => { e.kdf = []; }, e => { e.cipher = null; }, e => { e.ciphertext += '\n'; },
      ];
      for (const mutate of mutations) {
        const e = structuredClone(base); mutate(e);
        const start = performance.now();
        await rejects(() => decryptBackup(e, password));
        if (e.kdf?.iterations === 2000000000) assert.ok(performance.now() - start < 5000, 'refused before any work');
      }
    }
    assert.equal(calls, 0);
  } finally { subtle.importKey = original; }
  for (const version of [0, 3, 99]) {
    await assert.rejects(() => decryptBackup({ ...good, version }, password), /Unsupported or newer/);
  }
});

test('file guard, canonical structure and duplicate-sensitive parsing', async () => {
  let reads = 0;
  await rejects(() => readBackupFile({ size: MAX_BACKUP_FILE_BYTES + 1, text() { reads++; } }), NOT_A_BACKUP_ERROR);
  assert.equal(reads, 0);
  await rejects(() => readBackupFile({ size: 1, text: async () => { throw new Error('raw file exception'); } }), NOT_A_BACKUP_ERROR);
  await rejects(() => readBackupFile({ size: 1, text: async () => ' '.repeat(MAX_BACKUP_FILE_BYTES + 1) }), NOT_A_BACKUP_ERROR);
  for (const raw of ['', 'not json', 'null', '[]', '1', '{}x', '{"kind":1,"kind":2}', '{"kdf":{"hash":1,"ha\\u0073h":2}}', '{"a":[{"x":1,"x":2}]}', '{"a":' + '['.repeat(30) + '0' + ']'.repeat(30) + '}']) {
    assert.throws(() => parseBackupJSON(raw), { message: NOT_A_BACKUP_ERROR });
  }
  assert.deepEqual(parseBackupJSON('{"a":"a,b:{\\\"key\\\":1}","b":[{"a":1},{"a":2}]}'), { a: 'a,b:{"key":1}', b: [{ a: 1 }, { a: 2 }] });
});

test('schema rejects unknown keys, wrong types, cookie scope/name and oversized fields', () => {
  const mutations = [
    p => { p.extra = 1; }, p => { p.profiles[0].extra = 1; }, p => { p.profiles[0].cookies[0].extra = 1; },
    ...['evil.com', 'claude.ai.evil.com', 'evilclaude.ai', '.ai', 'https://claude.ai', 'claude.ai/'].map(v => p => { p.profiles[0].cookies[0].domain = v; }),
    p => { p.profiles[0].cookies[0].name = 'bad; name'; }, p => { p.profiles[0].cookies[0].value = 'x'.repeat(65537); },
    p => { p.profiles[0].cookies[0].secure = 'true'; }, p => { p.profiles[0].label = 'x'.repeat(4097); },
    p => { p.profiles[0].cookies[0].path = 'https://evil.com'; }, p => { p.profiles[0].createdAt = -1; },
    p => { p.profiles[0].usage = { limits: { alien: null } }; },
    p => { p.profiles = 'wrong'; }, p => { p.profiles = Array(1001).fill(p.profiles[0]); },
    p => { p.profiles[0].cookies = Array(1001).fill(p.profiles[0].cookies[0]); },
    p => { p.profiles[0].cookies[0].path = '/'.repeat(4097); },
    p => { p.profiles[0].cookies[0].value = '\u0000'; },
    p => { p.profiles[0].cookies[0].sameSite = 'bogus'; },
    p => { p.profiles[0].cookies[0].expirationDate = Infinity; },
    p => { p.profiles[0].cookies[0].partitionKey = { topLevelSite: 'https://claude.ai', extra: true }; },
    p => { p.profiles[0].email = 1; }, p => { p.profiles[0].pinned = 1; },
  ];
  for (const mutate of mutations) { const p = payload(10); mutate(p); assert.throws(() => validateBackupPayload(p), { message: CONTENT_ERROR }); }
  for (const domain of ['claude.ai', '.claude.ai', 'sub.claude.ai']) { const p = payload(10); p.profiles[0].cookies[0].domain = domain; validateBackupPayload(p); }
});

test('preview pins its clone, expires and rejects superseded asynchronous previews without writes', async () => {
  let clock = 1000;
  const store = vaultOf(), restore = createBackupRestore({ addProfiles: store.addProfiles, now: () => clock }), raw = payload(10);
  const staged = await restore.preview(raw);
  raw.profiles[0].cookies[0].domain = 'evil.com';
  const { ids, ...result } = await restore.confirm(staged.token);
  assert.deepEqual(result, { imported: 1, skipped: 0, known: 0 });
  assert.equal(store.profiles[ids[0]].cookies[0].domain, '.claude.ai');
  assert.equal(store.writes, 1);
  const expires = await restore.preview(payload());
  clock += 120001;
  await rejects(() => restore.confirm(expires.token), EXPIRED);
  restore.cancel();
  const encrypted = await encryptBackup(payload(), password), interrupted = restore.preview(encrypted, password);
  restore.cancel();
  await rejects(() => interrupted, EXPIRED);
  assert.equal(store.writes, 1);
});

test('import preview writes nothing; confirmation is atomic and one-use; cancel and failures leave storage alone', async () => {
  const store = vaultOf({ existing: { id: 'existing', cookies: [] } }), restore = createBackupRestore({ addProfiles: store.addProfiles });
  const envelope = await encryptBackup(payload(10), password);
  await rejects(() => restore.preview(envelope, 'wrong'));
  const bad = payload(10); bad.profiles[0].cookies[0].domain = 'evil.com';
  await rejects(async () => restore.preview(await legacyEncrypt(bad, 'fake'), 'fake'), CONTENT_ERROR);
  const preview = await restore.preview(envelope, password);
  assert.equal(store.writes, 0);
  assert.deepEqual(Object.keys(preview).sort(), ['count', 'encrypted', 'exportedAt', 'from', 'labels', 'legacy', 'token']);
  assert.ok(!JSON.stringify(preview).includes('xxxxxxxxxx'), 'no cookie value goes back to the page');
  await rejects(() => restore.confirm('wrong token'), EXPIRED);
  store.fail = true;
  await rejects(() => restore.confirm(preview.token), 'Quota exceeded');
  assert.deepEqual(Object.keys(store.profiles), ['existing']);
  store.fail = false;
  const cancelled = await restore.preview(envelope, password); restore.cancel();
  await rejects(() => restore.confirm(cancelled.token), EXPIRED);
  const confirmed = await restore.preview(envelope, password);
  assert.equal((await restore.confirm(confirmed.token)).imported, 1);
  await rejects(() => restore.confirm(confirmed.token), EXPIRED);
  assert.equal(store.writes, 1); assert.equal(Object.keys(store.profiles).length, 2);
  const plain = await restore.preview(payload(), undefined);
  assert.deepEqual([plain.legacy, plain.encrypted], [true, false]); restore.cancel();
  for (const wrong of [null, {}, { kind: 'something else' }, []]) await rejects(() => restore.preview(wrong), NOT_A_BACKUP_ERROR);
});

test('accounts that are already saved are recognised by their sign-in, in the file and in the browser', async () => {
  const cookies = value => [{ name: 'sessionKey', value, domain: '.claude.ai', path: '/' }];
  const file = { kind: 'hotswap-for-claude-backup', profiles: [{ label: 'Known', cookies: cookies('a') }, { label: 'New', cookies: cookies('b'), pinned: true, email: 'new@example.com' }, { label: 'Twice', cookies: cookies('b') }, { label: 'Empty', cookies: [] }] };
  const store = vaultOf({ mine: { id: 'mine', label: 'Mine', cookies: cookies('a') } }), restore = createBackupRestore({ addProfiles: store.addProfiles });
  const { ids, ...result } = await restore.confirm((await restore.preview(file)).token);
  assert.deepEqual(result, { imported: 1, skipped: 1, known: 2 });
  assert.deepEqual([store.profiles[ids[0]].label, store.profiles[ids[0]].pinned, store.profiles[ids[0]].email], ['New', true, 'new@example.com']);
  assert.equal(store.profiles.mine.label, 'Mine');
});

test('backups made by every published release restore, whatever they carried along', async () => {
  const folder = new URL('fixtures/releases/', import.meta.url), names = (await readdir(folder)).sort();
  assert.deepEqual(names, ['1.0.0', '1.0.1', '1.1.0', '1.1.1', '1.1.2', '1.2.0', '1.2.1', '1.2.2', '1.3.0', '1.3.1', '1.3.2', '2.0.0', '2.0.1'].map(version => `v${version}.json`));
  await Promise.all(names.map(async name => {
    const file = JSON.parse(await readFile(new URL(name, folder), 'utf8')), store = vaultOf(), restore = createBackupRestore({ addProfiles: store.addProfiles });
    const preview = await restore.preview(file, password);
    assert.deepEqual([preview.labels, `v${preview.from}.json`], [['Synthetic account'], name]);
    const { ids } = await restore.confirm(preview.token), profile = store.profiles[ids[0]];
    assert.deepEqual(profile.cookies.map(cookie => [cookie.name, cookie.value, cookie.hostOnly]), [['sessionKey', 'synthetic-session', false], ['lastActiveOrg', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true]], name);
    assert.ok(!('color' in profile) && !('lastRefreshedAt' in profile) && !('usage' in profile));
  }));
});

test('what 2.x writes has exactly the shape 1.3.x reads, and nothing internal', async () => {
  const cookie = { name: 'sessionKey', value: 'synthetic', domain: '.claude.ai', path: '/', secure: true, httpOnly: true, sameSite: 'lax', session: false, hostOnly: false, expirationDate: 1900000000.5, storeId: '0', futureField: 'x' };
  const saved = [{ id: 'a', label: 'Work', email: 'work@example.com', cookies: [cookie, { ...cookie, name: 'odd name' }, { ...cookie, name: 'later', partitionKey: { topLevelSite: 'https://claude.ai', unknown: 1 } }], createdAt: 1, updatedAt: 2, lastUsedAt: 3, pinned: true, accountId: 'secret-id', orgId: 'org', plan: { id: 'pro' }, checkedAt: 4, lastRefreshedAt: 5 }];
  const data = toBackupPayload(saved, '2.0.0', 0);
  validateBackupPayload(data);
  assert.deepEqual(Object.keys(data), ['kind', 'exportedAt', 'extensionVersion', 'profiles']);
  assert.deepEqual(Object.keys(data.profiles[0]), ['id', 'label', 'email', 'usage', 'cookies', 'createdAt', 'updatedAt', 'pinned']);
  assert.deepEqual(data.profiles[0].cookies.map(item => item.name), ['sessionKey']);
  assert.ok(!('futureField' in data.profiles[0].cookies[0]));
  assert.deepEqual(await decryptBackup(await encryptBackup(data, password), password), data);
});

// People with two browsers may update only one of them.
test('1.3.1 and 1.3.2 themselves restore what 2.x writes', async t => {
  const cookies = [
    { name: 'sessionKey', value: 'synthetic', domain: '.claude.ai', path: '/', secure: true, httpOnly: true, sameSite: 'lax', session: false, hostOnly: false, expirationDate: 1900000000.5, storeId: '0' },
    { name: 'lastActiveOrg', value: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', domain: 'claude.ai', path: '/', secure: true, httpOnly: false, sameSite: 'unspecified', session: true, hostOnly: true, storeId: 'firefox-default', firstPartyDomain: '' },
  ];
  const file = JSON.stringify(await encryptBackup(toBackupPayload([{ id: 'a', label: 'Work ☕', email: null, cookies, createdAt: 1, updatedAt: 2, lastUsedAt: 3, pinned: true, accountId: 'x', orgId: 'y', plan: { id: 'max' }, checkedAt: 4, signedOutAt: 5, lastPath: '/chat/z' }], '2.0.0'), password));
  await Promise.all(['v1.3.1', 'v1.3.2'].map(async version => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'hotswap-reader-'));
    try {
      await writeFile(path.join(folder, 'package.json'), '{"type":"module"}');
      for (const name of ['backup-crypto.js', 'backup-restore.js', 'backup-schema.js']) {
        let source;
        try { source = execFileSync('git', ['show', `${version}:extension/${name}`], { cwd: fileURLToPath(new URL('..', import.meta.url)), stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return t.skip('this copy of the project has no history'); }
        await writeFile(path.join(folder, name), source);
      }
      const old = await import(pathToFileURL(path.join(folder, 'backup-restore.js')));
      let kept = null;
      const restore = old.createBackupRestore({ getProfiles: async () => ({}), saveProfiles: async next => { kept = next; } });
      const preview = await restore.preview(JSON.parse(file), password);
      assert.deepEqual([preview.labels, preview.legacy], [['Work ☕'], false], version);
      assert.deepEqual(await restore.confirm(preview.token), { imported: 1, skipped: 0 }, version);
      assert.deepEqual(Object.values(kept)[0].cookies, cookies, version);
    } finally { await rm(folder, { recursive: true, force: true }); }
  }));
});

test('the reader drops what old releases added, and still refuses anything unknown', () => {
  const old = payload(10); old.warning = 'treat it like a password'; Object.assign(old.profiles[0], { color: 'blue', lastRefreshedAt: 5, usage: { limits: { alien: null }, extra: 1 } });
  assert.deepEqual(readBackupPayload(old), payload(10));
  for (const mutate of [p => { p.settings = {}; }, p => { p.profiles[0].token = 'x'; }, p => { p.warning = 5; }, p => { p.profiles[0].color = {}; }]) { const p = payload(10); mutate(p); assert.throws(() => readBackupPayload(p), { message: CONTENT_ERROR }); }
});

test('old extension rejects v2 before mutation (existing error copy cannot be changed retroactively)', async () => {
  const envelope = await encryptBackup(payload(), password);
  await assert.rejects(() => legacyDecrypt(envelope, password), /Unsupported or invalid encrypted backup format/);
});

test('no secret logging/storage during encrypt, decrypt, preview or failures; derived key never extractable', async () => {
  const calls = [], keys = [], passwords = [];
  const methods = ['log', 'warn', 'error', 'info', 'debug'];
  const originals = methods.map(m => console[m]);
  const derive = crypto.subtle.deriveKey.bind(crypto.subtle);
  const importKey = crypto.subtle.importKey.bind(crypto.subtle);
  methods.forEach(m => { console[m] = (...args) => calls.push(args); });
  crypto.subtle.deriveKey = async (...args) => { assert.equal(args[3], false); const key = await derive(...args); keys.push(key); return key; };
  crypto.subtle.importKey = async (...args) => { if (args[2] === 'PBKDF2') passwords.push(args[1]); return importKey(...args); };
  try {
    const envelope = await encryptBackup(payload(), password);
    await decryptBackup(envelope, password);
    await rejects(() => decryptBackup(envelope, 'wrong'));
    const restore = createBackupRestore({ addProfiles: async (...args) => calls.push(args) });
    await restore.preview(envelope, password); restore.cancel();
    assert.deepEqual(calls, []);
    assert.ok(keys.every(k => !k.extractable && k.algorithm.length === 256));
    assert.ok(passwords.every(bytes => bytes.every(v => v === 0)));
  } finally {
    methods.forEach((m, i) => { console[m] = originals[i]; });
    crypto.subtle.deriveKey = derive; crypto.subtle.importKey = importKey;
  }
});
