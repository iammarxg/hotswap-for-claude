// Chromium, Brave or Edge with the packaged extension and the pretend claude.ai,
// in a profile of its own. PLAYWRIGHT_MODULE and CHROMIUM_BINARY can point to
// existing copies, so the project needs no dependency for this.
import { cp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { common, discard, hands, ROOT, scratch, until, withAccess } from './driver.mjs';
import { startSite } from './site.mjs';

export { pause, until } from './driver.mjs';
export const SOURCE = path.join(ROOT, 'extension');

export async function startChromium(people, { extension = SOURCE, binary = process.env.CHROMIUM_BINARY, viewport = { width: 1280, height: 800 }, scale = 1, args = [], access, profile: kept, helper: home = 'dashboard.html#settings' } = {}) {
  const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
  const site = await startSite(people), profile = kept || await scratch('chromium'), downloads = path.join(profile, 'files'), copy = await withAccess(extension, access);
  await mkdir(downloads, { recursive: true });
  if (!kept) { await mkdir(path.join(profile, 'Default')); await writeFile(path.join(profile, 'Default/Preferences'), JSON.stringify({ download: { default_directory: downloads, prompt_for_download: false } })); }
  const context = await chromium.launchPersistentContext(profile, {
    headless: true, executablePath: binary || chromium.executablePath(), viewport, deviceScaleFactor: scale, acceptDownloads: true, downloadsPath: downloads,
    args: [`--disable-extensions-except=${copy.extension}`, `--load-extension=${copy.extension}`, `--host-resolver-rules=MAP *:443 127.0.0.1:${site.port}`, '--ignore-certificate-errors', '--enable-unsafe-extension-debugging', ...(args.some(arg => arg.startsWith('--screen-info')) ? [] : ['--screen-info={1600x1200}']), ...args],
  });
  let worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 20000 }), root = worker.url().replace(/background\.js$/, '');
  const problems = [];
  const watch = page => { page.on('pageerror', error => problems.push(`${page.url()}: ${error.stack || error.message}`)); page.on('console', message => { if (message.type() === 'error' && page.url().startsWith(root)) problems.push(`${page.url()}: ${message.text()}`); }); };
  const listen = target => target.on('console', message => { if (['error', 'warning'].includes(message.type())) problems.push(`worker: ${message.text()}`); });
  context.on('page', watch);
  context.pages().forEach(watch);
  context.on('serviceworker', listen);
  listen(worker);
  const cdp = await context.newCDPSession(context.pages()[0]);
  // The browser itself names and stores files, as it does for people.
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'default' });

  // Code runs as if the person had just clicked, which some browser questions need.
  const evaluator = command => async (work, ...args) => {
    const { result, exceptionDetails } = await command('Runtime.evaluate', { expression: `(${work})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true, userGesture: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  };
  async function wrap(tab) {
    const own = await context.newCDPSession(tab);
    const click = (x, y) => tab.mouse.click(x, y);
    return { ...hands(evaluator((method, params) => own.send(method, params)), click), tab, click, key: name => tab.keyboard.press(name), shot: () => tab.screenshot(), goto: url => tab.goto(url), url: () => tab.url(), close: () => tab.close(), front: () => tab.bringToFront() };
  }
  const page = async (url, size) => { const tab = await context.newPage(); if (size) await tab.setViewportSize(size); await tab.goto(url); return wrap(tab); };

  // The real toolbar popup. Playwright does not offer it as a page, so it is
  // driven over the DevTools protocol.
  const waiting = new Map();
  let counter = 0;
  cdp.on('Target.receivedMessageFromTarget', event => { const message = JSON.parse(event.message), found = waiting.get(message.id); if (!found) return; waiting.delete(message.id); if (message.error) found.reject(new Error(message.error.message)); else found.resolve(message.result); });
  const popupTarget = async () => (await cdp.send('Target.getTargets')).targetInfos.find(target => target.url === `${root}popup.html` && target.type !== 'tab' && !context.pages().some(item => item.url() === target.url));
  async function popup() {
    await until(async () => { try { await run(() => chrome.action.openPopup()); return true; } catch { return !!await popupTarget(); } }, 'the popup opens');
    const { targetId } = await until(popupTarget, 'the popup is there'), { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: false });
    const command = (method, params = {}) => new Promise((resolve, reject) => { const id = ++counter; waiting.set(id, { resolve, reject }); cdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id, method, params }) }).catch(reject); });
    const own = hands(evaluator(command));
    await until(() => own.evaluate(() => document.body?.dataset.ready === ''), 'the popup is ready');
    return { ...own, command, close: async () => { await cdp.send('Target.closeTarget', { targetId }).catch(() => {}); await until(async () => !await popupTarget(), 'the popup is gone'); }, screenshot: async () => Buffer.from((await command('Page.captureScreenshot', { format: 'png' })).data, 'base64') };
  }

  // An extension page in the background stands in for "the extension itself".
  let helper = null;
  const run = async (...args) => { helper ||= page(root + home); return (await helper).evaluate(...args); };
  return {
    context, site, root, profile, downloads, problems, popup, cdp, run, page, name: `Chromium ${context.browser()?.version()}`,
    get worker() { return context.serviceWorkers().find(item => item.url() === `${root}background.js`) || worker; },
    open: async (file, size) => { const tab = await context.newPage(); if (size) await tab.setViewportSize(size); await tab.goto(root + file); return tab; },
    wrap, ...common({ run, site, page, downloads }),
    // Another version in the same folder, taken over the way an update is. The
    // folder has to be a copy made for this test.
    async update(folder) {
      for (const name of await readdir(copy.extension)) await rm(path.join(copy.extension, name), { recursive: true });
      await cp(folder, copy.extension, { recursive: true });
      const next = context.waitForEvent('serviceworker'), session = await context.browser().newBrowserCDPSession();
      await session.send('Extensions.loadUnpacked', { path: path.resolve(copy.extension) });
      worker = await next;
      helper = null;
      home = 'dashboard.html#settings';
    },
    stopWorker: async () => { await cdp.send('ServiceWorker.enable'); await cdp.send('ServiceWorker.stopAllWorkers'); },
    async close({ keep = false } = {}) { await context.close(); await site.close(); await copy.done(); if (!keep) await discard(profile); },
  };
}
