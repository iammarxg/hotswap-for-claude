// Firefox with the packaged add-on and the pretend claude.ai, driven through its
// built-in WebDriver BiDi. Nothing to install and no real profile is touched.
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { common, discard, hands, scratch, until, withAccess } from './driver.mjs';
import { startSite } from './site.mjs';

const UUID = 'b6ca1cad-5678-4678-bcde-123456789abc', root = `moz-extension://${UUID}/`;
const KEYS = { Tab: '\uE004', Enter: '\uE007', Shift: '\uE008', Alt: '\uE00A', Escape: '\uE00C', ArrowLeft: '\uE012', ArrowRight: '\uE014' };
const freePort = async () => { const server = net.createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); const { port } = server.address(); await new Promise(resolve => server.close(resolve)); return port; };

export async function startFirefox(people, { extension, binary = process.env.FIREFOX_BINARY || (process.platform === 'win32' ? 'C:/Program Files/Mozilla Firefox/firefox.exe' : 'firefox'), access, helper: home = 'dashboard.html#settings' } = {}) {
  const site = await startSite(people), profile = await scratch('firefox'), downloads = path.join(profile, 'files'), port = await freePort(), copy = await withAccess(extension, access);
  await mkdir(downloads);
  const settings = {
    'extensions.webextensions.uuids': JSON.stringify({ 'hotswap-for-claude@extension': UUID }),
    // claude.ai is the pretend site; everything else has no address at all.
    'network.dns.forceResolve': '127.0.0.1', 'network.socket.forcePort': `443=${site.port}`, 'network.stricttransportsecurity.preloadlist': false, 'security.cert_pinning.enforcement_level': 0,
    'browser.download.dir': downloads, 'browser.download.folderList': 2, 'browser.download.useDownloadDir': true,
    'extensions.webextOptionalPermissionPrompts': false, 'browser.shell.checkDefaultBrowser': false, 'app.update.enabled': false,
  };
  await writeFile(path.join(profile, 'user.js'), Object.entries(settings).map(([key, value]) => `user_pref(${JSON.stringify(key)}, ${JSON.stringify(value)});`).join('\n'));
  const child = spawn(binary, ['-headless', '-no-remote', '-profile', profile, '--remote-debugging-port', String(port)], { stdio: 'ignore', windowsHide: true, env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' } });
  const gone = new Promise(resolve => child.once('exit', resolve));
  const socket = await until(() => new Promise(resolve => { const next = new WebSocket(`ws://127.0.0.1:${port}/session`); next.onopen = () => resolve(next); next.onerror = () => resolve(null); }), 'Firefox starts', 40000);
  const waiting = new Map(), problems = [];
  let counter = 0;
  const command = (method, params = {}, ms = 60000) => new Promise((resolve, reject) => {
    const id = ++counter, timer = setTimeout(() => { waiting.delete(id); reject(new Error(`Firefox did not answer: ${method}`)); }, ms);
    waiting.set(id, { resolve, reject, timer });
    socket.send(JSON.stringify({ id, method, params }));
  });
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data), found = waiting.get(message.id);
    if (found) { waiting.delete(message.id); clearTimeout(found.timer); if (message.type === 'error') found.reject(new Error(`${message.error}: ${message.message}`)); else found.resolve(message.result); return; }
    if (message.method !== 'log.entryAdded' || message.params.level !== 'error') return;
    const from = message.params.stackTrace?.callFrames?.[0]?.url || '';
    if (from.startsWith(root)) problems.push(`${from}: ${message.params.text}`);
  };
  // Now and then Firefox comes up and never answers. Nothing of it may stay behind.
  const { capabilities } = await command('session.new', { capabilities: { alwaysMatch: { acceptInsecureCerts: true } } }, 25000).catch(async error => { child.kill(); await gone; await site.close(); await discard(profile); throw Object.assign(error, { started: false }); });
  await command('session.subscribe', { events: ['log.entryAdded'] });
  await command('webExtension.install', { extensionData: { type: 'path', path: copy.extension } });

  const evaluate = async (context, expression) => {
    const { type, result, exceptionDetails } = await command('script.evaluate', { target: { context }, expression, awaitPromise: true, userActivation: true });
    if (type !== 'success') throw new Error(exceptionDetails?.text || 'Firefox could not run the code');
    return result.value === undefined ? undefined : JSON.parse(result.value);
  };
  const inPage = context => (work, ...args) => evaluate(context, `(async () => JSON.stringify(await (${work})(...${JSON.stringify(args)})))()`);
  async function page(url) {
    const { context } = await command('browsingContext.create', { type: 'tab' }), own = inPage(context);
    const goto = async address => { await command('browsingContext.navigate', { context, url: address, wait: 'complete' }); };
    await goto(url);
    const click = (x, y) => command('input.performActions', { context, actions: [{ type: 'pointer', id: 'mouse', actions: [{ type: 'pointerMove', x: Math.round(x), y: Math.round(y) }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }] }] });
    const key = name => { const keys = name.split('+').map(part => KEYS[part] || part.replace(/^(Digit|Key)/, '').toLowerCase()); return command('input.performActions', { context, actions: [{ type: 'key', id: 'keys', actions: [...keys.map(value => ({ type: 'keyDown', value })), ...keys.toReversed().map(value => ({ type: 'keyUp', value }))] }] }); };
    return {
      ...hands(own, click), context, click, key, goto, url: () => own(() => location.href), close: () => command('browsingContext.close', { context }), shot: async () => Buffer.from((await command('browsingContext.captureScreenshot', { context })).data, 'base64'),
      // Firefox does not let a test bring an add-on's page to the front, the page itself may.
      front: () => url.startsWith(root) ? own(async () => { await chrome.tabs.update((await chrome.tabs.getCurrent()).id, { active: true }); }) : command('browsingContext.activate', { context }),
    };
  }

  let helper = null;
  const run = async (...args) => { helper ||= page(root + home); return (await helper).evaluate(...args); };
  // The real toolbar popup, reached from another page of the add-on.
  async function popup() {
    const views = () => run(() => browser.extension.getViews({ type: 'popup' }).length);
    await until(async () => { if (await views()) return true; await run(() => browser.action.openPopup().catch(() => {})); return false; }, 'the popup opens');
    const { context } = await helper;
    const own = hands((work, ...args) => evaluate(context, `(async () => { const window = browser.extension.getViews({ type: 'popup' })[0]; if (!window) throw new Error('The popup is closed'); const { document, chrome, localStorage } = window; return JSON.stringify(await (${work})(...${JSON.stringify(args)})); })()`));
    await until(() => own.evaluate(() => document.body?.dataset.ready === ''), 'the popup is ready');
    return { ...own, close: async () => { await run(() => { browser.extension.getViews({ type: 'popup' })[0]?.close(); }); await until(async () => !await views(), 'the popup is gone'); } };
  }

  return {
    site, root, profile, downloads, problems, popup, run, page, command, name: `Firefox ${capabilities.browserVersion}`,
    open: file => page(root + file), ...common({ run, site, page, downloads }),
    stopWorker: async () => { await run(async () => { const background = await browser.runtime.getBackgroundPage(); background.stoppedByTest = true; background.location.reload(); }); await until(() => run(async () => { const background = await browser.runtime.getBackgroundPage(); return background && !background.stoppedByTest && background.document.readyState === 'complete'; }), 'the background page is back'); },
    // Another version with the same id takes the place of this one.
    async update(folder) { await command('webExtension.install', { extensionData: { type: 'path', path: folder } }); helper = null; home = 'dashboard.html#settings'; },
    async close() {
      await Promise.race([command('browser.close').catch(() => {}), new Promise(resolve => setTimeout(resolve, 3000))]);
      await Promise.race([gone, new Promise(resolve => setTimeout(resolve, 5000))]);
      if (child.exitCode === null) child.kill();
      socket.close();
      await site.close();
      await copy.done();
      await discard(profile);
    },
  };
}
