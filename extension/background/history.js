// Usage readings over time, kept in this browser for 90 days. The dashboard
// opens the same database directly.
import { DAY, MINUTE } from '../core/limits.js';

const KEEP = 90 * DAY, QUIET = 30 * MINUTE;
let opened = null;

function open() {
  return opened ||= new Promise((resolve, reject) => {
    const request = indexedDB.open('hotswap-history', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('samples');
    request.onsuccess = () => { request.result.onclose = () => { opened = null; }; resolve(request.result); };
    request.onerror = () => { opened = null; reject(new Error('Usage history is not available.')); };
  });
}

async function run(mode, work) {
  const database = await open();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction('samples', mode);
    let result;
    work(transaction.objectStore('samples'), value => { result = value; });
    transaction.oncomplete = () => resolve(result);
    transaction.onabort = transaction.onerror = () => reject(new Error('Usage history could not be saved.'));
  });
}

const range = (account, key, from = 0, to = Infinity) => IDBKeyRange.bound([account, key, from], [account, key, to]);

// A flat line needs few points: an unchanged value is stored at most twice an hour.
export function record(account, usage, now = Date.now()) {
  return run('readwrite', store => {
    for (const item of usage.limits.slice(0, 12)) {
      const last = store.openCursor(range(account, item.key), 'prev');
      last.onsuccess = () => {
        const entry = last.result;
        if (entry && entry.key[2] >= now) return;
        if (entry && entry.value.percent === item.percent && now - entry.key[2] < QUIET) return;
        store.put({ percent: item.percent, resetsAt: item.resetsAt, label: item.label }, [account, item.key, now]);
      };
    }
  });
}

export function samples(account, key, from = 0, to = Infinity) {
  return run('readonly', (store, set) => {
    const found = [], cursor = store.openCursor(range(account, key, from, to));
    cursor.onsuccess = () => {
      const entry = cursor.result;
      if (!entry) return set(found);
      found.push({ key, at: entry.key[2], percent: entry.value.percent, resetsAt: entry.value.resetsAt, label: entry.value.label });
      entry.continue();
    };
  });
}

export function everything(account, from = 0) {
  return run('readonly', (store, set) => {
    const found = [], cursor = store.openCursor(account ? IDBKeyRange.bound([account], [account, []]) : null);
    cursor.onsuccess = () => {
      const entry = cursor.result;
      if (!entry) return set(found);
      if (entry.key[2] >= from) found.push({ account: entry.key[0], key: entry.key[1], at: entry.key[2], ...entry.value });
      entry.continue();
    };
  });
}

export const size = () => run('readonly', (store, set) => { const counted = store.count(); counted.onsuccess = () => set(counted.result); });

// Drops old readings and those of accounts that are no longer saved.
export function prune(accounts, now = Date.now()) {
  const keep = new Set(accounts);
  return run('readwrite', store => {
    const cursor = store.openKeyCursor();
    cursor.onsuccess = () => {
      const entry = cursor.result;
      if (!entry) return;
      if (!keep.has(entry.key[0]) || entry.key[2] < now - KEEP) store.delete(entry.key);
      entry.continue();
    };
  });
}

export const clear = () => run('readwrite', store => { store.clear(); });
