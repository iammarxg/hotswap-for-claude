import test from 'node:test';
import assert from 'node:assert/strict';
import { person, savedProfile, until, wait } from './support/browser.mjs';
import { startWorker } from './support/worker.mjs';

const HOUR = 3600000;
const ok = async promise => { const reply = await promise; assert.equal(reply.ok, true, reply.error); return reply.data; };
const percentOf = (browser, id, key) => browser.local.usage[id]?.limits.find(item => item.key === key)?.percent;
const cookieOf = (profile, name) => profile.cookies.find(item => item.name === name);

test('other accounts are read without touching the live sign-in, and renewed cookies reach only their owner', async () => {
  const people = [person(1), person(2, { session: 55, weekly: 5 }), person(3, { session: 1 })];
  const browser = await startWorker({ people, signedIn: people[0], saved: people, active: 'saved-1' });
  browser.setCookies.set(people[1].session, [`sessionKey=synthetic-session-2; Domain=.claude.ai; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${50 * 86400}`, 'fresh=1; Domain=.claude.ai; Path=/; Secure', 'cf_clearance=foreign; Domain=.claude.ai; Path=/']);
  const before = JSON.stringify([...browser.jar]);
  assert.deepEqual(await ok(browser.ask('accounts.refresh')), { refreshed: 3, failed: [] });
  assert.equal(JSON.stringify([...browser.jar]), before, 'the browser jar is exactly as it was');
  assert.deepEqual([1, 2, 3].map(number => percentOf(browser, `saved-${number}`, 'session')), [20, 55, 1]);
  assert.equal(browser.rules.size, 0, 'no rule stays behind');
  const { profiles } = browser.local;
  assert.ok(cookieOf(profiles['saved-2'], 'sessionKey').expirationDate > Date.now() / 1000 + 49 * 86400);
  assert.equal(cookieOf(profiles['saved-2'], 'fresh').value, '1');
  assert.equal(cookieOf(profiles['saved-2'], 'cf_clearance'), undefined);
  assert.equal(cookieOf(profiles['saved-1'], 'fresh'), undefined);
  for (const request of browser.requests) assert.equal((request.header.match(/sessionKey=/g) || []).length, 1, 'one account per request');
  const isolated = browser.requests.find(request => request.session === people[1].session);
  assert.match(isolated.header, /cf_clearance=synthetic-clearance/, 'the check of this browser goes along');
});

test('a session Claude has ended is marked, reported once and kept', async () => {
  const people = [person(1), person(2)];
  const browser = await startWorker({ people, signedIn: people[0], saved: people, active: 'saved-1' });
  people[1].ended = true;
  const result = await ok(browser.ask('accounts.refresh'));
  assert.deepEqual(result.failed.map(item => [item.id, item.code]), [['saved-2', 'signed-out']]);
  assert.equal(browser.local.view.accounts.find(account => account.id === 'saved-2').status, 'signed-out');
  assert.equal(cookieOf(browser.local.profiles['saved-2'], 'sessionKey').value, people[1].session, 'the last known state is kept');
  browser.requests.length = 0;
  await ok(browser.ask('app.opened'));
  assert.ok(!browser.requests.some(request => request.session === people[1].session), 'an ended session is not asked again by itself');
  browser.events.alarm.fire({ name: 'hotswap-poll' });
  await until(() => [...browser.notifications.values()].some(item => /needs a new sign-in/.test(item.title)));
  browser.notifications.clear();
  browser.events.alarm.fire({ name: 'hotswap-poll' });
  await wait(100);
  assert.equal(browser.notifications.size, 0);

  // Somebody presses Refresh: still ended, which is no news. For one account it is an answer.
  const status = () => browser.local.view.accounts.find(account => account.id === 'saved-2').status;
  assert.deepEqual(await ok(browser.ask('accounts.refresh')), { refreshed: 1, failed: [] });
  assert.equal((await ok(browser.ask('accounts.refresh', { ids: ['saved-2'] }))).failed[0].code, 'signed-out');
  assert.equal(status(), 'signed-out');
  people[1].ended = false;
  assert.deepEqual(await ok(browser.ask('accounts.refresh')), { refreshed: 2, failed: [] });
  assert.equal(status(), 'ok', 'Claude takes it again, so the mark is gone');
});

test('an answer to a request that went out without the sign-in says nothing about the account', async () => {
  const people = [person(1), person(2)], browser = await startWorker({ people, signedIn: people[0], saved: people, active: 'saved-1' });
  browser.rulesWork = false;
  const { refreshed, failed } = await ok(browser.ask('accounts.refresh'));
  assert.deepEqual([refreshed, failed.map(item => [item.id, item.code])], [1, [['saved-2', 'kept-out']]]);
  assert.equal(browser.requests.find(request => !request.session).header, '', 'it really had none');
  assert.equal(browser.local.view.accounts.find(account => account.id === 'saved-2').status, 'ok');
});

test('an account that was never looked up is read at once, however fresh its numbers look', async () => {
  const { checkedAt, accountId, ...old } = savedProfile(person(2), { plan: null }), ann = person(1), ben = person(2), browser = await startWorker({ people: [ann, ben], signedIn: ann, saved: [ann, old], active: 'saved-1' });
  const now = Date.now(), usage = { capturedAt: now, source: 'api', limits: [{ key: 'session', label: 'Session', percent: 1, resetsAt: now + 9e6 }] };
  await chrome.storage.local.set({ usage: { 'saved-1': usage, 'saved-2': usage } });
  await ok(browser.ask('app.opened'));
  assert.deepEqual(browser.requests.filter(request => request.path === '/api/account').map(request => request.session), [ben.session]);
  assert.equal(browser.local.view.accounts.find(account => account.id === 'saved-2').plan.name, 'Pro');
});

test('failures say what happened and keep the last numbers', async () => {
  const people = [person(1)];
  const browser = await startWorker({ people, signedIn: people[0], saved: people, active: 'saved-1' });
  await ok(browser.ask('accounts.refresh'));
  const cases = [
    [() => new Response('<html>', { status: 403, headers: { 'content-type': 'text/html', 'cf-mitigated': 'challenge' } }), 'challenge'],
    [() => new Response('{}', { status: 429, headers: { 'content-type': 'application/json' } }), 'busy'],
    [() => new Response('oops', { status: 502 }), 'server'],
  ];
  for (const [answer, code] of cases) {
    browser.answer = answer;
    assert.equal((await ok(browser.ask('accounts.refresh'))).failed[0].code, code);
    assert.equal(browser.local.view.accounts[0].status, 'ok', `${code} is not a sign-out`);
    assert.equal(percentOf(browser, 'saved-1', 'session'), 20);
  }
  browser.answer = null; browser.down = true;
  assert.equal((await ok(browser.ask('accounts.refresh'))).failed[0].code, 'offline');
});

test('an account that left its team is found in its other workspace', async () => {
  const people = [person(1)];
  const browser = await startWorker({ people, signedIn: null, saved: [savedProfile(people[0], { orgId: '00000000-0000-4000-8000-000000000777' })] });
  assert.equal((await ok(browser.ask('accounts.refresh'))).refreshed, 1);
  assert.equal(browser.local.profiles['saved-1'].orgId, people[0].org);
});

test('free accounts get their numbers from answers, only for the account and page they belong to', async () => {
  const free = person(1, { plan: null }); free.usage = { limits: [], five_hour: null, seven_day: null };
  const browser = await startWorker({ people: [free], signedIn: free, saved: [free], active: 'saved-1' });
  const page = { url: 'https://claude.ai/chat/x', tab: { id: 5 }, frameId: 0 }, resetsAt = Date.now() + 2 * HOUR;
  const send = (percentage, orgId = free.org, sender = page) => browser.ask('usage.stream', { orgId, windows: { session: { percentage, resetsAt } } }, sender);
  await ok(send(40));
  assert.equal(percentOf(browser, 'saved-1', 'session'), 40);
  assert.equal(browser.badge.text, '40');
  await ok(send(35));
  assert.equal(percentOf(browser, 'saved-1', 'session'), 40, 'inside one window usage only grows');
  await ok(send(90, '00000000-0000-4000-8000-000000000999'));
  assert.equal(percentOf(browser, 'saved-1', 'session'), 40, 'another workspace');
  for (const sender of [{ ...page, frameId: 3 }, { ...page, url: 'https://evil.example/claude.ai' }, { ...page, tab: undefined }, { ...page, id: 'other' }]) assert.equal((await send(99, free.org, sender)).ok, false);
  await ok(browser.ask('accounts.refresh'));
  assert.equal(percentOf(browser, 'saved-1', 'session'), 40, 'an empty reply does not erase them');
  assert.equal(browser.local.usage['saved-1'].source, 'stream');
});

test('for paid plans an answer updates its two windows and leaves the others', async () => {
  const pro = person(1);
  pro.usage.limits.push({ kind: 'weekly_scoped', percent: 70, resets_at: pro.usage.limits[1].resets_at, scope: { model: { display_name: 'Opus' } } });
  const browser = await startWorker({ people: [pro], signedIn: pro, saved: [pro], active: 'saved-1' });
  await ok(browser.ask('accounts.refresh'));
  await ok(browser.ask('usage.stream', { orgId: pro.org, windows: { session: { percentage: 33, resetsAt: Date.parse(pro.usage.limits[0].resets_at) } } }, { url: 'https://claude.ai/new', tab: { id: 1 }, frameId: 0 }));
  assert.deepEqual(['session', 'weekly', 'weekly:opus'].map(key => percentOf(browser, 'saved-1', key)), [33, 10, 70]);
});

test('a finished answer reads the active account again, once for several in a row', async () => {
  const people = [person(1)];
  const browser = await startWorker({ people, signedIn: people[0], saved: people, active: 'saved-1' });
  const url = `https://claude.ai/api/organizations/${people[0].org}/chat_conversations/c/completion`;
  for (let count = 0; count < 3; count++) browser.events.completed.fire({ url });
  browser.events.completed.fire({ url: `${url}_status` });
  await until(() => percentOf(browser, 'saved-1', 'session') === 20);
  await wait(200);
  assert.equal(browser.requests.filter(request => request.path.endsWith('/usage')).length, 1);
});

test('reaching a limit suggests a better account, tells it once and offers the switch', async () => {
  const people = [person(1, { session: 60 }), person(2, { session: 5, weekly: 5 })];
  const browser = await startWorker({ people, signedIn: people[0], saved: people, active: 'saved-1' });
  await ok(browser.ask('accounts.refresh'));
  assert.equal(browser.notifications.size, 0);
  Object.assign(people[0].usage.limits[0], { percent: 100, percent_precise: 100 });
  await ok(browser.ask('accounts.refresh', { ids: ['saved-1'] }));
  const [[id, shown]] = browser.notifications;
  assert.match(shown.title, /^Person 1 reached its session limit$/);
  assert.match(shown.message, /Person 2 has 95% left/);
  assert.equal(shown.buttons[0].title, 'Switch to Person 2');
  assert.equal(browser.badge.color, '#d4202f');
  browser.notifications.clear();
  await ok(browser.ask('accounts.refresh', { ids: ['saved-1'] }));
  assert.equal(browser.notifications.size, 0);
  browser.events.notificationButton.fire(id, 0);
  await until(() => browser.live() === people[1].session);
});

test('a reset is announced when its alarm goes off, for any account that was nearly used up', async () => {
  const people = [person(1), person(2)];
  const usage = (percent, resetsAt) => ({ capturedAt: 1, source: 'api', limits: [{ key: 'session', label: 'Session', percent, resetsAt }, { key: 'weekly', label: 'Weekly', percent: 10, resetsAt: Date.now() + 90 * HOUR }], breakdown: [], extra: null, pace: null });
  const browser = await startWorker({ people, signedIn: people[0], saved: people, active: 'saved-1', stored: { usage: { 'saved-1': usage(30, Date.now() - 1000), 'saved-2': usage(95, Date.now() - 1000) } } });
  browser.events.alarm.fire({ name: 'hotswap-reset' });
  await until(() => browser.notifications.size);
  assert.deepEqual([...browser.notifications.values()].map(item => item.title), ['Person 2 is ready again']);
  await until(() => browser.alarms.has('hotswap-reset'));
  assert.ok(browser.alarms.get('hotswap-reset').scheduledTime > Date.now() + 80 * HOUR, 'the next reset is planned');
});

test('alarms follow the settings and old ones are removed', async () => {
  const people = [person(1)];
  const browser = await startWorker({ people, signedIn: people[0], saved: people, active: 'saved-1' });
  browser.alarms.set('auto-refresh-sessions', { name: 'auto-refresh-sessions' });
  browser.events.startup.fire();
  await until(() => browser.alarms.has('hotswap-poll') && !browser.alarms.has('auto-refresh-sessions'));
  assert.equal(browser.alarms.get('hotswap-keep-alive').periodInMinutes, 720);
  await ok(browser.ask('settings.patch', { patch: { keepAlive: false, pollMinutes: 0 } }));
  assert.ok(!browser.alarms.has('hotswap-keep-alive') && !browser.alarms.has('hotswap-poll') && browser.alarms.has('hotswap-daily'));
});

test('keeping sessions alive uses every other account once and changes no order', async () => {
  const people = [person(1), person(2), person(3)];
  const browser = await startWorker({ people, signedIn: people[0], saved: people, active: 'saved-1' });
  const order = () => Object.values(browser.local.profiles).map(profile => profile.lastUsedAt);
  const before = order();
  browser.events.alarm.fire({ name: 'hotswap-keep-alive' });
  await until(() => browser.local.meta.keepAliveAt);
  assert.deepEqual([...new Set(browser.requests.map(request => request.session))].sort(), [people[1].session, people[2].session]);
  assert.deepEqual(order(), before);
});

test('usage history is kept per account and pruned with it', async () => {
  const people = [person(1), person(2)];
  const browser = await startWorker({ people, signedIn: people[0], saved: people, active: 'saved-1' });
  const history = await browser.load('background/history.js');
  await ok(browser.ask('accounts.refresh'));
  people[0].usage.limits[0].percent_precise = 25;
  await wait(5);
  await ok(browser.ask('accounts.refresh'));
  assert.deepEqual((await history.samples('saved-1', 'session')).map(sample => sample.percent), [20, 25]);
  assert.equal((await history.samples('saved-1', 'weekly')).length, 1, 'a flat line needs one point');
  assert.equal((await history.everything('saved-2')).length, 2);
  await ok(browser.ask('accounts.remove', { id: 'saved-2' }));
  browser.events.alarm.fire({ name: 'hotswap-daily' });
  await until(async () => !(await history.everything('saved-2')).length);
  assert.equal((await history.everything(null)).length, 3);
});

test('reads for one workspace never overlap, so a rule cannot reach another request', async () => {
  const people = [person(1), person(2), person(3)], browser = await startWorker({ people, signedIn: people[0], saved: people, active: 'saved-1' });
  browser.delay = 15;
  const claude = (await browser.load('background/claude.js')).claude, profiles = Object.values(browser.local.profiles);
  const answers = await Promise.all([...profiles, ...profiles].map(profile => claude.account(profile)));
  assert.deepEqual(answers.map(answer => answer.email_address), [1, 2, 3, 1, 2, 3].map(number => `person${number}@example.com`));
  assert.equal(browser.rules.size, 0);
});

test('a read keeps to its account when somebody switches in the middle of it', async () => {
  // The first account comes from 1.x: Claude was never asked who it is.
  const [one, two] = [person(1), person(2, { session: 50 })], early = savedProfile(one, { accountId: undefined, email: null, checkedAt: undefined });
  for (const next of [two, null]) {
    const browser = await startWorker({ people: [one, two], signedIn: one, saved: [early, two], active: 'saved-1' });
    browser.delay = 20;
    const reading = browser.ask('accounts.refresh', { ids: ['saved-1'] });
    await wait(5);
    browser.signIn(next);
    assert.deepEqual((await ok(reading)), { refreshed: 1, failed: [] });
    const { profiles: { 'saved-1': profile }, usage } = browser.local;
    assert.deepEqual([profile.email, profile.accountId, profile.orgId, profile.signedOutAt], ['person1@example.com', one.account.uuid, one.org, undefined]);
    assert.equal(usage['saved-1'].limits.find(item => item.key === 'session').percent, 20);
    assert.equal(browser.live(), next?.session || null, 'the browser stays as it is');
  }
});

test('what an open Claude page gets never ends up in another account', async () => {
  const people = [person(1), person(2)], browser = await startWorker({ people, signedIn: people[0], saved: people, active: 'saved-1' });
  browser.setCookies.set(people[1].session, ['anthropic-device-id=renewed-2; Domain=.claude.ai; Path=/; Max-Age=86400; Secure']);
  browser.delay = 20;
  const reading = browser.ask('accounts.refresh', { ids: ['saved-2'] });
  await wait(10);
  browser.pageGot(`https://claude.ai/api/organizations/${people[1].org}/usage?via=plan&pace=1`, [`sessionKey=${people[0].session}; Domain=.claude.ai; Path=/; Max-Age=86400; Secure`]);
  await ok(reading);
  const value = name => browser.local.profiles['saved-2'].cookies.find(item => item.name === name).value;
  assert.deepEqual([value('sessionKey'), value('anthropic-device-id')], [people[1].session, 'renewed-2']);
});

test('only the sign-in Claude refused is marked as ended', async () => {
  const one = person(1), browser = await startWorker({ people: [one], signedIn: one, saved: [one], active: 'saved-1' });
  const { markSignedOut } = await browser.load('background/identity.js'), marked = () => !!browser.local.profiles['saved-1'].signedOutAt;
  await markSignedOut('saved-1', 'synthetic-session-before');
  assert.equal(marked(), false, 'somebody signed in again meanwhile');
  await markSignedOut('saved-1', one.session);
  assert.equal(marked(), true);
});
