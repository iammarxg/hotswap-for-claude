// The small part of IndexedDB that HotSwap uses, in memory, for Node tests.
const rank = key => Array.isArray(key) ? 3 : typeof key === 'string' ? 2 : 1;
export function compare(a, b) {
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  if (!Array.isArray(a)) return a < b ? -1 : a > b ? 1 : 0;
  for (let index = 0; index < Math.min(a.length, b.length); index++) { const order = compare(a[index], b[index]); if (order) return order; }
  return a.length - b.length;
}

export const IDBKeyRange = { bound: (lower, upper) => ({ includes: key => compare(key, lower) >= 0 && compare(key, upper) <= 0 }) };
const matches = (range, key) => range == null || (Array.isArray(range) || typeof range !== 'object' ? compare(range, key) === 0 : range.includes(key));

export function createIndexedDB() {
  const databases = new Map();
  const later = work => setImmediate(work);

  function connect(stores) {
    return {
      createObjectStore: name => { stores.set(name, []); },
      close() {},
      transaction(name) {
        const rows = stores.get(name), tx = {};
        let pending = 0, done = false;
        const settle = () => later(() => { if (!pending && !done) { done = true; tx.oncomplete?.(); } });
        const run = (request, compute) => {
          pending++;
          later(() => { request.result = compute(); request.onsuccess?.({ target: request }); pending--; settle(); });
          return request;
        };
        const cursor = (range, direction, withValue) => {
          const request = {}, keys = rows.filter(row => matches(range, row.key)).map(row => row.key);
          if (direction === 'prev') keys.reverse();
          const at = index => () => {
            const row = rows.find(item => keys[index] !== undefined && compare(item.key, keys[index]) === 0);
            if (keys[index] === undefined) return null;
            return { key: keys[index], ...(withValue ? { value: row?.value } : {}), continue: () => run(request, at(index + 1)) };
          };
          return run(request, at(0));
        };
        const store = {
          put: (value, key) => run({}, () => {
            const index = rows.findIndex(row => compare(row.key, key) >= 0), same = index >= 0 && compare(rows[index].key, key) === 0;
            if (index < 0) rows.push({ key, value }); else rows.splice(index, same ? 1 : 0, { key, value });
            return key;
          }),
          get: key => run({}, () => rows.find(row => compare(row.key, key) === 0)?.value),
          getAll: range => run({}, () => rows.filter(row => matches(range, row.key)).map(row => row.value)),
          delete: range => run({}, () => { for (let index = rows.length - 1; index >= 0; index--) if (matches(range, rows[index].key)) rows.splice(index, 1); }),
          clear: () => run({}, () => { rows.length = 0; }),
          openCursor: (range, direction) => cursor(range, direction, true),
          openKeyCursor: (range, direction) => cursor(range, direction, false),
        };
        settle();
        return Object.assign(tx, { objectStore: () => store });
      },
    };
  }

  return {
    databases,
    open(name) {
      const request = {};
      later(() => {
        const fresh = !databases.has(name);
        if (fresh) databases.set(name, new Map());
        request.result = connect(databases.get(name));
        if (fresh) request.onupgradeneeded?.();
        request.onsuccess?.();
      });
      return request;
    },
  };
}
