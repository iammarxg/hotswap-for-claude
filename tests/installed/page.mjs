// What HotSwap may show inside claude.ai itself, once a person turns it on.
import assert from 'node:assert/strict';
import { person } from '../support/claude.mjs';
import { pause, until } from '../support/driver.mjs';
import { readings, saveAccounts } from '../support/steps.mjs';

const pill = tab => tab.evaluate(() => {
  const all = document.querySelectorAll('hotswap-pill'), [node] = all;
  if (!node || node.hidden) return null;
  const { x, y, width, height } = node.getBoundingClientRect();
  return { count: all.length, closed: node.shadowRoot === null, text: node.innerText, x, y, width, height, right: innerWidth - x - width, bottom: innerHeight - y - height };
});

export const usage = {
  name: 'the usage pill',
  people: () => [person(1), person(2, { session: 64 })],
  async run(b) {
    const { tab, ids: [one, two] } = await saveAccounts(b, ['One', 'Two']);
    await readings(b);
    assert.equal(await pill(tab), null, 'nothing is added to the page by itself');
    const page = await b.page(`${b.root}dashboard.html#settings`);
    await page.press('Usage inside Claude');
    await tab.front();
    const at = await until(() => pill(tab), 'the pill appears');
    assert.deepEqual([at.count, at.closed, at.text.trim(), Math.round(at.right)], [1, true, '', 16], 'the page cannot look inside');
    // A click made by the page is not a person's.
    await tab.evaluate(() => { document.querySelector('hotswap-pill').click(); });
    // Open it, choose the other account with the keyboard.
    await pause(500);
    await tab.click(at.x + 20, at.y + at.height / 2);
    await pause(400);
    await tab.key('Tab');
    await tab.key('Enter');
    await until(async () => (await b.view()).activeId === one, 'the other account is active');
    await until(async () => (await tab.text()).includes('Hello, Person 1') && await pill(tab), 'the page follows, with the pill');
    assert.equal(await b.live(), 'synthetic-session-1');
    assert.equal((await b.view()).accounts.find(account => account.id === two).status, 'ok');
    await page.front();
    await page.press('Usage inside Claude');
    await until(async () => await pill(tab) === null, 'the pill leaves right away');
    await tab.goto('https://claude.ai/new');
    await pause(400);
    assert.equal(await pill(tab), null, 'and stays away');
  },
};
