// HotSwap the way people have it: the built packages, installed in real browsers,
// against a pretend claude.ai. Every case gets a browser and a profile of its own.
//   node tests/installed.mjs                     all cases in every browser found
//   node tests/installed.mjs firefox             one browser
//   node tests/installed.mjs chromium backup     cases with "backup" in their name
//   … --report results.json                      also writes what was run
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { person } from './support/claude.mjs';
import { startChromium } from './support/chromium.mjs';
import { build, discard, ROOT } from './support/driver.mjs';
import { startFirefox } from './support/firefox.mjs';

const args = process.argv.slice(2), at = args.indexOf('--report'), report = at < 0 ? null : args.splice(at, 2)[1];
const playwright = () => { try { return createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright').chromium.executablePath(); } catch { return null; } };
const found = list => list.find(file => file && existsSync(file)) || null;
const BROWSERS = {
  chromium: { file: found([process.env.CHROMIUM_BINARY, playwright()]), start: startChromium, target: 'chrome' },
  brave: { file: found([process.env.BRAVE_BINARY, 'C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe', '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', '/usr/bin/brave-browser']), start: startChromium, target: 'chrome' },
  firefox: { file: found([process.env.FIREFOX_BINARY, 'C:/Program Files/Mozilla Firefox/firefox.exe', '/Applications/Firefox.app/Contents/MacOS/firefox', '/usr/bin/firefox']), start: startFirefox, target: 'firefox' },
};
const wanted = args.filter(name => BROWSERS[name]), words = args.filter(name => !BROWSERS[name]);
const kinds = Object.keys(BROWSERS).filter(name => (!wanted.length || wanted.includes(name)) && (BROWSERS[name].file || (console.log(`skip  ${name}: not found on this computer`), false)));

const cases = [];
for (const file of (await readdir(path.join(ROOT, 'tests/installed'))).sort()) {
  const area = file.replace('.mjs', '');
  for (const item of Object.values(await import(`./installed/${file}`))) if (!words.length || words.some(word => `${area}: ${item.name}`.includes(word))) cases.push({ ...item, name: `${area}: ${item.name}` });
}

const limit = (work, ms) => { let timer; return Promise.race([work, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`not done after ${ms / 1000} s`)), ms); })]).finally(() => clearTimeout(timer)); };
const versions = {}, results = [], built = await build();

async function once(kind, item) {
  const { file, start, target } = BROWSERS[kind], people = item.people?.() || [person(1), person(2)], began = Date.now();
  let browser, own, error = null, problems = [];
  try {
    own = await item.options?.({ kind, target, built });
    const begin = () => start(people, { binary: file, extension: path.join(built, target), ...own });
    // A browser that does not come up says nothing about HotSwap: once more.
    browser = await begin().catch(problem => { if (problem.started !== false) throw problem; console.log(`again ${kind.padEnd(8)}  ${item.name}: the browser did not start`); return begin(); });
    versions[kind] = browser.name.replace(/^Chromium/, kind === 'brave' ? 'Brave, Chromium' : 'Chromium');
    await limit(item.run(browser, { people, kind, built, target }), item.ms || 60000);
    assert.deepEqual(browser.problems, [], 'no page and no worker reports a problem');
    assert.deepEqual(browser.site.requests.filter(request => /log-?out/i.test(request.path)), [], "Claude's logout address is never called");
    // Pages and extensions ask in "cors" mode or for a picture, a font, a frame.
    // The browsers' own services do neither.
    assert.deepEqual(browser.site.outside.filter(({ host, headers }) => (headers['sec-fetch-mode'] === 'cors' || (headers['sec-fetch-dest'] || 'empty') !== 'empty') && !browser.site.others.has(host)).map(call => `${call.method} ${call.host}`), [], 'nobody else is contacted');
  } catch (caught) { error = caught; } finally { problems = [...browser?.problems || []]; await browser?.close().catch(caught => { error ||= caught; }); }
  // An older version was unpacked for this case only.
  if (own?.extension) await discard(own.extension);
  const ms = Date.now() - began;
  results.push({ browser: kind, name: item.name, ok: !error, ms });
  console.log(`${error ? 'FAIL' : 'ok  '}  ${kind.padEnd(8)}  ${item.name}  ${(ms / 1000).toFixed(1)} s${error ? `\n      ${(error.stack || error.message).split('\n').slice(0, 14).join('\n      ')}${problems.length ? `\n      Reported: ${problems.join('\n      ')}` : ''}` : ''}`);
}

const queue = cases.flatMap(item => kinds.filter(kind => !item.only || item.only.includes(kind)).map(kind => [kind, item]));
const lanes = Math.max(2, Math.min(7, Math.floor(os.availableParallelism() / 2) - 1));
await Promise.all(Array.from({ length: lanes }, async () => { for (let next; (next = queue.shift());) await once(...next); }));
await discard(built);
const failed = results.filter(result => !result.ok).length;
console.log(`\n${results.length - failed} of ${results.length} passed in ${Object.values(versions).join(', ')}`);
if (report) await writeFile(report, `${JSON.stringify({ version: JSON.parse(await readFile(path.join(ROOT, 'extension/manifest.json'), 'utf8')).version, date: new Date().toISOString().slice(0, 10), browsers: versions, results: results.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : a.browser < b.browser ? -1 : 1).map(({ ms, ...result }) => result) }, null, 2)}\n`);
process.exit(failed || !results.length ? 1 : 0);
