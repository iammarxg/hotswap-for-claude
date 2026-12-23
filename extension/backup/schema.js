// Strict, bounded checks for backup data. Nothing here writes or logs.
export const MAX_BACKUP_FILE_BYTES = 16 * 1024 * 1024;
export const MAX_PAYLOAD_BYTES = 10 * 1024 * 1024;
export const PAYLOAD_KIND = 'hotswap-for-claude-backup';
export const BACKUP_ERROR = "Couldn't decrypt: wrong password, or the file is damaged or modified.";
export const UNSUPPORTED_VERSION_ERROR = 'Unsupported or newer backup version. Update the extension.';
export const NOT_A_BACKUP_ERROR = 'This is not a HotSwap backup file.';
export const CONTENT_ERROR = 'This backup holds data that HotSwap cannot restore safely.';

export function invalidBackup(message = BACKUP_ERROR) { throw new Error(message); }

const content = () => invalidBackup(CONTENT_ERROR);

export function objectKeys(value, allowed, required = [], fail = invalidBackup) {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype ||
      Object.keys(value).some(key => !allowed.includes(key)) ||
      required.some(key => !Object.hasOwn(value, key))) fail();
}

// JSON.parse checks the grammar. A second pass rejects duplicate keys, escaped
// aliases included, before anything reads the parsed object.
export function parseBackupJSON(text, limit = MAX_BACKUP_FILE_BYTES) {
  const fail = () => invalidBackup(NOT_A_BACKUP_ERROR);
  if (typeof text !== 'string' || text.length > limit || new TextEncoder().encode(text).length > limit) fail();
  let value;
  try { value = JSON.parse(text); } catch { fail(); }
  const stack = [];
  for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"|[{}\[\]:,]|[^\s{}\[\]:,"]+/g)) {
    const frame = stack.at(-1);
    if (token === '{' || token === '[') {
      if (stack.length >= 24) fail();
      stack.push({ keys: token === '{' ? new Set() : null, key: true });
    } else if (token === '}' || token === ']') stack.pop();
    else if (token === ',') { if (frame) frame.key = true; }
    else if (token.startsWith('"') && frame?.keys && frame.key) {
      const key = JSON.parse(token);
      if (frame.keys.has(key)) fail();
      frame.keys.add(key);
      frame.key = false;
    }
  }
  objectKeys(value, Object.keys(value || {}), [], fail);
  return value;
}

export async function readBackupFile(file) {
  // The size check comes first, so an oversized file is never read.
  if (!file || !Number.isSafeInteger(file.size) || file.size < 0 || file.size > MAX_BACKUP_FILE_BYTES) invalidBackup(NOT_A_BACKUP_ERROR);
  let text;
  try { text = await file.text(); } catch { invalidBackup(NOT_A_BACKUP_ERROR); }
  return parseBackupJSON(text);
}

function string(value, max, min = 0) {
  if (typeof value !== 'string' || value.length < min || value.length > max) content();
}
function number(value, max = 8640000000000000, min = 0) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) content();
}
function boolean(value) { if (typeof value !== 'boolean') content(); }
const optional = (value, key, check) => { if (Object.hasOwn(value, key)) check(value[key]); };
const nullable = check => value => { if (value !== null) check(value); };

const COOKIE_KEYS = ['name', 'value', 'domain', 'path', 'secure', 'httpOnly', 'sameSite', 'session', 'hostOnly', 'expirationDate', 'storeId', 'firstPartyDomain', 'partitionKey'];

export function checkCookie(value) {
  objectKeys(value, COOKIE_KEYS, ['name', 'value', 'domain', 'path'], content);
  string(value.name, 256);
  // Every claude.ai cookie is saved, so there is no fixed list of names.
  if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]*$/.test(value.name)) content();
  string(value.value, 65536);
  if (/[\x00-\x1f\x7f]/.test(value.value)) content();
  string(value.domain, 253, 1);
  if (!/^\.?([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*claude\.ai$/.test(value.domain)) content();
  string(value.path, 4096, 1);
  if (!value.path.startsWith('/') || /[\x00-\x1f\x7f]/.test(value.path)) content();
  for (const key of ['secure', 'httpOnly', 'session', 'hostOnly']) optional(value, key, boolean);
  optional(value, 'expirationDate', item => number(item, 8640000000000, -8640000000000));
  optional(value, 'storeId', item => string(item, 256));
  optional(value, 'firstPartyDomain', item => string(item, 253));
  optional(value, 'sameSite', item => { if (!['no_restriction', 'lax', 'strict', 'unspecified'].includes(item)) content(); });
  optional(value, 'partitionKey', item => {
    objectKeys(item, ['topLevelSite', 'hasCrossSiteAncestor'], ['topLevelSite'], content);
    string(item.topLevelSite, 2048, 1);
    optional(item, 'hasCrossSiteAncestor', boolean);
  });
}

function checkUsage(value) {
  objectKeys(value, ['limits', 'subscriptionTier', 'capturedAt'], ['limits'], content);
  optional(value, 'subscriptionTier', item => string(item, 128));
  optional(value, 'capturedAt', number);
  objectKeys(value.limits, ['session', 'weekly', 'sonnetWeekly', 'opusWeekly', 'fableWeekly'], [], content);
  for (const limit of Object.values(value.limits)) {
    if (limit === null) continue;
    objectKeys(limit, ['percentage', 'resetsAt'], ['percentage', 'resetsAt'], content);
    number(limit.percentage, 1000000);
    nullable(number)(limit.resetsAt);
  }
}

const PAYLOAD_KEYS = ['kind', 'exportedAt', 'extensionVersion', 'profiles'];
const PROFILE_KEYS = ['id', 'label', 'email', 'usage', 'cookies', 'createdAt', 'updatedAt', 'pinned'];

function check(payload, payloadKeys, profileKeys, usage) {
  objectKeys(payload, payloadKeys, ['kind', 'profiles'], content);
  if (payload.kind !== PAYLOAD_KIND || !Array.isArray(payload.profiles) || payload.profiles.length > 1000) content();
  optional(payload, 'exportedAt', item => string(item, 64));
  optional(payload, 'extensionVersion', item => string(item, 64));
  for (const profile of payload.profiles) {
    objectKeys(profile, profileKeys, ['cookies'], content);
    optional(profile, 'id', item => string(item, 256));
    optional(profile, 'label', item => string(item, 4096));
    optional(profile, 'email', nullable(item => string(item, 1024)));
    optional(profile, 'usage', nullable(usage));
    optional(profile, 'createdAt', number);
    optional(profile, 'updatedAt', number);
    optional(profile, 'pinned', boolean);
    if (!Array.isArray(profile.cookies) || profile.cookies.length > 1000) content();
    profile.cookies.forEach(checkCookie);
  }
  if (new TextEncoder().encode(JSON.stringify(payload)).length > MAX_PAYLOAD_BYTES) content();
}

// What HotSwap writes. Every 1.3.x reader accepts exactly these keys.
export function validateBackupPayload(payload) {
  check(payload, PAYLOAD_KEYS, PROFILE_KEYS, checkUsage);
  return payload;
}

// What HotSwap reads. Releases 1.0.0 to 1.3.0 also wrote a warning, account
// colours and a refresh time. Those are known and harmless, so they are checked
// and dropped; any other key is still refused.
export function readBackupPayload(payload) {
  check(payload, [...PAYLOAD_KEYS, 'warning'], [...PROFILE_KEYS, 'color', 'lastRefreshedAt'], () => {});
  optional(payload, 'warning', item => string(item, 4096));
  const profiles = payload.profiles.map(profile => {
    optional(profile, 'color', nullable(item => string(item, 64)));
    optional(profile, 'lastRefreshedAt', nullable(number));
    // Usage is a snapshot from the day of the backup. It is never restored, so
    // an old shape must not block the accounts next to it.
    return { ...Object.fromEntries(PROFILE_KEYS.filter(key => Object.hasOwn(profile, key)).map(key => [key, profile[key]])), usage: null };
  });
  return { ...Object.fromEntries(PAYLOAD_KEYS.filter(key => Object.hasOwn(payload, key)).map(key => [key, payload[key]])), profiles };
}

const time = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
const usable = cookie => { try { checkCookie(cookie); return true; } catch { return false; } };

// Saved accounts -> payload, field by field, so a new internal field can never
// leak into a backup or make it unreadable. A cookie no reader would accept is
// left out: one odd helper cookie must not stop the whole backup.
export function toBackupPayload(profiles, version, now = Date.now()) {
  return {
    kind: PAYLOAD_KIND, exportedAt: new Date(now).toISOString(), extensionVersion: version,
    profiles: profiles.map(profile => ({
      id: String(profile.id), label: String(profile.label || 'Claude account').slice(0, 4096), email: typeof profile.email === 'string' ? profile.email.slice(0, 1024) : null, usage: null,
      cookies: (profile.cookies || []).map(cookie => Object.fromEntries(COOKIE_KEYS.filter(key => cookie[key] !== undefined && cookie[key] !== null).map(key => [key, cookie[key]]))).filter(usable),
      createdAt: time(profile.createdAt), updatedAt: time(profile.updatedAt), pinned: profile.pinned === true,
    })),
  };
}
