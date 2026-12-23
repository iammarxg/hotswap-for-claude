import test from 'node:test';
import assert from 'node:assert/strict';
import { cookie, jarOf, person, savedProfile, until, wait } from './support/browser.mjs';
import { startWorker } from './support/worker.mjs';

const [ann, ben, cleo] = [person(1), person(2, { session: 50 }), person(3, { plan: null })];
const ok = async promise => { const reply = await promise; assert.equal(reply.ok, true, reply.error); return reply.data; };
const sessionOf = profile => profile.cookies.find(item => item.name === 'sessionKey')?.value;

test('switching swaps the local cookies, keeps the old account and never logs out on the server', async () => {
  const browser = await startWorker({ people: [ann, ben], signedIn: ann, saved: [ann, ben], active: 'saved-1' });
  const chat = browser.addTab('https://claude.ai/chat/00000000-0000-4000-8000-000000000999', { active: true });
  const recents = browser.addTab('https://claude.ai/recents'), other = browser.addTab('https://example.com/');
  const renewed = { ...cookie('sessionKey', ann.session), expirationDate: Math.floor(Date.now() / 1000) + 40 * 86400 };
  browser.jar.set('sessionKey|.claude.ai|/', renewed);

  await ok(browser.ask('accounts.switch', { id: 'saved-2' }));
  assert.equal(browser.live(), ben.session);
  assert.ok([...browser.jar.values()].some(item => item.name === 'cf_clearance'), 'browser check cookies stay');
  assert.ok(![...browser.jar.values()].some(item => item.value === `device-${ann.session}`), 'no cookie of the old account is left');
  const { profiles, activeProfileId, view } = browser.local;
  assert.equal(activeProfileId, 'saved-2');
  assert.equal(view.activeId, 'saved-2');
  assert.equal(profiles['saved-1'].cookies.find(item => item.name === 'sessionKey').expirationDate, renewed.expirationDate, 'the renewed sign-in was saved first');
  assert.ok(!profiles['saved-1'].cookies.some(item => item.name === 'cf_clearance'));
  assert.equal(browser.tabs.find(tab => tab.id === chat.id).url, 'https://claude.ai/new', 'a chat of the old account would only show an error');
  await until(() => browser.tabs.find(tab => tab.id === recents.id).reloaded === 1);
  assert.equal(browser.tabs.find(tab => tab.id === other.id).reloaded, undefined);
  assert.ok(!browser.requests.some(request => /logout/i.test(request.path)));
  assert.ok(!JSON.stringify(view).includes('synthetic-session'), 'pages never see a cookie');
});

test('a manual sign-in as somebody else never overwrites the saved account', async () => {
  const browser = await startWorker({ people: [ann, ben], signedIn: ann, saved: [ann], active: 'saved-1' });
  browser.signIn(ben);
  await ok(browser.ask('app.opened'));
  assert.equal(sessionOf(browser.local.profiles['saved-1']), ann.session);
  assert.deepEqual(Object.keys(browser.local.profiles), ['saved-1']);
  assert.equal(browser.local.activeProfileId, null);
  assert.deepEqual(browser.local.view.live, { state: 'unsaved', email: 'person2@example.com', name: 'Person 2', plan: { id: 'pro', name: 'Pro' } });
});

test('a new sign-in of the same person updates that account, also across a cookie event', async () => {
  const browser = await startWorker({ people: [ann, { ...ann, session: 'synthetic-session-1b' }], signedIn: ann, saved: [ann], active: 'saved-1' });
  browser.signIn({ ...ann, session: 'synthetic-session-1b' });
  browser.events.cookies.fire({ cookie: cookie('sessionKey', 'synthetic-session-1b'), removed: false });
  await until(() => sessionOf(browser.local.profiles['saved-1']) === 'synthetic-session-1b');
  assert.equal(browser.local.activeProfileId, 'saved-1');
});

test('an unsaved account is only replaced after an answer', async () => {
  const options = { people: [ann, ben], signedIn: ben, saved: [ann], active: null };
  let browser = await startWorker(options);
  const refused = await browser.ask('accounts.switch', { id: 'saved-1' });
  assert.deepEqual([refused.ok, refused.code, refused.who.email], [false, 'unsaved', 'person2@example.com']);
  assert.equal(browser.live(), ben.session);
  const saved = await ok(browser.ask('accounts.switch', { id: 'saved-1', saveUnsaved: true }));
  assert.equal(saved.saved, 'Person 2');
  assert.equal(browser.live(), ann.session);
  assert.equal(Object.values(browser.local.profiles).filter(profile => sessionOf(profile) === ben.session).length, 1);

  browser = await startWorker(options);
  await ok(browser.ask('accounts.switch', { id: 'saved-1', force: true }));
  assert.deepEqual(Object.keys(browser.local.profiles), ['saved-1']);
});

test('when Claude cannot be reached nothing is guessed', async () => {
  const browser = await startWorker({ people: [ann, ben], signedIn: ben, saved: [ann], active: 'saved-1' });
  browser.down = true;
  assert.equal((await ok(browser.ask('app.opened'))).state, 'unknown');
  assert.equal(sessionOf(browser.local.profiles['saved-1']), ann.session);
  assert.equal(browser.local.activeProfileId, 'saved-1');
  assert.equal((await browser.ask('accounts.switch', { id: 'saved-1' })).code, 'unverified');
  assert.equal(browser.live(), ben.session);
});

test('a sign-in cookie the browser refuses brings the previous account back', async t => {
  const written = ['log', 'info', 'warn', 'error', 'debug'].map(name => t.mock.method(console, name, () => {}).mock);
  const browser = await startWorker({ people: [ann, ben], signedIn: ann, saved: [ann, ben], active: 'saved-1' });
  browser.refuseCookie = details => details.name === 'sessionKey' && details.value === ben.session;
  assert.equal((await browser.ask('accounts.switch', { id: 'saved-2' })).code, 'cookies');
  assert.equal(browser.live(), ann.session);
  assert.equal([...browser.jar.values()].find(item => item.name === 'lastActiveOrg').value, ann.org);
  assert.equal(browser.local.activeProfileId, 'saved-1');
  await wait(20);
  assert.ok(!/synthetic-session|refused/.test(JSON.stringify(written.flatMap(mock => mock.calls.map(call => call.arguments.map(String))))), 'no log ever holds a cookie');
});

test('an unsaved sign-in is on disk before the first cookie changes', async t => {
  const browser = await startWorker({ people: [ann, ben, cleo], signedIn: cleo, saved: [ann, ben] });
  const { remove, set } = chrome.cookies, onDisk = [], look = work => details => { onDisk.push(Object.values(browser.local.profiles).some(profile => sessionOf(profile) === cleo.session)); return work(details); };
  t.after(() => Object.assign(chrome.cookies, { remove, set }));
  Object.assign(chrome.cookies, { remove: look(remove), set: look(set) });
  await ok(browser.ask('accounts.switch', { id: 'saved-1', saveUnsaved: true }));
  assert.ok(onDisk.length && onDisk.every(Boolean), 'a crash during the swap would not lose it');
  assert.equal(browser.live(), ann.session);
  assert.equal(browser.local.activeProfileId, 'saved-1');
});

test('ended and expired sign-ins are not switched to', async () => {
  const expired = savedProfile(ben, { cookies: [cookie('sessionKey', ben.session, { expirationDate: 1000 })] });
  const browser = await startWorker({ people: [ann, ben], signedIn: ann, saved: [ann, expired, savedProfile(cleo, { signedOutAt: 5 })], active: 'saved-1' });
  for (const id of ['saved-2', 'saved-3']) assert.equal((await browser.ask('accounts.switch', { id })).code, 'signed-out');
  assert.equal((await browser.ask('accounts.switch', { id: 'gone' })).code, 'missing');
  assert.equal(browser.live(), ann.session);
});

test('adding an account clears the local cookies, saves the next sign-in by itself and says so', async () => {
  const browser = await startWorker({ people: [ann, ben], signedIn: ann, saved: [ann], active: 'saved-1' });
  const tab = browser.addTab('https://claude.ai/new', { active: true });
  await ok(browser.ask('accounts.signIn'));
  assert.equal(browser.live(), null);
  assert.equal(browser.tabs.find(item => item.id === tab.id).url, 'https://claude.ai/login');
  assert.equal(browser.local.view.live.state, 'signed-out');
  assert.ok(browser.session.pendingLogin);
  browser.signIn(ben);
  browser.events.cookies.fire({ cookie: cookie('sessionKey', ben.session), removed: false });
  await until(() => [...browser.notifications.values()].some(item => item.title === 'Person 2 is saved'));
  const added = Object.values(browser.local.profiles).find(profile => sessionOf(profile) === ben.session);
  assert.equal(added.label, 'Person 2');
  assert.equal(browser.local.activeProfileId, added.id);
  assert.equal(browser.session.pendingLogin, undefined);
  assert.equal(sessionOf(browser.local.profiles['saved-1']), ann.session);
});

test('going back instead of signing in is not reported as a new account', async () => {
  const browser = await startWorker({ people: [ann, ben], signedIn: ann, saved: [ann], active: 'saved-1' });
  await ok(browser.ask('accounts.signIn'));
  await ok(browser.ask('accounts.switch', { id: 'saved-1' }));
  await wait(900);
  assert.equal(browser.live(), ann.session);
  assert.equal(browser.notifications.size, 0);
});

test('saving, naming, pinning, removing and undoing', async () => {
  const browser = await startWorker({ people: [ann, ben], signedIn: ann, saved: [ben], active: null });
  const { id, added } = await ok(browser.ask('accounts.save', { label: '  Work \u0000 ' }));
  assert.equal(added, true);
  assert.equal(browser.local.profiles[id].label, 'Work');
  assert.equal((await ok(browser.ask('accounts.save'))).added, false, 'saving twice keeps one account');
  await ok(browser.ask('accounts.rename', { id, label: 'x'.repeat(60) }));
  assert.equal(browser.local.profiles[id].label.length, 40);
  await ok(browser.ask('accounts.pin', { id, pinned: true }));
  assert.equal(browser.local.view.accounts.find(account => account.id === id).pinned, true);
  await ok(browser.ask('settings.patch', { patch: { autoSave: true } }));
  await ok(browser.ask('accounts.remove', { id }));
  assert.equal(browser.local.profiles[id], undefined);
  assert.deepEqual(Object.keys(browser.session.removed), ['label', 'at'], 'pages can offer Undo without seeing the account');
  assert.equal(browser.live(), ann.session, 'removing an account does not sign anybody out');
  await ok(browser.ask('app.opened'));
  assert.equal(Object.keys(browser.local.profiles).length, 1, 'a removed account does not come straight back');
  await ok(browser.ask('accounts.undo'));
  assert.equal(sessionOf(browser.local.profiles[id]), ann.session);
  assert.equal(browser.session.removed, undefined);
  assert.equal(browser.local.activeProfileId, id);
  assert.equal((await browser.ask('accounts.undo')).ok, false);
});

test('a removed account is forgotten for good after a minute, or when somebody says no', async () => {
  const browser = await startWorker({ people: [ann, ben], signedIn: ann, saved: [ann, ben], active: 'saved-1' });
  for (const [id, end] of [['saved-2', () => ok(browser.ask('app.dismiss', { what: 'removed' }))], ['saved-1', () => browser.events.alarm.fire({ name: 'hotswap-forget' })]]) {
    await ok(browser.ask('accounts.remove', { id }));
    assert.ok(browser.session.undo && browser.session.removed && browser.alarms.get('hotswap-forget'), 'Undo is there, but not for long');
    await end();
    await until(() => !browser.session.undo && !browser.session.removed && !browser.alarms.has('hotswap-forget'));
    assert.equal((await browser.ask('accounts.undo')).ok, false);
    assert.equal(browser.local.profiles[id], undefined);
  }
});

test('auto-save stores a manual sign-in under a name of its own', async () => {
  const twin = person(4); twin.account.full_name = 'Person 1';
  const browser = await startWorker({ people: [ann, twin], signedIn: twin, saved: [ann], active: 'saved-1', stored: { settings: { autoSave: true } } });
  await ok(browser.ask('app.opened'));
  const labels = Object.values(browser.local.profiles).map(profile => profile.label);
  assert.deepEqual(labels, ['Person 1', 'person4@example.com']);
});

test('one person with a personal and a team workspace keeps two accounts', async () => {
  const team = { ...person(1, { team: true, org: 150 }), session: ann.session };
  const both = { ...ann, account: { ...ann.account, memberships: [...ann.account.memberships, ...team.account.memberships] } };
  const browser = await startWorker({ people: [both], signedIn: ann, saved: [ann, savedProfile(team, { id: 'team', label: 'Team', orgId: team.org })], active: 'saved-1' });
  browser.jar.set('lastActiveOrg|.claude.ai|/', cookie('lastActiveOrg', team.org));
  await ok(browser.ask('app.opened'));
  assert.equal(browser.local.activeProfileId, 'team');
  assert.equal(browser.local.profiles['saved-1'].cookies.find(item => item.name === 'lastActiveOrg').value, ann.org);
});

test('shortcuts go round in a fixed order and pick the account with the most left', async () => {
  const browser = await startWorker({ people: [ann, ben, cleo], signedIn: ann, saved: [savedProfile(ann, { createdAt: 1 }), savedProfile(ben, { createdAt: 2 }), savedProfile(cleo, { createdAt: 3 })], active: 'saved-1' });
  const press = async (name, session) => { browser.events.command.fire(name); await until(() => browser.live() === session); await until(() => browser.badge.text !== undefined); };
  await press('cycle-next-account', ben.session);
  await press('cycle-next-account', cleo.session);
  await press('cycle-next-account', ann.session);
  await press('cycle-prev-account', cleo.session);
  await until(() => Object.keys(browser.local.usage).length === 3);
  await press('quick-switch-1', ann.session);
});

test('the button menu, address bar and notifications switch as well', async () => {
  const browser = await startWorker({ people: [ann, ben], signedIn: ann, saved: [ann, savedProfile(ben, { label: 'R&D <team>' })], active: 'saved-1' });
  browser.events.installed.fire({ reason: 'update' });
  await until(() => browser.menus.some(item => item.id === 'switch:saved-2'));
  assert.equal(browser.menus.find(item => item.id === 'switch:saved-2').title, 'R&&D <team>');
  assert.ok(browser.menus.filter(item => !item.parentId).length <= 6);
  let offered;
  browser.events.omniboxInput.fire('r&d', list => { offered = list; });
  await until(() => offered);
  assert.match(browser.omnibox, /^Switch to R&#38;D &#60;team&#62;/);
  browser.events.omniboxEnter.fire('r&d');
  await until(() => browser.live() === ben.session);
  browser.events.notificationClick.fire('alert|reset|saved-1|saved-1|session');
  await until(() => browser.live() === ann.session);
  browser.events.menu.fire({ menuItemId: 'switch:saved-2' }, { windowId: 1 });
  await until(() => browser.live() === ben.session);
  browser.events.omniboxEnter.fire('nobody');
  await until(() => [...browser.notifications.values()].some(item => /No saved account matches/.test(item.message)));
});
