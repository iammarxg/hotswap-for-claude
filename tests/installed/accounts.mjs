// Saving, switching and reading accounts, the way a person does it.
import assert from 'node:assert/strict';
import { conversation, full, person } from '../support/claude.mjs';
import { pause, until } from '../support/driver.mjs';
import { asked, jar, readings, saveAccounts } from '../support/steps.mjs';

export const switching = {
  name: 'save, add and switch',
  people: () => [person(1), person(2, { plan: 'claude_max', session: 60 })],
  async run(b) {
    const tab = await b.signIn(1), first = await jar(b);
    let popup = await b.popup();
    await popup.sees('person1@example.com');
    await popup.fill('Name', 'Work');
    await popup.press('Save this account');
    await popup.sees('Work is saved');
    await popup.press('Add');
    await popup.press('Sign in to another account');
    await until(async () => new URL(await tab.url()).pathname === '/login', 'the sign-in page opens');
    assert.equal(await b.live(), null, 'nobody is signed in while someone else signs in');
    await popup.close();
    await tab.goto('https://claude.ai/sign-in/2');
    const [work, second] = await until(async () => { const all = await b.accounts(); return all.length === 2 && all; }, 'the second account is saved by itself');
    assert.deepEqual([work.label, work.email, second.email, second.plan.name], ['Work', 'person1@example.com', 'person2@example.com', 'Max']);
    assert.equal((await b.view()).activeId, second.id);
    popup = await b.popup();
    await popup.sees('Person 2');
    await popup.press('Switch to Work');
    await popup.sees('Switched to Work');
    assert.deepEqual(await jar(b), first, 'the first account comes back with exactly the cookies it had');
    await until(async () => (await tab.text()).includes('Hello, Person 1'), 'the open Claude tab follows');
    assert.equal((await b.view()).activeId, work.id);
    await popup.close();
  },
};

const withChat = () => {
  const people = [person(1), person(2)], chat = conversation(11, 'Trip plan');
  people[0].chats = [chat];
  people[0].full = { [chat.uuid]: full(chat, ['Where to?', 'To the coast.']) };
  return people;
};

export const chats = {
  name: 'a chat never opens in the wrong account',
  people: withChat,
  async run(b, { people }) {
    const { tab, ids: [one, two] } = await saveAccounts(b, ['One', 'Two']), address = `https://claude.ai/chat/${people[0].chats[0].uuid}`;
    const at = path => until(async () => { const url = new URL(await tab.url()); return url.pathname === path; }, `the tab shows ${path}`);
    await asked(b, 'accounts.switch', { id: one });
    await until(async () => (await tab.text()).includes('Person 1'), 'the first account is shown');
    await tab.goto(address);
    await tab.front();
    await asked(b, 'accounts.switch', { id: two });
    await at('/new');
    assert.deepEqual(b.site.notFound, [], 'the chat was not asked for as somebody else');
    // The other setting goes back to where an account was left.
    await asked(b, 'settings.patch', { patch: { afterSwitch: 'last' } });
    await asked(b, 'accounts.switch', { id: one });
    await at(new URL(address).pathname);
    await until(async () => (await tab.text()).includes('To the coast.'), 'the chat is back');
    assert.deepEqual(b.site.notFound, []);
  },
};

export const signedOut = {
  name: 'an ended session is noticed and repaired',
  async run(b, { people }) {
    const { tab, ids: [one, two] } = await saveAccounts(b, ['One', 'Two']);
    await readings(b);
    people[0].ended = true;
    let popup = await b.popup();
    await popup.press('Refresh usage');
    await popup.sees('One: Claude signed this account out');
    const status = async () => (await b.view()).accounts.find(account => account.id === one).status;
    await until(async () => await status() === 'signed-out', 'the account is marked');
    // Claude was wrong for a moment: one more look clears it.
    people[0].ended = false;
    await popup.press('More for One');
    await popup.press('Check again');
    await popup.sees('Usage is up to date');
    assert.equal(await status(), 'ok', 'the mark is gone');
    people[0].ended = true;
    await popup.press('Refresh usage');
    await until(async () => await status() === 'signed-out', 'the account is marked again');
    await popup.press('Sign in to One again');
    await popup.sees('Sign in as person1@example.com');
    await popup.press('Sign in again');
    await until(async () => new URL(await tab.url()).pathname === '/login', 'the sign-in page opens');
    await popup.close();
    Object.assign(people[0], { ended: false, session: 'synthetic-session-1-new' });
    await tab.goto('https://claude.ai/sign-in/1');
    await until(async () => { const view = await b.view(); return view.activeId === one && view.accounts.find(account => account.id === one).status === 'ok'; }, 'the same account is repaired');
    const all = await b.accounts();
    assert.deepEqual(all.map(account => account.id).sort(), [one, two].sort(), 'no second copy appears');
    assert.equal(all.find(account => account.id === one).cookies.find(cookie => cookie.name === 'sessionKey').value, 'synthetic-session-1-new');
  },
};

// Holds the answers a test picks until it lets go.
function holding(site, picked) {
  let release;
  const open = new Promise(resolve => { release = resolve; });
  site.hold = call => picked(call) ? open : null;
  return () => { site.hold = null; release(); };
}

export const together = {
  name: 'reads keep to their account while pages load and somebody switches',
  async run(b, { people }) {
    const { tab, ids: [one, two] } = await saveAccounts(b, ['One', 'Two']);
    await readings(b);
    await asked(b, 'accounts.switch', { id: one });
    await until(async () => (await tab.text()).includes('Hello, Person 1'), 'the first account is shown');
    people.forEach((who, index) => b.site.renew.set(who.session, [`anthropic-device-id=renewed-${index + 1}; Domain=.claude.ai; Path=/; Max-Age=86400; Secure; SameSite=Lax`]));
    const device = cookies => cookies.find(cookie => cookie.name === 'anthropic-device-id').value;
    const asks = (path, who, from) => until(() => b.site.requests.slice(from).some(request => request.path === path && request.session === who.session), `${path} is read as ${who.session}`);

    // The open page asks who it is while HotSwap asks the same for the other account.
    await b.run(async id => { const { profiles } = await chrome.storage.local.get('profiles'); delete profiles[id].checkedAt; await chrome.storage.local.set({ profiles }); }, two);
    let from = b.site.requests.length, release = holding(b.site, ({ path, session }) => path === '/api/account' && session === people[1].session);
    const other = asked(b, 'accounts.refresh', { ids: [two] });
    await asks('/api/account', people[1], from);
    assert.equal(await tab.evaluate(async () => (await (await fetch('/api/account')).json()).email_address), 'person1@example.com');
    release();
    assert.deepEqual(await other, { refreshed: 1, failed: [] });
    assert.equal(device((await b.accounts()).find(account => account.id === two).cookies), 'renewed-2', 'what the page got stays out of the other account');
    assert.equal(device(await jar(b)), 'renewed-1');

    // A read of the open account has to wait, and somebody switches meanwhile.
    from = b.site.requests.length;
    const address = `/api/organizations/${people[0].org}`;
    release = holding(b.site, ({ path }) => path === `${address}/chat_conversations_v2`);
    const chats = asked(b, 'chats.list', { id: one });
    await asks(`${address}/chat_conversations_v2`, people[0], from);
    const usage = asked(b, 'accounts.refresh', { ids: [one] });
    await asked(b, 'accounts.switch', { id: two });
    assert.equal(await b.live(), people[1].session);
    release();
    await chats;
    assert.deepEqual(await usage, { refreshed: 1, failed: [] });
    assert.deepEqual([...new Set(b.since(from).filter(request => request.path.startsWith(address)).map(request => request.session))], [people[0].session], 'nobody else asked for that account');
    assert.deepEqual((await b.view()).accounts.map(account => account.status), ['ok', 'ok']);
  },
};

export const removal = {
  name: 'removing can be undone, but not forever',
  async run(b) {
    const { ids: [one] } = await saveAccounts(b, ['One', 'Two']);
    await readings(b);
    const before = (await b.accounts())[0];
    let popup = await b.popup();
    await popup.press('More for One');
    await popup.press('Remove');
    await popup.sees('One was removed');
    assert.equal((await b.accounts()).length, 1);
    await popup.press('Undo');
    await popup.sees('One is back');
    assert.deepEqual((await b.accounts()).find(account => account.id === one), before);
    assert.ok((await b.view()).accounts.find(account => account.id === one).usage, 'its usage is back too');
    // The popup closes right after somebody removed an account. The next one
    // still offers Undo, the message leaves by itself and never comes back.
    const says = async () => (await popup.text()).includes('One was removed');
    await popup.press('More for One');
    await popup.press('Remove');
    await popup.sees('One was removed');
    await popup.close();
    popup = await b.popup();
    await popup.sees('One was removed');
    await until(async () => !await says(), 'the message leaves by itself', 12000);
    await until(async () => !Object.values(await b.session(['undo', 'removed'])).some(Boolean), 'the account is forgotten');
    await popup.close();
    popup = await b.popup();
    await popup.sees('Two');
    await pause(400);
    assert.equal(await says(), false);
    await popup.close();
  },
};

export const unsaved = {
  name: 'an unsaved account is never lost silently',
  people: () => [person(1), person(2), person(3)],
  async run(b) {
    const { tab } = await saveAccounts(b, ['One', 'Two']);
    await tab.goto('https://claude.ai/sign-in/3');
    let popup = await b.popup();
    await popup.sees('person3@example.com is not saved');
    await popup.press('Switch to One');
    await popup.sees('Save the current account first?');
    await popup.press('Cancel');
    assert.equal(await b.live(), 'synthetic-session-3', 'nothing changes without an answer');
    await popup.press('Switch to One');
    await popup.press('Save and switch');
    await popup.sees('Switched to One. Person 3 is saved too.');
    assert.equal((await b.accounts()).length, 3);
    assert.equal(await b.live(), 'synthetic-session-1');
    await popup.close();
  },
};

export const reads = {
  name: 'usage of all accounts is read without touching the open one',
  people: () => [person(1, { session: 11 }), person(2, { session: 22 }), person(3, { session: 33 }), person(4, { session: 44 })],
  async run(b, { people }) {
    const { ids } = await saveAccounts(b, ['One', 'Two', 'Three', 'Four']);
    await readings(b);
    const before = await jar(b), from = b.site.requests.length;
    b.site.renew.set(people[1].session, [`sessionKey=synthetic-session-2-renewed; Domain=.claude.ai; Path=/; Max-Age=2419200; HttpOnly; Secure; SameSite=Lax`]);
    people.push({ ...people[1], session: 'synthetic-session-2-renewed' });
    const { refreshed, failed } = await asked(b, 'accounts.refresh', { ids: null, maxAge: 0 });
    assert.deepEqual([refreshed, failed], [4, []]);
    const usage = b.since(from).filter(request => request.path.endsWith('/usage'));
    assert.equal(usage.length, 4);
    for (const request of usage) assert.equal(people.find(item => item.session === request.session).org, request.path.split('/')[3], 'every account reads only its own usage');
    assert.deepEqual((await b.view()).accounts.sort((x, y) => x.createdAt - y.createdAt).map(account => account.usage.limits[0].percent), [11, 22, 33, 44]);
    assert.deepEqual(await jar(b), before, 'the browser stays signed in to the same account with the same cookies');
    const second = (await b.accounts()).find(account => account.id === ids[1]);
    assert.equal(second.cookies.find(cookie => cookie.name === 'sessionKey').value, 'synthetic-session-2-renewed', 'a renewed sign-in is kept');
    assert.deepEqual((await asked(b, 'accounts.refresh', { ids: [ids[1]], maxAge: 0 })), { refreshed: 1, failed: [] });
    assert.ok(b.since(from).some(request => request.session === 'synthetic-session-2-renewed'), 'and used from then on');
  },
};

export const free = {
  name: 'a free account learns its usage from an answer',
  people: () => [Object.assign(person(1, { plan: null }), { free: { session: { percent: 35, resets_at: new Date(Date.now() + 2 * 3600000).toISOString() }, weekly: { percent: 5, resets_at: new Date(Date.now() + 80 * 3600000).toISOString() } } })],
  async run(b, { people }) {
    const { tab } = await saveAccounts(b, ['Free']), org = people[0].org;
    let popup = await b.popup();
    await popup.sees('Free accounts show their usage after the next answer');
    await popup.close();
    await tab.evaluate(async org => { const response = await fetch(`/api/organizations/${org}/chat_conversations/one/completion`, { method: 'POST', body: '{}' }); await response.text(); }, org);
    await until(async () => (await b.view()).accounts[0].usage?.limits.find(limit => limit.key === 'session')?.percent === 35, 'the usage from the answer');
    popup = await b.popup();
    await popup.sees('35%');
    await popup.close();
  },
};

export const refused = {
  name: 'a sign-in the browser refuses changes nothing',
  async run(b) {
    const { ids: [one, two] } = await saveAccounts(b, ['One', 'Two']), before = await jar(b);
    await pause(300);
    // Too long for any browser to store.
    await b.run(async id => { const { profiles } = await chrome.storage.local.get('profiles'); profiles[id].cookies.find(cookie => cookie.name === 'sessionKey').value = 'x'.repeat(6000); await chrome.storage.local.set({ profiles }); }, one);
    const reply = await b.ask('accounts.switch', { id: one });
    assert.deepEqual([reply.ok, reply.code], [false, 'cookies']);
    assert.deepEqual(await jar(b), before);
    assert.equal((await b.view()).activeId, two);
  },
};
