// Reads claude.ai as any saved account without touching the browser's own
// sign-in. The account that is signed in right now is read normally. For every
// other account a temporary rule puts that account's cookies on this one
// request, the request itself runs without credentials, and renewed cookies are
// picked from the reply. Open Claude tabs never notice.
import { cookieHeader, parseSetCookie, requestJar, sessionOf } from '../core/cookies.js';
import { liveJar } from './jar.js';
import { fail, serial } from './serial.js';

const API = 'https://claude.ai/api';
const FIRST_RULE = 9100, RULE_COUNT = 400;
const HOST = new URL(chrome.runtime.getURL('')).hostname;
const TIMEOUT = 20000;
const waiting = new Map();
let nextRule = FIRST_RULE, cleaned = null, onRenewed = () => {};

export const whenRenewed = listener => { onRenewed = listener; };

// Registered when the worker starts. The addresses are narrow, because open
// Claude tabs should not wake the worker for nothing.
const READS = ['account', 'organizations/*/usage?via=plan&pace=1', 'organizations/*/chat_conversations_v2?limit=*', 'organizations/*/conversation/search/v2', 'organizations/*&consistency=strong'];
const FILTER = { urls: READS.map(path => `${API}/${path}`), tabId: -1 };
// An open Claude page can read the same address at the same moment. What it
// sends and gets belongs to the account of that page.
const mine = ({ url, tabId, initiator, originUrl }) => { const from = initiator || originUrl; return tabId === -1 && (!from || from.includes(HOST)) ? waiting.get(url) : null; };
const valuesOf = (headers, name) => (headers || []).filter(header => header.name.toLowerCase() === name).map(header => header.value || '');
export function watchReplies() {
  const { webRequest } = chrome, all = options => options?.EXTRA_HEADERS ? ['extraHeaders'] : [];
  webRequest.onSendHeaders.addListener(details => { mine(details)?.sent(valuesOf(details.requestHeaders, 'cookie').join('; ')); }, FILTER, ['requestHeaders', ...all(webRequest.OnSendHeadersOptions)]);
  // Firefox joins several Set-Cookie values with line breaks.
  webRequest.onHeadersReceived.addListener(details => { mine(details)?.got(valuesOf(details.responseHeaders, 'set-cookie').flatMap(value => value.split('\n')).filter(Boolean)); }, FILTER, ['responseHeaders', ...all(webRequest.OnHeadersReceivedOptions)]);
}

const clean = () => cleaned ||= (async () => {
  // A worker that was stopped mid-request can leave its rule behind.
  const old = (await chrome.declarativeNetRequest.getSessionRules()).map(rule => rule.id).filter(id => id >= FIRST_RULE && id < FIRST_RULE + RULE_COUNT);
  if (old.length) await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: old });
})();

// The browser adds its own cookies and keeps renewed ones itself. Somebody may
// switch or sign in while this waits or runs, and then the answer could be about
// another account: it does not count, and null is returned.
async function asLive(who, url, init) {
  const session = sessionOf(who.cookies);
  if (sessionOf(await liveJar()) !== session) return null;
  let renewed = [];
  waiting.set(url, { sent: () => {}, got: lines => { renewed = lines; } });
  try {
    const response = await fetch(url, { ...init, credentials: 'include' }), now = sessionOf(await liveJar());
    return now === session || renewed.some(line => parseSetCookie(line, url)?.value === now) ? { response, carried: true } : null;
  } finally { waiting.delete(url); }
}

async function asSaved(who, url, scope, init) {
  await clean();
  const id = nextRule;
  nextRule = nextRule + 1 >= FIRST_RULE + RULE_COUNT ? FIRST_RULE : nextRule + 1;
  const cookie = cookieHeader(requestJar(who.cookies, await liveJar()), url), session = sessionOf(who.cookies);
  let got, carried = false;
  const lines = new Promise(resolve => { got = resolve; });
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [id], addRules: [{
    id, priority: 1, action: { type: 'modifyHeaders', requestHeaders: [{ header: 'cookie', operation: 'set', value: cookie }] },
    condition: { urlFilter: `||claude.ai/api${scope}`, initiatorDomains: [HOST], resourceTypes: ['xmlhttprequest'], tabIds: [-1] },
  }] });
  waiting.set(url, { got, sent: value => { carried = value.includes(session); } });
  try {
    const response = await fetch(url, { ...init, credentials: 'omit' });
    // The header event normally comes first; a short wait covers the rest.
    const renewed = await Promise.race([lines, new Promise(resolve => setTimeout(resolve, 150, []))]);
    if (renewed.length && who.id) await onRenewed(who.id, renewed, url);
    return { response, carried };
  } finally {
    waiting.delete(url);
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [id] });
  }
}

export async function check(response) {
  if (response.ok && /json/i.test(response.headers.get('content-type') || '')) return response.json();
  let body = null;
  try { body = JSON.parse(await response.text()); } catch { /* an HTML page */ }
  const code = body?.error?.details?.error_code || '';
  if (response.status === 401 || /session_(invalid|expired)|not_logged_in/.test(code)) throw fail('Claude signed this account out. Sign in to it again.', 'signed-out');
  if (response.headers.get('cf-mitigated') || (!body && (response.ok || response.status === 403 || response.status === 503))) throw fail('Claude wants to check this browser first. Open claude.ai once, then try again.', 'challenge');
  if (response.status === 429) throw fail('Claude is limiting requests right now. Try again in a few minutes.', 'busy');
  if (response.status === 403) throw fail('Claude did not allow this account to read that.', 'denied');
  if (response.status === 404) throw fail('Claude could not find that for this account.', 'missing');
  if (response.status >= 500) throw fail('Claude has a problem right now. Try again in a few minutes.', 'server');
  throw fail(`Claude answered with an error (${response.status}).`, 'http');
}

// who is a saved account, or { cookies } for a jar that is not saved. scope is
// the part of the path one rule covers. Requests in the same scope run one after
// another, so a rule can only ever reach the request it was made for.
async function request(who, path, { scope, ...init } = {}) {
  const url = API + path;
  return serial(`claude ${scope}`, async () => {
    const options = { cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT), ...init };
    let answer;
    try { answer = await asLive(who, url, options) || await asSaved(who, url, scope, options); } catch (error) {
      if (error.code && typeof error.code === 'string') throw error;
      throw fail(error?.name === 'TimeoutError' ? 'Claude took too long to answer. Try again.' : 'Could not reach Claude. Check your connection.', 'offline');
    }
    try { return await check(answer.response); } catch (error) {
      // Without this account's sign-in on the request, "signed out" is no news
      // about the account. The browser or another extension took it off.
      if (error.code === 'signed-out' && !answer.carried) throw fail('This browser did not let HotSwap read this account in the background. Switch to it to see its usage.', 'kept-out');
      throw error;
    }
  });
}

const orgScope = org => `/organizations/${encodeURIComponent(org)}/`;
const post = body => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

export const claude = {
  account: who => request(who, '/account', { scope: '/account' }),
  usage: (who, org) => request(who, `${orgScope(org)}usage?via=plan&pace=1`, { scope: orgScope(org) }),
  chats: (who, org, { limit = 100, offset = 0 } = {}) => request(who, `${orgScope(org)}chat_conversations_v2?limit=${limit}&offset=${offset}`, { scope: orgScope(org) }),
  search: (who, org, query, n = 30) => request(who, `${orgScope(org)}conversation/search/v2`, { scope: orgScope(org), ...post({ query, n, target_snippet_size: 200 }) }),
  chat: (who, org, chat) => request(who, `${orgScope(org)}chat_conversations/${encodeURIComponent(chat)}?tree=True&rendering_mode=messages&render_all_tools=true&include_inline_comparison=true&renders_source_card=true&consistency=strong`, { scope: orgScope(org), signal: AbortSignal.timeout(90000) }),
};
