// What a test can do with an installed copy of HotSwap, the same in every
// browser. A driver only has to run code in a page; everything else is here.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
export async function until(check, label, ms = 20000) {
  const end = Date.now() + ms;
  let last;
  for (;;) {
    try { const value = await check(); if (value) return value; last = null; } catch (error) { last = error; }
    if (Date.now() > end) throw new Error(`Waited too long: ${label}${last ? ` (${last.message})` : ''}`);
    await pause(50);
  }
}

export const scratch = name => mkdtemp(path.join(os.tmpdir(), `hotswap-${name}-`));
export const discard = folder => rm(folder, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }).catch(() => {});

// The packages people install, built fresh.
export async function build() {
  const folder = await scratch('build');
  execFileSync(process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'), [path.join(ROOT, 'package.py'), '--out', folder], { stdio: 'pipe' });
  return folder;
}

// A copy that may already reach a local test server, because no test can answer
// the browser's own permission question.
export async function withAccess(extension, origins) {
  if (!origins?.length) return { extension, done: async () => {} };
  const folder = await scratch('extension'), file = path.join(folder, 'manifest.json');
  await cp(extension, folder, { recursive: true });
  const manifest = JSON.parse(await readFile(file, 'utf8'));
  manifest.host_permissions.push(...origins);
  await writeFile(file, JSON.stringify(manifest));
  return { extension: folder, done: () => discard(folder) };
}

export function unzip(bytes) {
  const files = new Map(), end = bytes.length - 22;
  assert.equal(bytes.readUInt32LE(end), 0x06054b50, 'the archive is complete');
  for (let index = 0, at = bytes.readUInt32LE(end + 16); index < bytes.readUInt16LE(end + 10); index++) {
    const method = bytes.readUInt16LE(at + 10), size = bytes.readUInt32LE(at + 20), nameSize = bytes.readUInt16LE(at + 28), start = bytes.readUInt32LE(at + 42);
    const name = bytes.toString('utf8', at + 46, at + 46 + nameSize), from = start + 30 + bytes.readUInt16LE(start + 26) + bytes.readUInt16LE(start + 28), body = bytes.subarray(from, from + size);
    files.set(name, method === 8 ? inflateRawSync(body) : Buffer.from(body));
    at += 46 + nameSize + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
  }
  return files;
}

// These run inside a page and work with what a person sees there. A button that
// is not there yet, or not ready, is waited for.
// A dialog that was just closed fades for a moment. Its buttons are dead already.
const front = 'const shown = node => node.checkVisibility() && !node.closest("dialog:not([open])"), scope = [...document.querySelectorAll("dialog[open]")].at(-1) || document;';
const FIND = `${front}
  const name = node => [node.innerText?.trim().split("\\n")[0], node.ariaLabel, node.title];
  const found = [...document.querySelectorAll(".menu:popover-open [role]"), ...scope.querySelectorAll("button, a, [role=option], input[type=checkbox]")].filter(node => shown(node.closest("label") || node)).find(node => name(node).includes(label) || (node.type === "checkbox" && node.closest("label")?.innerText.startsWith(label)));
  if (!found) throw new Error("There is no \\"" + label + "\\" to press. Shown: " + (scope.body || scope).innerText.replace(/\\s+/g, " ").slice(0, 300));
  if (found.disabled) throw new Error("\\"" + label + "\\" is turned off");`;
const PRESS = new Function('label', `${FIND}
  found.click();
  return true;`);
// Where to put the pointer, once the control has come to rest and nothing covers it.
const PLACE = new Function('label', `${FIND}
  found.scrollIntoView({ block: "nearest", behavior: "instant" });
  const place = () => { const { x, y, width, height } = found.getBoundingClientRect(); return { x: x + width / 2, y: y + height / 2 }; }, before = place();
  return new Promise(resolve => setTimeout(resolve, 80)).then(() => { const { x, y } = place(); if (x !== before.x || y !== before.y || !found.contains(document.elementFromPoint(x, y))) throw new Error("\\"" + label + "\\" is still moving or covered"); return { x, y }; });`);
const FILL = new Function('label', 'value', `${front}
  const fields = [...scope.querySelectorAll("input:not([type=checkbox], [type=file]), textarea")].filter(shown), name = node => [node.ariaLabel, node.placeholder, ...[...node.labels || []].map(item => item.innerText.trim())];
  const found = fields.find(node => name(node).some(text => text?.startsWith(label)));
  if (!found) throw new Error("There is no field \\"" + label + "\\"");
  found.focus();
  found.value = value;
  found.dispatchEvent(new window.Event("input", { bubbles: true }));
  return true;`);

export function hands(evaluate, click) {
  // A dialog that is just fading out no longer counts.
  const text = () => evaluate(() => [...document.querySelectorAll('dialog[open], .toasts')].reverse().concat([...document.body.children].filter(node => !node.matches('dialog, .toasts, script, style'))).map(node => node.innerText).join('\n'));
  return {
    evaluate, text, press: label => until(() => evaluate(PRESS, label), `press "${label}"`, 8000),
    // The same with the real pointer, for what a browser only allows a person.
    tap: async label => { const { x, y } = await until(() => evaluate(PLACE, label), `point at "${label}"`, 8000); await click(x, y); },
    fill: (label, value) => until(() => evaluate(FILL, label, value), `fill in "${label}"`, 8000),
    // Waits until a text is on the page. In capitals or not makes no difference.
    sees: (wanted, ms) => until(async () => { const all = await text(); return wanted instanceof RegExp ? wanted.exec(all) : all.toLowerCase().includes(wanted.toLowerCase()); }, `"${wanted}" is shown`, ms).catch(async error => { throw new Error(`${error.message}. Shown: ${(await text()).replace(/\s+/g, ' ').slice(0, 400)}`); }),
  };
}

// The rest of the kit, on top of one function that runs code in HotSwap's pages.
export function common({ run, site, page, downloads }) {
  const storage = keys => run(names => chrome.storage.local.get(names), keys), session = keys => run(names => chrome.storage.session.get(names), keys);
  return {
    storage, session,
    // Asks the worker the way the dashboard does.
    ask: (cmd, args = {}) => run(async message => chrome.runtime.sendMessage(message), { cmd, ...args }),
    accounts: async () => Object.values((await storage(['profiles'])).profiles || {}).sort((a, b) => a.createdAt - b.createdAt),
    view: async () => (await storage(['view'])).view,
    live: () => run(async () => (await chrome.cookies.getAll({ domain: 'claude.ai', name: 'sessionKey' }))[0]?.value || null),
    tabs: () => run(async () => (await chrome.tabs.query({ url: 'https://claude.ai/*' })).map(({ id, url, active, status }) => ({ id, url, active, status }))),
    // Signs in by using the site's own page.
    signIn: number => page(`https://claude.ai/sign-in/${number}`),
    saved: async id => { const item = await until(async () => { const [found] = await run(id => chrome.downloads.search({ id }), id); return found?.state === 'complete' && found; }, 'the file is saved'); return readFile(item.filename); },
    files: () => readdir(downloads).catch(() => []),
    // One of HotSwap's pages at any width, inside another one: a sidebar can be
    // narrower than any window.
    async framed(file) {
      await run(file => new Promise(resolve => { document.getElementById('framed')?.remove(); const frame = document.createElement('iframe'); frame.id = 'framed'; frame.style.cssText = 'position:fixed;inset:0;border:0;z-index:99'; frame.onload = () => resolve(true); frame.src = file; document.body.append(frame); }), file);
      const own = hands((work, ...args) => run(`(...args) => { const window = document.getElementById('framed').contentWindow, { document: inner, innerWidth, innerHeight, location, getComputedStyle } = window; return (document => (${work})(...args))(inner); }`, ...args));
      await until(() => own.evaluate(() => document.body.dataset.ready === ''), `${file} is ready`);
      return { ...own, size: (width, height) => run((width, height) => { Object.assign(document.getElementById('framed').style, { width: `${width}px`, height: `${height}px` }); }, width, height) };
    },
    since: from => site.requests.slice(from),
  };
}
