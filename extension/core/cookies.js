// Cookie jars as plain data: matching, comparing and parsing. Values are
// credentials, so nothing in this file logs or formats them.
export const SESSION_COOKIE = 'sessionKey';
export const ORG_COOKIE = 'lastActiveOrg';
// Tied to this browser and network, not to an account. Restoring an old copy
// makes Cloudflare ask for a new check, so the live ones always stay.
const DEVICE = /^(__cf_bm|cf_clearance|_cfuvid|__cflb|__cfruid|__cfseq|cf_chl_.*|__cfwaitingroom.*)$/;
const DAY = 86400;

export const isDeviceCookie = cookie => DEVICE.test(cookie.name);
export const cookieKey = cookie => `${cookie.name}|${cookie.domain}|${cookie.path}`;
export const cookieValue = (jar, name) => jar?.find(cookie => cookie.name === name)?.value || null;
export const sessionOf = jar => cookieValue(jar, SESSION_COOKIE);
export const isExpired = (cookie, now = Date.now()) => !cookie.session && typeof cookie.expirationDate === 'number' && cookie.expirationDate * 1000 <= now;
export const isId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value);

export function cookieUrl(cookie) {
  return `${cookie.secure ? 'https' : 'http'}://${cookie.domain.replace(/^\./, '')}${cookie.path}`;
}

export function toSetDetails(cookie) {
  return {
    url: cookieUrl(cookie), name: cookie.name, value: cookie.value, path: cookie.path,
    secure: !!cookie.secure, httpOnly: !!cookie.httpOnly, sameSite: cookie.sameSite || 'unspecified',
    // Session cookies must omit the date, and host-only cookies the domain.
    ...(cookie.session || typeof cookie.expirationDate !== 'number' ? {} : { expirationDate: cookie.expirationDate }),
    ...(cookie.hostOnly ? {} : { domain: cookie.domain }),
  };
}

const same = (a, b) => a.value === b.value && !!a.secure === !!b.secure && !!a.httpOnly === !!b.httpOnly &&
  (a.sameSite || 'unspecified') === (b.sameSite || 'unspecified') && !!a.session === !!b.session &&
  (a.session || Math.abs((a.expirationDate || 0) - (b.expirationDate || 0)) < 1);

// Smallest set of writes that turns the live jar into the saved one. Removals
// have to run first: browsers remove by address and name, which also takes any
// cookie of the same name on a parent domain or path. Those are set again.
export function planSwap(live, saved, now = Date.now()) {
  const target = saved.filter(cookie => !isExpired(cookie, now));
  const liveByKey = new Map(live.map(cookie => [cookieKey(cookie), cookie]));
  const wanted = new Set(target.map(cookieKey));
  const remove = live.filter(cookie => !wanted.has(cookieKey(cookie)) && !isDeviceCookie(cookie));
  const taken = new Set(remove.map(cookie => cookie.name));
  const set = target.filter(cookie => {
    const existing = liveByKey.get(cookieKey(cookie));
    return !existing || taken.has(cookie.name) || (!isDeviceCookie(cookie) && !same(existing, cookie));
  });
  return { set, remove };
}

function matches(cookie, url, now) {
  if (isExpired(cookie, now) || (cookie.secure && url.protocol !== 'https:')) return false;
  const domain = cookie.domain.replace(/^\./, '').toLowerCase();
  const host = url.hostname.toLowerCase();
  if (cookie.hostOnly ? host !== domain : host !== domain && !host.endsWith(`.${domain}`)) return false;
  return url.pathname === cookie.path || url.pathname.startsWith(cookie.path.endsWith('/') ? cookie.path : `${cookie.path}/`);
}

// The Cookie header a browser would send for this URL from this jar.
export function cookieHeader(jar, address, now = Date.now()) {
  const url = new URL(address);
  return jar.filter(cookie => matches(cookie, url, now))
    .sort((a, b) => b.path.length - a.path.length)
    .map(cookie => cookie.name ? `${cookie.name}=${cookie.value}` : cookie.value).join('; ');
}

// Saved account cookies plus this browser's current device cookies.
export function requestJar(saved, live) {
  return [...saved.filter(cookie => !isDeviceCookie(cookie)), ...live.filter(isDeviceCookie)];
}

const SAME_SITE = { strict: 'strict', lax: 'lax', none: 'no_restriction' };

export function parseSetCookie(line, address, now = Date.now()) {
  const url = new URL(address);
  const [pair, ...parts] = String(line).split(';');
  const at = pair.indexOf('=');
  if (at < 1) return null;
  const name = pair.slice(0, at).trim(), value = pair.slice(at + 1).trim();
  if (!name || name.length > 256 || value.length > 65536 || /[\x00-\x1f\x7f]/.test(name + value)) return null;
  const cookie = { name, value, domain: url.hostname, path: '/', secure: false, httpOnly: false, sameSite: 'unspecified', session: true, hostOnly: true, storeId: '0' };
  const given = new Map(parts.map(part => { const split = part.indexOf('='); return split < 0 ? [part.trim().toLowerCase(), ''] : [part.slice(0, split).trim().toLowerCase(), part.slice(split + 1).trim()]; }));
  const domain = given.get('domain')?.replace(/^\./, '').toLowerCase();
  if (domain) {
    if (url.hostname !== domain && !url.hostname.endsWith(`.${domain}`)) return null;
    cookie.domain = `.${domain}`; cookie.hostOnly = false;
  }
  if (given.get('path')?.startsWith('/')) cookie.path = given.get('path');
  cookie.secure = given.has('secure'); cookie.httpOnly = given.has('httponly');
  if (given.has('samesite')) cookie.sameSite = SAME_SITE[given.get('samesite').toLowerCase()] || 'unspecified';
  const maxAge = given.has('max-age') && /^-?\d+$/.test(given.get('max-age')) ? Number(given.get('max-age')) : null;
  const expires = maxAge === null && given.has('expires') ? Date.parse(given.get('expires')) : NaN;
  // Browsers cap cookie lifetimes at 400 days.
  if (maxAge !== null) { cookie.session = false; cookie.expirationDate = now / 1000 + Math.min(maxAge, 400 * DAY); }
  else if (Number.isFinite(expires)) { cookie.session = false; cookie.expirationDate = Math.min(expires / 1000, now / 1000 + 400 * DAY); }
  return cookie;
}

// Renewed cookies from an isolated read belong to the saved account.
export function applySetCookies(jar, lines, address, now = Date.now()) {
  const next = new Map(jar.map(cookie => [cookieKey(cookie), cookie]));
  let changed = false;
  for (const line of lines) {
    const cookie = parseSetCookie(line, address, now);
    if (!cookie || isDeviceCookie(cookie)) continue;
    const key = cookieKey(cookie);
    if (isExpired(cookie, now)) changed = next.delete(key) || changed;
    else if (!next.has(key) || !same(next.get(key), cookie)) { next.set(key, cookie); changed = true; }
  }
  return { cookies: [...next.values()], changed };
}

// Only the sign-in cookie decides whether an account can still be restored.
// Short-lived helpers used to mark healthy accounts as expired.
export function signInState(jar, now = Date.now()) {
  if (!jar?.length) return { state: 'expired' };
  const cookie = jar.find(item => item.name === SESSION_COOKIE);
  if (!cookie) return { state: 'unknown' };
  if (cookie.session || typeof cookie.expirationDate !== 'number') return { state: 'ok' };
  const expiresAt = cookie.expirationDate * 1000;
  if (expiresAt <= now) return { state: 'expired', expiresAt };
  return { state: expiresAt - now < 3 * DAY * 1000 ? 'soon' : 'ok', expiresAt };
}
