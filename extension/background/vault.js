// API keys and channel addresses. Every secret is encrypted with its own key
// that cannot be exported, and both live only in this database. Pages can ask
// whether a secret exists, never for its value.
import { serial } from './serial.js';

const STORE = 'secrets', LEGACY_KEY = 'geminiApiKey';
const encoder = new TextEncoder();
// "gemini" is the one record 1.x wrote, so it keeps its original tag.
const tagOf = name => encoder.encode(name === 'gemini' ? 'hotswap:gemini:v1' : `hotswap:secret:v1:${name}`);
const inOrder = work => serial('vault', work);

function open() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('hotswap-credentials', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('Could not open the secure storage for keys.'));
  });
}

async function run(mode, work) {
  const database = await open();
  try {
    return await new Promise((resolve, reject) => {
      let transaction;
      // Older engines do not know the durability option.
      try { transaction = database.transaction(STORE, mode, { durability: 'strict' }); } catch { transaction = database.transaction(STORE, mode); }
      const request = work(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = transaction.onerror = () => reject(new Error('Could not save this securely. Try again.'));
    });
  } finally { database.close(); }
}

async function seal(name, value) {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12)), bytes = encoder.encode(value);
  try { return { version: 1, key, iv, ciphertext: await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: tagOf(name) }, key, bytes) }; } finally { bytes.fill(0); }
}

async function unseal(name, record) {
  if (!record || record.cleared) return '';
  if (record.version !== 1) throw new Error('This saved key has an unknown format.');
  let bytes;
  try {
    bytes = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: record.iv, additionalData: tagOf(name) }, record.key, record.ciphertext));
    return new TextDecoder().decode(bytes);
  } catch { throw new Error('Could not unlock a saved key. Enter it again.'); } finally { bytes?.fill(0); }
}

const load = name => run('readonly', store => store.get(name));
const store = (name, record) => run('readwrite', target => target.put(record, name));

// The first 1.x releases kept the Gemini key in plain extension storage.
async function adoptLegacy() {
  const value = (await chrome.storage.local.get(LEGACY_KEY))[LEGACY_KEY];
  if (value === undefined) return;
  if (typeof value === 'string' && value.trim() && !await load('gemini')) {
    await store('gemini', await seal('gemini', value.trim()));
    // The old copy goes only after the new one reads back correctly.
    if (await unseal('gemini', await load('gemini')) !== value.trim()) throw new Error('Could not move a saved key to secure storage.');
  }
  await chrome.storage.local.remove(LEGACY_KEY);
}

export const getSecret = name => inOrder(async () => { if (name === 'gemini') await adoptLegacy(); return unseal(name, await load(name)); });
export const hasSecret = name => getSecret(name).then(Boolean, () => false);

export const setSecret = (name, value) => inOrder(async () => {
  if (typeof value !== 'string' || !value.trim() || value.length > 8192) throw new Error('This key is empty or too long.');
  await store(name, await seal(name, value.trim()));
  if (name === 'gemini') await chrome.storage.local.remove(LEGACY_KEY);
});

export const removeSecret = name => inOrder(async () => {
  // The marker stops an old plain copy from coming back after a crash.
  if (name === 'gemini') { await store(name, { version: 1, cleared: true }); await chrome.storage.local.remove(LEGACY_KEY); } else await run('readwrite', target => target.delete(name));
});
