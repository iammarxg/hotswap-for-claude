// The dashboard: the chats of every account, alerts that go out, its pages, and
// the ways to use HotSwap without opening it.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { conversation, full, person } from '../support/claude.mjs';
import { until, unzip } from '../support/driver.mjs';
import { asked, jar, readings, saveAccounts } from '../support/steps.mjs';

const withChats = () => {
  const people = [person(1), person(2)], names = [['Trip plan', 'Tax letter'], ['Trip photos', 'Garden']];
  for (const [at, item] of people.entries()) {
    item.chats = names[at].map((name, index) => conversation(10 * (at + 1) + index, name));
    item.full = Object.fromEntries(item.chats.map(chat => [chat.uuid, full(chat, [`What about "${chat.name}"?`, `Here is the **${chat.name}**.`])]));
  }
  return people;
};

export const chats = {
  name: 'chats of every account, read without switching',
  people: withChats,
  async run(b, { people }) {
    const { tab, ids: [one, two] } = await saveAccounts(b, ['One', 'Two']), before = await jar(b), page = await b.page(`${b.root}dashboard.html#chats`);
    await page.sees('4 chats');
    for (const name of ['Trip plan', 'Tax letter', 'Trip photos', 'Garden']) await page.sees(name);
    await page.fill('Search chats', 'trip');
    await page.sees('2 chats found');
    assert.ok(!/Garden|Tax letter/.test(await page.text()));
    await page.press('Trip plan');
    await page.sees('Here is the Trip plan.');
    assert.equal((await b.view()).activeId, two);
    assert.deepEqual(await jar(b), before, 'reading leaves the browser signed in as before');
    await page.press('Open in Claude');
    await page.sees('Switched to One and opened the chat');
    const [chat] = people[0].chats;
    await until(async () => (await b.tabs()).some(item => new URL(item.url).pathname === `/chat/${chat.uuid}`), 'the chat opens');
    assert.equal((await b.view()).activeId, one, 'in the account it belongs to');
    assert.deepEqual(b.site.notFound, []);
    await until(async () => (await tab.text()).includes('Hello, Person 1'), 'the tab that was already there follows');
  },
};

export const together = {
  name: 'chats of several accounts in one file',
  people: withChats,
  async run(b, { people }) {
    await saveAccounts(b, ['One', 'Two']);
    const page = await b.page(`${b.root}dashboard.html#chats`), [[plan, letter], [, garden]] = people.map(item => item.chats);
    for (const chat of [plan, letter, garden]) await page.press(`Choose ${chat.name}`);
    await page.sees('3 chats chosen');
    delete people[0].full[letter.uuid];
    await page.press('Export ZIP');
    await page.sees('Saved 2 chats. 1 chat could not be read, see index.md.');
    const files = await until(async () => { const name = (await b.files()).find(item => /^Claude chats .+\.zip$/.test(item)); return name && unzip(await readFile(path.join(b.downloads, name))); }, 'the file is saved');
    const day = chat => new Date(chat.updated_at).toLocaleDateString('sv-SE'), names = [`One/${day(plan)} Trip plan.md`, `Two/${day(garden)} Garden.md`];
    assert.deepEqual([...files.keys()], [...names, 'index.md']);
    assert.match(files.get(names[1]).toString(), /What about "Garden"\?[\s\S]+Here is the \*\*Garden\*\*\./);
    const index = files.get('index.md').toString();
    assert.ok(index.includes(`[Garden](${encodeURI(names[1])})`), index);
    assert.match(index, /## Not saved\n\n- Tax letter, One: /);
  },
};

export const alerts = {
  name: 'alerts reach a webhook',
  options: () => ({ access: ['https://hooks.example.com/*'] }),
  async run(b, { people }) {
    let status = 200;
    b.site.others.set('hooks.example.com', () => ({ status, json: {} }));
    const calls = () => b.site.outside.filter(call => call.host === 'hooks.example.com' && call.method === 'POST'), last = () => JSON.parse(calls().at(-1).body);
    await saveAccounts(b, ['One', 'anna.example@example.org']);
    await readings(b);
    const page = await b.page(`${b.root}dashboard.html#connections`);
    await page.press('Webhook');
    await page.fill('Address', 'https://hooks.example.com/secret-path');
    await page.tap('Connect and send a test');
    await page.sees('Webhook is connected');
    assert.deepEqual([calls().length, calls()[0].path, calls()[0].headers.cookie, last().source, last().event], [1, '/secret-path', undefined, 'hotswap', 'test']);
    assert.ok(!JSON.stringify(await b.run(() => chrome.storage.local.get(null))).includes('secret-path'), 'the address is only in the vault');
    // The active account runs out.
    Object.assign(people[1].usage.limits[0], { percent: 100, percent_precise: 100 });
    await asked(b, 'accounts.refresh', { ids: null, maxAge: 0 });
    await until(() => calls().length === 2, 'the alert arrives');
    assert.deepEqual([last().event, last().percent, last().account], ['limit', 100, 'an…@example.org'], 'a mail address is shortened');
    assert.ok(!calls().at(-1).body.includes('anna.example'));
    await asked(b, 'accounts.refresh', { ids: null, maxAge: 0 });
    assert.equal(calls().length, 2, 'one alert for one limit');
    status = 410;
    await page.press('Send a test');
    await page.sees('The last message did not arrive. Webhook does not know this address any more.');
    status = 200;
    await page.press('Send a test');
    await page.sees('Test sent to Webhook');
    await until(async () => !(await page.text()).includes('did not arrive'), 'the problem is gone');
    await page.press('More');
    await page.press('Remove');
    await page.press('Remove');
    await page.sees('Webhook was removed');
    assert.deepEqual((await b.storage(['channels'])).channels, []);
    // The browser reports the refused message itself.
    b.problems.splice(0, b.problems.length, ...b.problems.filter(problem => !/status of 410/.test(problem)));
  },
};

const PAGES = { overview: 'Overview', usage: 'Usage', chats: 'Chats', connections: 'Connections', settings: 'Settings' };
const wrong = page => page.evaluate(() => {
  const shown = [...document.querySelectorAll('button, a, input, textarea, [role=button]')].filter(node => node.checkVisibility()), ids = [...document.querySelectorAll('[id]')].map(node => node.id);
  return [
    document.documentElement.scrollWidth > innerWidth && `${document.documentElement.scrollWidth} px wide on ${innerWidth}`,
    ...shown.filter(node => !(node.innerText?.trim() || node.ariaLabel || node.title || node.placeholder || [...node.labels || []].some(label => label.innerText.trim()))).map(node => `no name: ${node.outerHTML.slice(0, 120)}`),
    ...ids.filter((id, at) => ids.indexOf(id) !== at).map(id => `two elements are called ${id}`),
    // The page around it hides what sticks out of a card, so the page's own width says nothing.
    ...[...document.querySelectorAll('main :not(svg, svg *)')].filter(node => node.checkVisibility() && getComputedStyle(node).position === 'static' && getComputedStyle(node.parentNode).overflowX === 'visible').map(node => [node, node.getBoundingClientRect().right - node.parentNode.getBoundingClientRect().right + parseFloat(getComputedStyle(node.parentNode).paddingRight) + Math.min(0, parseFloat(getComputedStyle(node).marginRight))]).filter(([node, by]) => node.offsetWidth && by > 1.5).slice(0, 3).map(([node, by]) => `${node.tagName.toLowerCase()}.${node.className} sticks out by ${Math.round(by)} px`),
    // What slides has to end exactly under the chosen one.
    ...[...document.querySelectorAll('.slider')].filter(node => node.checkVisibility()).map(node => [node, node.parentNode.querySelector('[aria-checked=true], [aria-current]')]).filter(([node, chosen]) => { const here = node.getBoundingClientRect(), there = chosen.getBoundingClientRect(); return ['x', 'y', 'width', 'height'].some(side => Math.abs(here[side] - there[side]) > .6); }).map(([, chosen]) => `the mark is beside "${chosen.innerText || chosen.title}"`),
  ].filter(Boolean);
});

export const pages = {
  name: 'every page fits any width',
  // The first one runs low, so the popup offers the second one, with its long name.
  people: () => [person(1, { name: 'A very long name that belongs to the first account', session: 88, scoped: [['Opus', 44]] }), person(2, { team: true, tier: 'default_raven' }), person(3, { plan: null })],
  async run(b) {
    const { ids } = await saveAccounts(b, ['A label as long as a label may ever get.', 'Another label that is rather long', 'Free']);
    await asked(b, 'accounts.switch', { id: ids[0] });
    const page = await b.framed('dashboard.html');
    for (const [width, height] of [[1440, 900], [900, 700], [360, 740]]) {
      await page.size(width, height);
      for (const [hash, title] of Object.entries(PAGES)) {
        await page.evaluate(hash => { location.hash = hash; }, hash);
        await until(() => page.evaluate(title => [...document.querySelectorAll('h1')].some(node => node.checkVisibility() && node.innerText === title), title), `the page ${title}`);
        await until(async () => !(await wrong(page)).length, `${title} is fine at ${width} px`, 3000).catch(async error => { throw new Error(`${error.message}: ${(await wrong(page)).join('; ')}`); });
      }
    }
    // The side panel shows the same page as the popup, at any width.
    const panel = await b.framed('popup.html');
    await panel.sees('Switch to Another label');
    for (const width of [220, 260, 320, 700]) {
      await panel.size(width, 640);
      for (const name of ['Accounts', 'Chat', 'Settings']) { await panel.press(name); assert.deepEqual(await wrong(panel), [], `${name} at ${width} px`); }
    }
  },
};

export const look = {
  name: 'a setting shows everywhere at once',
  async run(b) {
    await saveAccounts(b, ['One', 'Two']);
    await readings(b);
    const page = await b.page(`${b.root}dashboard.html#settings`), look = own => own.evaluate(() => [document.documentElement.dataset.theme, document.documentElement.dataset.palette, getComputedStyle(document.body).backgroundColor]);
    assert.deepEqual(await look(page), ['dark', 'mono', 'rgb(0, 0, 0)']);
    const popup = await b.popup();
    await page.press('Light');
    await until(async () => (await look(popup))[0] === 'light', 'the open popup follows');
    assert.deepEqual(await look(popup), ['light', 'mono', 'rgb(255, 255, 255)']);
    await popup.close();
    await page.press('Claude');
    await page.goto(`${b.root}dashboard.html#overview`);
    assert.deepEqual((await look(page)).slice(0, 2), ['light', 'claude'], 'and it is there from the start next time');
    await until(() => b.run(async () => await chrome.action.getBadgeText({}) === '20'), 'the button shows the session limit');
    await asked(b, 'settings.patch', { patch: { badge: 'weekly' } });
    await until(() => b.run(async () => await chrome.action.getBadgeText({}) === '10'), 'the button shows the weekly limit');
    await asked(b, 'settings.patch', { patch: { badge: 'off' } });
    await until(() => b.run(async () => await chrome.action.getBadgeText({}) === ''), 'the button shows nothing');
  },
};

export const quick = {
  name: 'shortcuts, the menu, the address bar and notifications',
  // Only these browsers let a test set off the events themselves.
  only: ['chromium', 'brave'],
  people: () => [person(1, { session: 70 }), person(2, { session: 5 }), person(3, { session: 40 })],
  async run(b) {
    const { ids } = await saveAccounts(b, ['One', 'Two', 'Three']);
    await readings(b);
    const fire = (event, ...args) => b.worker.evaluate(([event, args]) => { const [area, name] = event.split('.'); chrome[area][name].dispatch(...args); }, [event, args]);
    const reaches = (number, how) => until(async () => (await b.view()).activeId === ids[number - 1] && await b.live() === `synthetic-session-${number}`, how);
    await fire('commands.onCommand', 'quick-switch-1');
    await reaches(2, 'the account with the most left');
    await fire('commands.onCommand', 'cycle-next-account');
    await reaches(3, 'the next account');
    await fire('commands.onCommand', 'cycle-next-account');
    await reaches(1, 'around to the first one');
    await fire('commands.onCommand', 'cycle-prev-account');
    await reaches(3, 'the previous account');
    // Updating fails for an entry that is not there.
    await b.worker.evaluate(ids => Promise.all(['switch', ...ids.map(id => `switch:${id}`), 'quick-switch-1', 'export-chat', 'open-dashboard', 'panel'].map(id => chrome.contextMenus.update(id, {}))), ids);
    await fire('contextMenus.onClicked', { menuItemId: `switch:${ids[0]}` }, { windowId: 1 });
    await reaches(1, 'the account chosen in the menu');
    await fire('omnibox.onInputEntered', 'thr', 'currentTab');
    await reaches(3, 'the account typed in the address bar');
    const offers = await b.worker.evaluate(() => new Promise(resolve => chrome.omnibox.onInputChanged.dispatch('person', resolve)));
    assert.deepEqual(offers.map(offer => offer.content), ['One'], 'the best match is the default, the others follow');
    await fire('notifications.onClicked', `alert|limit|${ids[2]}|${ids[1]}|session`);
    await reaches(2, 'the account a notification offers');
    await fire('omnibox.onInputEntered', 'nobody', 'currentTab');
    await until(async () => Object.keys(await b.worker.evaluate(() => chrome.notifications.getAll())).some(id => id.startsWith('info|')), 'a problem is told in a notification');
    assert.equal((await b.view()).activeId, ids[1]);
  },
};
