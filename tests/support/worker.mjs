// Starts HotSwap's real background worker against a pretend browser. Every
// start gets its own copy of all modules, bound to its own browser, so a timer
// left over from one test can never reach the browser of the next.
import { registerHooks } from 'node:module';
import { installBrowser, savedProfile } from './browser.mjs';

const extension = new URL('../../extension/', import.meta.url), browsers = globalThis.hotswapBrowsers = {};
const runOf = url => url ? new URL(url).searchParams.get('run') : null;
registerHooks({
  resolve(specifier, context, next) {
    const result = next(specifier, context), run = runOf(context.parentURL);
    return run && result.url.startsWith(extension.href) ? { ...result, url: `${result.url}?run=${run}` } : result;
  },
  load(url, context, next) {
    const result = next(url, context), run = url.startsWith(extension.href) && runOf(url);
    // On the first line, so line numbers in errors stay right.
    return run ? { ...result, source: `const { chrome, indexedDB, IDBKeyRange, fetch } = globalThis.hotswapBrowsers[${run}];${result.source}` } : result;
  },
});

let run = 0;

export async function startWorker({ saved = [], active = null, stored = {}, ...options } = {}) {
  const profiles = Object.fromEntries(saved.map(who => who.session ? savedProfile(who) : who).map(profile => [profile.id, profile]));
  const browser = installBrowser({ ...options, stored: saved.length ? { profiles, activeProfileId: active, usage: {}, settings: {}, meta: { schema: 2, installedAt: Date.now(), geminiAdopted: true }, ...stored } : stored });
  const { chrome, indexedDB, IDBKeyRange, fetch } = globalThis, id = ++run;
  browsers[id] = { chrome, indexedDB, IDBKeyRange, fetch };
  browser.load = path => import(new URL(`${path}?run=${id}`, extension));
  await browser.load('background.js');
  return browser;
}
