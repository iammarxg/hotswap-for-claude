// Hands a released version of HotSwap to a browser store. The workflow
// stores.yml runs this once the GitHub release exists:
//
//   node .github/stores.mjs firefox 2.0.1 <folder with the release files> [--pictures]
//   node .github/stores.mjs chrome 2.0.1 <folder with the release files>
//
// Both stores review a version before people get it. Running this again is
// safe: what a store already has is left alone.
import { createHmac, randomUUID } from 'node:crypto';
import { appendFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RELEASES = 'https://github.com/iammarxg/hotswap-for-claude/releases';
const real = { fetch: (...args) => fetch(...args), wait: ms => new Promise(resolve => setTimeout(resolve, ms)), log: text => console.log(text) };

// One request. A busy store is asked again, any other refusal ends the release
// with the reason the store gave.
async function ask(net, url, { json, headers, ...init } = {}, { missing = false } = {}) {
  for (let attempt = 1; ; attempt++) {
    const reply = await net.fetch(url, { ...init, headers: { ...headers, ...(json ? { 'content-type': 'application/json' } : {}) }, ...(json ? { body: JSON.stringify(json) } : {}), signal: AbortSignal.timeout(180000) }), text = await reply.text();
    if (reply.ok) return text ? JSON.parse(text) : null;
    if (missing && reply.status === 404) return null;
    if (attempt < 5 && (reply.status === 429 || (reply.status >= 500 && !init.method))) { await net.wait(Math.min(180, Number(reply.headers.get('retry-after')) || attempt * 15) * 1000); continue; }
    throw new Error(`${new URL(url).host} answered ${reply.status}: ${text.slice(0, 2000)}`);
  }
}

// Asks until something is finished.
async function until(net, look, what, minutes = 15) {
  for (let left = minutes * 6; ; left--) {
    const found = await look();
    if (found) return found;
    if (!left) throw new Error(`Gave up after ${minutes} minutes: ${what}`);
    await net.wait(10000);
  }
}

// ---- Release notes -------------------------------------------------------

export function newer(a, b) {
  const [x, y] = [a, b].map(version => version.split('.').map(Number)), at = x.findIndex((part, index) => part !== (y[index] ?? 0));
  return at >= 0 && x[at] > (y[at] ?? 0);
}

// What changed since the version people have in this store, as plain text. A
// store may have missed versions that were only released on GitHub.
export function notesSince(changelog, version, known, limit = 3000) {
  const plain = text => text.replace(/\r/g, '').replace(/^---\s*$/gm, '').replace(/^#+ (.+)$/gm, '$1:').replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\n{3,}/g, '\n\n').trim();
  const parts = changelog.split(/^## \[v?/m).slice(1).map(text => ({ version: text.slice(0, text.indexOf(']')), text: plain(text.slice(text.indexOf('\n') + 1)) }));
  const wanted = parts.filter(part => part.version === version || (known && newer(version, part.version) && newer(part.version, known)));
  if (!wanted.some(part => part.version === version && part.text)) throw new Error(`The changelog says nothing about ${version}.`);
  const all = wanted.map(part => wanted.length > 1 ? `Version ${part.version}\n\n${part.text}` : part.text).join('\n\n'), more = `\n\nAll changes: ${RELEASES}`;
  if (all.length <= limit) return all;
  const room = all.slice(0, limit - more.length);
  return room.slice(0, room.lastIndexOf('\n')).trimEnd() + more;
}

// ---- Firefox -------------------------------------------------------------

const AMO = 'https://addons.mozilla.org/api/v5/', ADDON = 'addons/addon/hotswap-for-claude@extension/';

export function mozillaToken(issuer, secret, now = Date.now()) {
  const code = value => Buffer.from(JSON.stringify(value)).toString('base64url'), at = Math.floor(now / 1000);
  const body = `${code({ alg: 'HS256', typ: 'JWT' })}.${code({ iss: issuer, jti: randomUUID(), iat: at, exp: at + 240 })}`;
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
}

const form = values => { const data = new FormData(); for (const [name, value] of Object.entries(values)) data.append(name, ...[].concat(value)); return data; };
const english = text => ({ 'en-US': text });

// listing: { summary, description, reviewers, icon, pictures: [{ name, caption, bytes }] }
export async function firefox({ version, name, bytes, changelog, listing, pictures = false, issuer, secret }, net = real) {
  const amo = (route, init = {}, options) => ask(net, AMO + route, { ...init, headers: { authorization: `JWT ${mozillaToken(issuer, secret)}` } }, options);
  const addon = await amo(ADDON), known = addon.current_version?.version || null;

  let found = await amo(`${ADDON}versions/v${version}/`, {}, { missing: true });
  if (found) net.log(`Firefox already has ${version}.`);
  else {
    const { uuid } = await amo('addons/upload/', { method: 'POST', body: form({ channel: 'listed', upload: [new Blob([bytes], { type: 'application/zip' }), name] }) });
    const upload = await until(net, async () => { const state = await amo(`addons/upload/${uuid}/`); return state.processed && state; }, 'Mozilla checks the package');
    const messages = (upload.validation?.messages || []).filter(item => item.type !== 'notice').map(item => `${item.type}: ${[].concat(item.message).join(' ')} ${item.file || ''}`);
    if (!upload.valid) throw new Error(`Mozilla refused the package.\n${messages.join('\n')}`);
    if (messages.length) net.log(`Mozilla's notes on the package:\n${messages.join('\n')}`);
    found = await amo(`${ADDON}versions/`, { method: 'POST', json: { upload: uuid, release_notes: english(notesSince(changelog, version, known)), approval_notes: listing.reviewers } });
    net.log(`Firefox got ${version}.`);
  }

  // Texts are written only when they are different, pictures when somebody asks:
  // the store changes them, so they cannot be compared.
  const wanted = { summary: listing.summary, description: listing.description }, same = (a, b) => (a || '').replace(/\r/g, '').trim() === b.trim();
  const texts = Object.fromEntries(Object.entries(wanted).filter(([key, text]) => !same(addon[key]?.['en-US'], text)).map(([key, text]) => [key, english(text)]));
  if (Object.keys(texts).length) { await amo(ADDON, { method: 'PATCH', json: texts }); net.log(`Firefox got a new ${Object.keys(texts).join(' and ')}.`); }
  // The store shrinks new pictures a moment later and forgets a caption it got
  // before that. So wait for the pictures, write, and read it back.
  const caption = ids => until(net, async () => {
    const { previews } = await amo(ADDON), found = ids.map(id => previews.find(item => item.id === id));
    if (found.some(item => !item?.image_size?.length)) return false;
    const wrong = found.map((item, index) => [item, listing.pictures[index].caption]).filter(([item, words]) => item.caption?.['en-US'] !== words);
    for (const [{ id }, words] of wrong) await amo(`${ADDON}previews/${id}/`, { method: 'PATCH', json: { caption: english(words) } });
    return !wrong.length;
  }, 'Mozilla keeps the captions');
  const there = [...addon.previews || []].sort((a, b) => a.position - b.position).map(item => item.id);
  if (!pictures && there.length === listing.pictures.length) await caption(there);
  if (pictures) {
    const added = [];
    try {
      for (const [index, picture] of listing.pictures.entries()) {
        const { id } = await amo(`${ADDON}previews/`, { method: 'POST', body: form({ image: [new Blob([picture.bytes], { type: 'image/png' }), picture.name], position: String(index) }) });
        added.push(id);
      }
      await caption(added);
    } catch (error) {
      // Half a set next to the old one would be worse than the old one alone.
      for (const id of added) await amo(`${ADDON}previews/${id}/`, { method: 'DELETE' }).catch(() => {});
      throw error;
    }
    for (const id of there) await amo(`${ADDON}previews/${id}/`, { method: 'DELETE' }, { missing: true });
    await amo(ADDON, { method: 'PATCH', body: form({ icon: [new Blob([listing.icon], { type: 'image/png' }), 'icon128.png'] }) });
    net.log(`Firefox got the icon and ${added.length} new pictures.`);
  }
  return `Firefox Add-ons: ${version} is ${found.file?.status === 'public' ? 'public' : 'waiting for Mozilla'}`;
}

// ---- Chrome --------------------------------------------------------------

const CWS = 'https://chromewebstore.googleapis.com/';

// GitHub vouches for this workflow, and Google gives it half an hour as the
// service account. No key is stored anywhere.
export async function googleToken({ provider, account, requestUrl, requestToken }, net = real) {
  const post = (url, json, token) => ask(net, url, { method: 'POST', json, headers: token ? { authorization: `Bearer ${token}` } : {} });
  const { value } = await ask(net, `${requestUrl}&audience=${encodeURIComponent(`https://iam.googleapis.com/${provider}`)}`, { headers: { authorization: `Bearer ${requestToken}` } });
  const { access_token: visitor } = await post('https://sts.googleapis.com/v1/token', {
    grantType: 'urn:ietf:params:oauth:grant-type:token-exchange', audience: `//iam.googleapis.com/${provider}`, scope: 'https://www.googleapis.com/auth/cloud-platform',
    requestedTokenType: 'urn:ietf:params:oauth:token-type:access_token', subjectTokenType: 'urn:ietf:params:oauth:token-type:jwt', subjectToken: value,
  });
  const { accessToken } = await post(`https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${account}:generateAccessToken`, { scope: ['https://www.googleapis.com/auth/chromewebstore'], lifetime: '1800s' }, visitor);
  return accessToken;
}

const revision = status => status ? { version: status.distributionChannels?.[0]?.crxVersion || null, state: status.state } : null;
const STATES = { PENDING_REVIEW: 'waiting for Google', STAGED: 'approved, but not public yet', PUBLISHED: 'public', PUBLISHED_TO_TESTERS: 'public for testers' };

export async function chrome({ version, bytes, publisher, item, token }, net = real) {
  const place = `v2/publishers/${publisher}/items/${item}`, call = (url, init = {}) => ask(net, CWS + url, { ...init, headers: { authorization: `Bearer ${token}` } });
  const status = () => call(`${place}:fetchStatus`), now = await status(), live = revision(now.publishedItemRevisionStatus), sent = revision(now.submittedItemRevisionStatus);
  const done = state => `Chrome Web Store: ${version} is ${STATES[state] || state}`;
  if (now.takenDown || now.warned) net.log('Google has a warning for this item. Look at the developer dashboard.');
  if (live?.version === version) return done(live.state);
  if (sent?.version === version && STATES[sent.state]) return done(sent.state);
  // The store takes no new package while an older one is in review.
  if (sent?.state === 'PENDING_REVIEW') { await call(`${place}:cancelSubmission`, { method: 'POST', json: {} }); net.log(`${sent.version} was still in review and makes way for ${version}.`); }
  let { uploadState } = await call(`upload/${place}:upload`, { method: 'POST', body: bytes });
  if (uploadState === 'IN_PROGRESS') uploadState = await until(net, async () => { const { lastAsyncUploadState: state } = await status(); return state !== 'IN_PROGRESS' && state; }, 'Google checks the package');
  if (uploadState !== 'SUCCEEDED') throw new Error(`Google refused the package: ${uploadState}`);
  const { state, warningInfo } = await call(`${place}:publish`, { method: 'POST', json: {} });
  if (warningInfo) net.log(`Google's notes: ${JSON.stringify(warningInfo)}`);
  if (!STATES[state]) throw new Error(`Google did not accept the version: ${state}`);
  return done(state);
}

// ---- Command line --------------------------------------------------------

export async function readListing(folder) {
  const text = async name => (await readFile(path.join(folder, name), 'utf8')).replace(/\r/g, '').trim(), { summary, pictures } = JSON.parse(await text('listing.json'));
  return { summary, description: await text('listing.md'), reviewers: await text('reviewers.md'), icon: await readFile(path.join(folder, '../../extension/icons/icon128.png')), pictures: await Promise.all(pictures.map(async ({ file, caption }) => ({ name: path.basename(file), caption, bytes: await readFile(path.join(folder, file)) }))) };
}

async function main([store, version, folder, ...options]) {
  if (!['firefox', 'chrome'].includes(store) || !/^\d+\.\d+\.\d+$/.test(version || '') || !folder) throw new Error('Use: stores.mjs <firefox|chrome> <version> <folder with the release files> [--pictures]');
  const { env } = process, need = (...names) => names.map(name => { if (!env[name]) throw new Error(`${name} is not set.`); return env[name]; });
  const name = `hotswap-for-claude-${store}-v${version}.zip`, bytes = await readFile(path.join(folder, name));
  let result;
  if (store === 'firefox') {
    const [issuer, secret] = need('AMO_ISSUER', 'AMO_SECRET');
    result = await firefox({ version, name, bytes, changelog: await readFile(path.join(folder, 'CHANGELOG.md'), 'utf8'), listing: await readListing(fileURLToPath(new URL('../assets/store/', import.meta.url))), pictures: options.includes('--pictures'), issuer, secret });
  } else {
    const [publisher, item, provider, account, requestUrl, requestToken] = need('CWS_PUBLISHER', 'CWS_ITEM', 'GOOGLE_PROVIDER', 'GOOGLE_ACCOUNT', 'ACTIONS_ID_TOKEN_REQUEST_URL', 'ACTIONS_ID_TOKEN_REQUEST_TOKEN');
    const token = await googleToken({ provider, account, requestUrl, requestToken });
    console.log(`::add-mask::${token}`);
    result = await chrome({ version, bytes, publisher, item, token });
  }
  console.log(result);
  if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, `${result}\n\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
