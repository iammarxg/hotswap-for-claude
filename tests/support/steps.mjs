// Things several installed-browser cases have to do first.
import assert from 'node:assert/strict';
import { until } from './driver.mjs';

export async function asked(browser, cmd, args) {
  const reply = await browser.ask(cmd, args);
  assert.equal(reply?.ok, true, `${cmd}: ${reply?.error}`);
  return reply.data;
}

// Signs in to accounts 1 to n on the site, one after the other, and saves each.
// The last one stays signed in. Returns the Claude tab and the saved ids.
export async function saveAccounts(browser, labels) {
  const tab = await browser.signIn(1), ids = [];
  for (const [index, label] of labels.entries()) {
    if (index) await tab.goto(`https://claude.ai/sign-in/${index + 1}`);
    ids.push((await asked(browser, 'accounts.save', { label })).id);
  }
  await until(async () => { const view = await browser.view(); return view?.accounts.length === labels.length && view.activeId === ids.at(-1); }, 'all accounts are saved');
  return { tab, ids };
}

export const readings = browser => until(async () => (await browser.view()).accounts.every(account => account.usage), 'usage of every account');

// The browser's own claude.ai cookies, without what changes by itself.
export const jar = browser => browser.run(async () => (await chrome.cookies.getAll({ domain: 'claude.ai' }))
  .map(({ storeId, firstPartyDomain, partitionKey, expirationDate, ...cookie }) => ({ ...cookie, expires: Math.round(expirationDate) }))
  .sort((a, b) => a.name < b.name ? -1 : 1));

// Picks a file in an open page the way the file dialog would.
export const pick = (page, content, name = 'backup.json') => page.evaluate((text, name) => {
  const input = document.querySelector('input[type=file]'), transfer = new window.DataTransfer();
  transfer.items.add(new window.File([text], name, { type: 'application/json' }));
  input.files = transfer.files;
  input.dispatchEvent(new window.Event('change'));
}, content, name);
