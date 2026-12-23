// Temporary, unencrypted export data. A chunk is stored here before the next one
// is requested, so a large file never sits in memory as a whole. Kept apart from
// the credential vault and cleared after every export.
export async function openExportStaging() {
  const database = await new Promise((resolve, reject) => {
    const request = indexedDB.open('hotswap-export-staging-v2', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('chunks');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('EXPORT_STORAGE_UNAVAILABLE'));
  });
  const range = (job, file) => IDBKeyRange.bound(file === undefined ? [job] : [job, file], file === undefined ? [job, []] : [job, file, []]);
  const run = (mode, operation) => new Promise((resolve, reject) => {
    const transaction = database.transaction('chunks', mode);
    let result;
    operation(transaction.objectStore('chunks'), value => { result = value; });
    transaction.oncomplete = () => resolve(result);
    transaction.onabort = transaction.onerror = () => reject(new Error('EXPORT_STORAGE_FAILED'));
  });
  return {
    put: (job, file, index, bytes) => run('readwrite', store => store.put(new Blob([bytes]), [job, file, index])),
    blob: async (job, file, type) => new Blob(await run('readonly', (store, set) => { const request = store.getAll(range(job, file)); request.onsuccess = () => set(request.result); }), { type: type || 'application/octet-stream' }),
    clear: (job, file) => run('readwrite', store => store.delete(range(job, file))),
    // Leftovers of an export that was interrupted by a crash or a restart.
    prune: job => run('readwrite', store => {
      const cursor = store.openKeyCursor();
      cursor.onsuccess = () => { const entry = cursor.result; if (!entry) return; if (entry.key[0] !== job) store.delete(entry.key); entry.continue(); };
    }),
    close: () => database.close(),
  };
}
