// A pretend browser for Node tests: extension APIs, a cookie jar with real
// matching rules, and a claude.ai that answers for whichever account the
// request's cookies belong to. All data is synthetic.
import { answer, person, sessionIn, uuid } from './claude.mjs';
import { createIndexedDB, IDBKeyRange } from './indexeddb.mjs';

export { person, uuid };

class Event {
  listeners = new Map();
  addListener = (listener, filter) => { this.listeners.set(listener, filter); };
  removeListener = listener => { this.listeners.delete(listener); };
  fire = (...args) => [...this.listeners.keys()].map(listener => listener(...args));
}

const pattern = glob => new RegExp(`^${glob.replace(/[.+^${}()|[\]\\?]/g, '\\$&').replace(/\*/g, '.*')}$`);
const urlMatches = (globs, url) => [globs].flat().some(glob => pattern(glob).test(url));
export const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
export async function until(check, ms = 3000) {
  const end = Date.now() + ms;
  for (;;) { const value = await check(); if (value) return value; if (Date.now() > end) throw new Error('Waited too long'); await wait(5); }
}

export const day = 86400;
const future = days => Math.floor(Date.now() / 1000) + days * day;

export const cookie = (name, value, extra = {}) => ({ name, value, domain: '.claude.ai', path: '/', secure: true, httpOnly: name === 'sessionKey', sameSite: 'lax', session: false, expirationDate: future(28), hostOnly: false, storeId: '0', ...extra });

export const jarOf = who => [cookie('sessionKey', who.session), cookie('lastActiveOrg', who.org, { httpOnly: false }), cookie('anthropic-device-id', `device-${who.session}`, { httpOnly: false })];

export function installBrowser({ people = [], signedIn = null, stored = {}, firefox = false } = {}) {
  const scheme = firefox ? 'moz-extension' : 'chrome-extension', id = 'syntheticextensionid', root = `${scheme}://${id}/`;
  const events = Object.fromEntries(['message', 'installed', 'startup', 'storage', 'cookies', 'sending', 'headers', 'completed', 'alarm', 'tabRemoved', 'command', 'menu', 'omniboxInput', 'omniboxEnter', 'notificationClick', 'notificationButton', 'downloads'].map(name => [name, new Event()]));
  const browser = { events, id, root, people, tabs: [], notifications: new Map(), alarms: new Map(), menus: [], downloads: [], badge: {}, requests: [], rules: new Map(), granted: new Set(), setCookies: new Map(), scripts: [], registered: [], run: async () => ({}), down: false, rulesWork: true, api: null };

  // ---- Storage
  const area = name => {
    const data = {};
    const keysOf = keys => keys == null ? Object.keys(data) : typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
    return {
      data,
      get: async keys => structuredClone(Object.fromEntries(keysOf(keys).filter(key => key in data).map(key => [key, data[key]]))),
      set: async patch => {
        if (browser.storageFails) throw new Error(browser.storageFails);
        const changes = {};
        // JSON, like the real thing: undefined disappears.
        for (const [key, value] of Object.entries(JSON.parse(JSON.stringify(patch)))) { changes[key] = { oldValue: data[key], newValue: value }; data[key] = value; }
        browser.writes = (browser.writes || 0) + 1;
        setImmediate(() => events.storage.fire(changes, name));
      },
      remove: async keys => { const changes = {}; for (const key of keysOf(keys)) if (key in data) { changes[key] = { oldValue: data[key] }; delete data[key]; } setImmediate(() => events.storage.fire(changes, name)); },
      setAccessLevel: async () => {},
    };
  };
  const local = area('local'), session = area('session');
  Object.assign(local.data, structuredClone(stored));

  // ---- Cookies
  const jar = new Map(), keyOf = item => `${item.name}|${item.domain}|${item.path}`;
  const hostOf = item => item.domain.replace(/^\./, '');
  const reaches = (item, url) => { const { hostname, pathname } = new URL(url); return (item.hostOnly ? hostname === hostOf(item) : hostname === hostOf(item) || hostname.endsWith(`.${hostOf(item)}`)) && (pathname === item.path || pathname.startsWith(item.path.endsWith('/') ? item.path : `${item.path}/`)); };
  const cookies = {
    onChanged: events.cookies,
    getAll: async ({ domain }) => [...jar.values()].filter(item => hostOf(item) === domain || hostOf(item).endsWith(`.${domain}`)).map(item => ({ ...item })),
    set: async details => {
      if (browser.refuseCookie?.(details)) throw new Error('refused');
      const item = { name: details.name, value: details.value, domain: details.domain || new URL(details.url).hostname, path: details.path || '/', secure: !!details.secure, httpOnly: !!details.httpOnly, sameSite: details.sameSite || 'unspecified', session: details.expirationDate === undefined, hostOnly: !details.domain, storeId: '0', ...(details.expirationDate === undefined ? {} : { expirationDate: details.expirationDate }) };
      if (item.expirationDate * 1000 <= Date.now()) jar.delete(keyOf(item)); else jar.set(keyOf(item), item);
      setImmediate(() => events.cookies.fire({ cookie: item, removed: false, cause: 'explicit' }));
      return item;
    },
    remove: async ({ url, name }) => {
      for (const [key, item] of jar) if (item.name === name && reaches(item, url)) { jar.delete(key); setImmediate(() => events.cookies.fire({ cookie: item, removed: true, cause: 'explicit' })); }
      return { url, name };
    },
  };
  browser.jar = jar;
  browser.signIn = who => { for (const [key, item] of jar) if (!/^(__cf|cf_)/.test(item.name)) jar.delete(key); for (const item of who ? jarOf(who) : []) jar.set(keyOf(item), item); };
  browser.live = () => [...jar.values()].find(item => item.name === 'sessionKey')?.value || null;
  if (signedIn) browser.signIn(signedIn);
  jar.set('cf_clearance|.claude.ai|/', cookie('cf_clearance', 'synthetic-clearance'));

  // ---- claude.ai
  function claude(url, header, init) {
    const { pathname } = new URL(url), session = sessionIn(header);
    browser.requests.push({ path: pathname, session, method: init.method || 'GET', header });
    const custom = browser.answer?.({ pathname, who: browser.people.find(item => item.session === session), init });
    if (custom) return custom;
    const { status, json } = answer(browser.people, { url, cookie: header, body: init.body });
    return new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } });
  }

  async function fetch(input, init = {}) {
    const url = String(input);
    if (browser.down) throw new TypeError('Failed to fetch');
    if (!url.startsWith('https://claude.ai/')) { if (browser.api) return browser.api(url, init); throw new TypeError(`Unexpected request to ${new URL(url).host}`); }
    if (browser.delay) await wait(browser.delay);
    init.signal?.throwIfAborted();
    const rule = browser.rulesWork && [...browser.rules.values()].find(item => url.replace('https://', '||').startsWith(item.condition.urlFilter));
    const live = [...jar.values()].filter(item => reaches(item, url)).map(item => `${item.name}=${item.value}`).join('; ');
    const header = rule ? rule.action.requestHeaders[0].value : init.credentials === 'omit' ? '' : live;
    for (const [listener, filter] of events.sending.listeners) if (urlMatches(filter.urls, url)) listener({ url, tabId: -1, requestHeaders: header ? [{ name: 'Cookie', value: header }] : [] });
    const response = claude(url, header, init), value = /sessionKey=([^;]+)/.exec(header)?.[1], lines = browser.setCookies.get(value) || [];
    if (lines.length && response.ok) {
      if (init.credentials === 'omit') { for (const [listener, filter] of events.headers.listeners) if (urlMatches(filter.urls, url)) listener({ url, tabId: -1, responseHeaders: lines.map(value => ({ name: 'Set-Cookie', value })) }); }
      else for (const line of lines) { const [name, content] = line.split(';')[0].split('='); await cookies.set({ url: 'https://claude.ai/', name, value: content, domain: '.claude.ai', path: '/', secure: true, httpOnly: name === 'sessionKey', sameSite: 'lax', expirationDate: future(28) }); }
    }
    return response;
  }

  // An open Claude page got an answer. Browsers do not report it, because of the
  // tab filter. This one does, to see that HotSwap itself would not take it.
  browser.pageGot = (url, lines) => { for (const [listener, filter] of events.headers.listeners) if (urlMatches(filter.urls, url)) listener({ url, tabId: 7, initiator: 'https://claude.ai', responseHeaders: lines.map(value => ({ name: 'Set-Cookie', value })) }); };

  // ---- Tabs and windows
  let nextTab = 1;
  browser.addTab = (url, extra = {}) => { const tab = { id: nextTab++, url, active: false, windowId: 1, status: 'complete', lastAccessed: Date.now(), ...extra }; browser.tabs.push(tab); return tab; };
  const find = tabId => { const tab = browser.tabs.find(item => item.id === tabId); if (!tab) throw new Error(`No tab with id: ${tabId}.`); return tab; };
  const tabs = {
    onRemoved: events.tabRemoved,
    query: async filter => browser.tabs.filter(tab => (!filter.url || urlMatches(filter.url, tab.url)) && (filter.active === undefined || tab.active === filter.active)).map(tab => ({ ...tab })),
    get: async tabId => ({ ...find(tabId) }),
    create: async ({ url, active = true, windowId = 1 }) => { if (active) for (const tab of browser.tabs) tab.active = false; return { ...browser.addTab(url, { active, windowId }) }; },
    update: async (tabId, patch) => { const tab = find(tabId); if (patch.active) for (const other of browser.tabs) other.active = false; Object.assign(tab, patch); return { ...tab }; },
    reload: async tabId => { const tab = find(tabId); tab.reloaded = (tab.reloaded || 0) + 1; },
    remove: async tabId => { find(tabId); browser.tabs = browser.tabs.filter(tab => tab.id !== tabId); events.tabRemoved.fire(tabId); },
    sendMessage: async (tabId, message) => { find(tabId); browser.sent = [...(browser.sent || []), { tabId, message }]; },
  };

  let nextDownload = 1;
  const chrome = {
    runtime: { id, getURL: path => root + path, getManifest: () => ({ version: '2.0.0', ...(firefox ? { browser_specific_settings: { gecko: { data_collection_permissions: { required: ['none'], optional: ['websiteContent', 'personalCommunications', 'personallyIdentifyingInfo'] } } } } : {}) }), onMessage: events.message, onInstalled: events.installed, onStartup: events.startup, getPlatformInfo: async () => ({ os: 'win', arch: 'x86-64' }) },
    storage: { local, session, onChanged: events.storage },
    cookies, tabs, windows: { update: async () => {} },
    action: { setBadgeText: async ({ text }) => { browser.badge.text = text; }, setBadgeBackgroundColor: async ({ color }) => { browser.badge.color = color; }, setBadgeTextColor: async () => {}, setTitle: async ({ title }) => { browser.badge.title = title; } },
    alarms: { onAlarm: events.alarm, get: async name => browser.alarms.get(name), getAll: async () => [...browser.alarms.values()], clear: async name => browser.alarms.delete(name), create: async (name, options) => { browser.alarms.set(name, { name, scheduledTime: options.when ?? Date.now() + (options.delayInMinutes ?? options.periodInMinutes) * 60000, periodInMinutes: options.periodInMinutes }); } },
    notifications: { onClicked: events.notificationClick, ...(firefox ? {} : { onButtonClicked: events.notificationButton }), create: async (name, options) => { browser.notifications.set(name, options); return name; }, clear: async name => browser.notifications.delete(name) },
    // Chromium refuses a question about kinds of data, Firefox knows them.
    permissions: { remove: async ({ origins = [], data_collection = [], ...odd }) => { if (Object.keys(odd).length || (data_collection.length && !firefox)) throw new TypeError('Unexpected property'); for (const item of [...origins, ...data_collection]) browser.granted.delete(item); return true; }, contains: async ({ origins = [], data_collection = [] }) => { if (data_collection.length && !firefox) throw new TypeError('Unexpected property'); return data_collection.every(kind => browser.granted.has(kind)) && origins.every(origin => browser.granted.has(origin) || /^https:\/\/((\*\.)?claude\.ai|generativelanguage\.googleapis\.com)\/\*$/.test(origin)); } },
    contextMenus: { onClicked: events.menu, removeAll: async () => { browser.menus = []; }, create: item => { browser.menus.push(item); } },
    omnibox: { onInputChanged: events.omniboxInput, onInputEntered: events.omniboxEnter, setDefaultSuggestion: ({ description }) => { browser.omnibox = description; } },
    commands: { onCommand: events.command },
    scripting: {
      executeScript: async input => { browser.scripts.push(input); return [{ result: await browser.run(input) }]; },
      getRegisteredContentScripts: async () => browser.registered, registerContentScripts: async list => { browser.registered.push(...list); }, unregisterContentScripts: async () => { browser.registered = []; },
    },
    downloads: {
      onChanged: events.downloads,
      download: async options => { const item = { id: nextDownload++, state: 'complete', byExtensionId: id, ...options }; browser.downloads.push(item); setImmediate(() => events.downloads.fire({ id: item.id, state: { current: 'complete' } })); return item.id; },
      search: async ({ id: wanted }) => browser.downloads.filter(item => item.id === wanted), cancel: async wanted => { browser.cancelled = [...(browser.cancelled || []), wanted]; }, show: async wanted => { browser.shown = wanted; },
    },
    declarativeNetRequest: {
      getSessionRules: async () => [...browser.rules.values()],
      updateSessionRules: async ({ removeRuleIds = [], addRules = [] }) => { for (const ruleId of removeRuleIds) browser.rules.delete(ruleId); for (const rule of addRules) browser.rules.set(rule.id, rule); },
    },
    webRequest: { onSendHeaders: events.sending, onHeadersReceived: events.headers, onCompleted: events.completed, ...(firefox ? {} : { OnSendHeadersOptions: { EXTRA_HEADERS: 'extraHeaders' }, OnHeadersReceivedOptions: { EXTRA_HEADERS: 'extraHeaders' } }) },
  };
  browser.local = local.data;
  browser.session = session.data;
  // What a page of the extension sends, and what comes back.
  browser.ask = (cmd, args = {}, sender = {}) => new Promise(resolve => {
    const from = { id, url: `${root}popup.html`, ...sender };
    for (const listener of events.message.listeners.keys()) listener({ cmd, ...args }, from, resolve);
  });
  Object.assign(globalThis, { chrome, fetch, indexedDB: createIndexedDB(), IDBKeyRange });
  return browser;
}

// A saved account the way HotSwap keeps it.
export const savedProfile = (who, extra = {}) => ({ id: `saved-${who.session.split('-').at(-1)}`, label: who.account.full_name, email: who.account.email_address, accountId: who.account.uuid, orgId: who.org, plan: { id: 'pro', name: 'Pro' }, checkedAt: Date.now(), cookies: jarOf(who), pinned: false, createdAt: 1, updatedAt: 1, lastUsedAt: 1, ...extra });
