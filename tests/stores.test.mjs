// The script that hands a release to the browser stores, against pretend stores.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chrome, firefox, googleToken, mozillaToken, newer, notesSince, readListing } from '../.github/scripts/stores.mjs';

const SECRET = 'synthetic-store-secret', TOKEN = 'synthetic-google-token';
const CHANGELOG = '# Changelog\r\n\r\n---\r\n\r\n## [v2.0.1] - 2026-12-24\r\n\r\n### Fixed\r\n- **Firefox** asks first, see [the guide](https://example.com/x) and `code`.\r\n\r\n---\r\n\r\n## [v2.0.0] - 2026-12-24\r\n\r\nRebuilt.\r\n\r\n## [v1.3.2] - 2026-10-24\r\n\r\n- Old news\r\n';
const listing = { summary: 'New summary', description: 'New description', reviewers: 'For reviewers', icon: Buffer.from('icon'), pictures: ['one', 'two'].map(name => ({ name: `${name}.png`, caption: `Picture ${name}`, bytes: Buffer.from(name) })) };

// answers(call) returns [status, body] for each request, in the order the script makes them.
function net(answers) {
  const calls = [], lines = [], waits = [];
  return { calls, lines, waits, log: line => lines.push(line), wait: async ms => { waits.push(ms); }, fetch: async (url, init = {}) => {
    const call = { method: init.method || 'GET', path: new URL(url).pathname + new URL(url).search, host: new URL(url).host, headers: init.headers, body: init.body instanceof FormData || Buffer.isBuffer(init.body) ? init.body : init.body && JSON.parse(init.body) };
    calls.push(call);
    const [status, body, headers = {}] = answers(call, calls);
    return new Response(status === 204 ? null : typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
  } };
}
const done = calls => calls.filter(call => call.method !== 'GET').map(call => `${call.method} ${call.path}`);

test('release notes hold everything since the version people have', () => {
  assert.deepEqual([newer('2.0.1', '2.0.0'), newer('1.10.0', '1.9.9'), newer('2.0.0', '2.0.0'), newer('1.3.2', '2.0.0')], [true, true, false, false]);
  assert.equal(notesSince(CHANGELOG, '2.0.1', '2.0.0'), 'Fixed:\n- Firefox asks first, see the guide and code.');
  assert.equal(notesSince(CHANGELOG, '2.0.1', '1.3.2'), 'Version 2.0.1\n\nFixed:\n- Firefox asks first, see the guide and code.\n\nVersion 2.0.0\n\nRebuilt.');
  const long = notesSince(`## [v3.0.0] - x\n\n${'- A line that says something\n'.repeat(400)}`, '3.0.0', '2.0.1');
  assert.ok(long.length <= 3000 && /something\n\nAll changes: https:\S+$/.test(long), 'cut after a whole line');
  assert.throws(() => notesSince(CHANGELOG, '9.9.9', '2.0.0'), /says nothing/);
});

const mozilla = (state = {}) => net(({ method, path }, calls) => {
  const route = path.replace('/api/v5/', '').replace('addons/addon/hotswap-for-claude@extension/', '');
  if (method === 'GET' && route === '') return [200, { current_version: { version: '1.3.2' }, summary: { 'en-US': state.summary || 'Old' }, description: { 'en-US': state.description || 'Old' }, previews: [{ id: 1 }, { id: 2 }] }];
  if (method === 'GET' && route.startsWith('versions/v')) return state.has ? [200, { file: { status: 'public' } }] : [404, { detail: 'Not found.' }];
  if (route === 'addons/upload/') return [201, { uuid: 'u1' }];
  if (route === 'addons/upload/u1/') return calls.filter(call => call.path === path).length < 3 ? [200, { processed: false }] : [200, { processed: true, valid: !state.bad, validation: { messages: state.bad ? [{ type: 'error', message: 'The version is wrong', file: 'manifest.json' }] : [{ type: 'notice', message: 'fine' }] } }];
  if (route === 'versions/') return [201, { file: { status: 'unreviewed' } }];
  if (route === 'previews/') return state.full && calls.filter(call => call.path === path).length > 1 ? [400, { image: ['Too large'] }] : [201, { id: 10 + calls.length }];
  return method === 'DELETE' ? [204] : [200, {}];
});
const give = (options, to) => firefox({ version: '2.0.1', name: 'package.zip', bytes: Buffer.from('zip'), changelog: CHANGELOG, listing, issuer: 'user:1:2', secret: SECRET, ...options }, to);

test('Firefox gets the package, the notes, the texts and the pictures', async () => {
  const amo = mozilla();
  assert.equal(await give({ pictures: true }, amo), 'Firefox Add-ons: 2.0.1 is waiting for Mozilla');
  const [head, body, sign] = amo.calls[0].headers.authorization.replace('JWT ', '').split('.'), claims = JSON.parse(Buffer.from(body, 'base64url'));
  assert.equal(sign, createHmac('sha256', SECRET).update(`${head}.${body}`).digest('base64url'));
  assert.deepEqual([claims.iss, claims.exp - claims.iat <= 300, new Set(amo.calls.map(call => call.headers.authorization)).size], ['user:1:2', true, amo.calls.length], 'every request gets a token of its own');
  const base = '/api/v5/addons/addon/hotswap-for-claude@extension/', [first, second] = amo.calls.filter(call => call.path === `${base}previews/`).map(call => 10 + amo.calls.indexOf(call) + 1);
  assert.deepEqual(done(amo.calls), ['POST /api/v5/addons/upload/', `POST ${base}versions/`, `PATCH ${base}`, `POST ${base}previews/`, `PATCH ${base}previews/${first}/`, `POST ${base}previews/`, `PATCH ${base}previews/${second}/`, `DELETE ${base}previews/1/`, `DELETE ${base}previews/2/`, `PATCH ${base}`], 'the old pictures go after the new ones are there');
  assert.equal(await amo.calls.at(-1).body.get('icon').text(), 'icon');
  const sent = amo.calls.find(call => call.path === '/api/v5/addons/upload/').body, version = amo.calls.find(call => call.path === `${base}versions/`).body;
  assert.deepEqual([sent.get('channel'), sent.get('upload').name, await sent.get('upload').text()], ['listed', 'package.zip', 'zip']);
  assert.deepEqual([version.upload, version.approval_notes, version.release_notes['en-US'].startsWith('Version 2.0.1')], ['u1', 'For reviewers', true]);
  assert.deepEqual(amo.calls.find(call => call.method === 'PATCH').body, { summary: { 'en-US': 'New summary' }, description: { 'en-US': 'New description' } });
});

test('Firefox: a second run changes nothing, and a refusal ends the release', async () => {
  const again = mozilla({ has: true, summary: 'New summary', description: 'New description\r\n' });
  assert.equal(await give({}, again), 'Firefox Add-ons: 2.0.1 is public');
  assert.deepEqual(done(again.calls), []);
  const bad = mozilla({ bad: true });
  await assert.rejects(give({}, bad), error => /refused the package\.\nerror: The version is wrong manifest\.json/.test(error.message) && !error.message.includes(SECRET));
  assert.deepEqual(done(bad.calls), ['POST /api/v5/addons/upload/'], 'no version is made of it');
  // The second picture fails: the first new one goes again, the old set stays.
  const full = mozilla({ has: true, full: true, summary: 'New summary', description: 'New description' });
  await assert.rejects(give({ pictures: true }, full), /Too large/);
  assert.deepEqual(done(full.calls).filter(line => line.startsWith('DELETE')).map(line => Number(line.match(/(\d+)\/$/)[1]) > 2), [true]);
});

const google = states => net(({ path }, calls) => path.endsWith(':fetchStatus') ? [200, states[Math.min(calls.filter(call => call.path === path).length, states.length) - 1]] : path.endsWith(':upload') ? [200, { uploadState: states.upload || 'SUCCEEDED' }] : path.endsWith(':publish') ? states.refuse ? [400, { error: { message: 'A justification for webRequest is missing' } }] : [200, { state: 'PENDING_REVIEW' }] : [200, {}]);
const at = (version, state) => ({ distributionChannels: [{ crxVersion: version }], state });
const hand = to => chrome({ version: '2.0.1', bytes: Buffer.from('zip'), publisher: 'pub', item: 'item', token: TOKEN }, to), PLACE = 'v2/publishers/pub/items/item';

test('Chrome gets the package and a request for review', async () => {
  const fresh = google([{ publishedItemRevisionStatus: at('1.3.2', 'PUBLISHED') }]);
  assert.equal(await hand(fresh), 'Chrome Web Store: 2.0.1 is waiting for Google');
  assert.deepEqual(done(fresh.calls), [`POST /upload/${PLACE}:upload`, `POST /${PLACE}:publish`]);
  assert.equal(fresh.calls[1].body.toString(), 'zip');
  assert.ok(fresh.calls.every(call => call.headers.authorization === `Bearer ${TOKEN}`));

  const older = google(Object.assign([{ publishedItemRevisionStatus: at('1.3.2', 'PUBLISHED'), submittedItemRevisionStatus: at('2.0.0', 'PENDING_REVIEW') }, { lastAsyncUploadState: 'IN_PROGRESS' }, { lastAsyncUploadState: 'SUCCEEDED' }], { upload: 'IN_PROGRESS' }));
  await hand(older);
  assert.deepEqual(done(older.calls), [`POST /${PLACE}:cancelSubmission`, `POST /upload/${PLACE}:upload`, `POST /${PLACE}:publish`], 'an older version in review makes way');
  assert.equal(older.waits.length, 1);
});

test('Chrome: nothing happens twice, and a refusal says why', async () => {
  for (const [states, words] of [[[{ publishedItemRevisionStatus: at('2.0.1', 'PUBLISHED') }], 'public'], [[{ submittedItemRevisionStatus: at('2.0.1', 'PENDING_REVIEW') }], 'waiting for Google']]) {
    const there = google(states);
    assert.equal(await hand(there), `Chrome Web Store: 2.0.1 is ${words}`);
    assert.deepEqual(done(there.calls), []);
  }
  await assert.rejects(hand(google(Object.assign([{}], { refuse: true }))), error => /justification for webRequest/.test(error.message) && !error.message.includes(TOKEN));
  await assert.rejects(hand(google(Object.assign([{}], { upload: 'FAILED' }))), /refused the package: FAILED/);
  const rejected = google([{ submittedItemRevisionStatus: at('2.0.1', 'REJECTED') }]);
  await hand(rejected);
  assert.equal(done(rejected.calls).length, 2, 'a rejected version can be sent again');
});

test('Google believes GitHub, no key is involved', async () => {
  const cloud = net(({ host }) => [200, host === 'token.example' ? { value: 'from-github' } : host === 'sts.googleapis.com' ? { access_token: 'visitor' } : { accessToken: TOKEN }]);
  assert.equal(await googleToken({ provider: 'projects/1/p', account: 'a@b', requestUrl: 'https://token.example/?x=1', requestToken: 'job' }, cloud), TOKEN);
  assert.deepEqual(cloud.calls.map(call => [call.host, call.headers.authorization]), [['token.example', 'Bearer job'], ['sts.googleapis.com', undefined], ['iamcredentials.googleapis.com', 'Bearer visitor']]);
  assert.equal(new URLSearchParams(cloud.calls[0].path.split('?')[1]).get('audience'), 'https://iam.googleapis.com/projects/1/p');
  assert.deepEqual([cloud.calls[1].body.audience, cloud.calls[1].body.subjectToken, cloud.calls[2].body.scope], ['//iam.googleapis.com/projects/1/p', 'from-github', ['https://www.googleapis.com/auth/chromewebstore']]);
});

test('a busy store is asked again after the time it names', async () => {
  let busy = 2;
  const amo = mozilla({ has: true, summary: 'New summary', description: 'New description' }), calm = amo.fetch;
  amo.fetch = async (...args) => busy-- > 0 ? new Response('slow down', { status: 429, headers: { 'retry-after': '7' } }) : calm(...args);
  await give({}, amo);
  assert.deepEqual(amo.waits, [7000, 7000]);
});

test('the texts and pictures of the listing are complete and fit the stores', async () => {
  const own = await readListing(fileURLToPath(new URL('../assets/store/', import.meta.url))), manifest = JSON.parse(await readFile(new URL('../extension/manifest.json', import.meta.url), 'utf8'));
  assert.equal(own.summary, manifest.description, 'Chrome takes the summary from the manifest');
  assert.ok(own.summary.length <= 132 && own.description.length > 500 && own.reviewers.length <= 3000);
  assert.deepEqual([own.pictures.length, own.icon.readUInt32BE(16), own.icon.readUInt32BE(20)], [5, 128, 128]);
  for (const { name, bytes, caption } of own.pictures) { assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [2400, 1800], name); assert.ok(bytes.length < 4e6 && caption.length <= 100); }
  assert.ok(mozillaToken('user:1:2', SECRET).split('.').length === 3);
});
