// Runs work with the same name one after another.
const tails = new Map();

export function serial(name, work) {
  const run = (tails.get(name) || Promise.resolve()).then(work);
  const tail = run.catch(() => {});
  tails.set(name, tail);
  tail.then(() => { if (tails.get(name) === tail) tails.delete(name); });
  return run;
}

export function fail(message, code, extra = {}) { return Object.assign(new Error(message), { code, ...extra }); }
