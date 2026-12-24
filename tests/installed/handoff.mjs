// Taking a chat along to another account, with and without an AI service.
import assert from 'node:assert/strict';
import { conversation, full, person } from '../support/claude.mjs';
import { until } from '../support/driver.mjs';
import { startModel } from '../support/model.mjs';
import { asked, saveAccounts } from '../support/steps.mjs';

const KEY = 'synthetic-service-key';
const people = () => {
  const list = [person(1), person(2)], chat = conversation(41, 'Trip plan');
  list[0].chats = [chat];
  list[0].full = { [chat.uuid]: full(chat, ['Where should we go?', 'To the coast, by train.', 'Book it for May.', 'May it is.']) };
  return list;
};
async function openChat(b, list) {
  const { tab, ids } = await saveAccounts(b, ['One', 'Two']);
  await asked(b, 'accounts.switch', { id: ids[0] });
  await until(async () => (await tab.text()).includes('Hello, Person 1'), 'the tab shows the first account');
  await tab.goto(`https://claude.ai/chat/${list[0].chats[0].uuid}`);
  await tab.front();
  return { tab, ids };
}
const start = async b => { const popup = await b.popup(); await popup.press('Chat'); await popup.press('Hand off'); return popup; };
const box = tab => tab.evaluate(() => document.querySelector('[data-testid="file-thumbnail"]')?.dataset.text || document.querySelector('[data-testid="chat-input"]')?.textContent || '');
const sent = b => b.site.requests.filter(request => /completion$/.test(request.path));

export const offline = {
  name: 'without AI into another account',
  people,
  async run(b, { people: list }) {
    const { tab, ids: [, two] } = await openChat(b, list), popup = await start(b);
    await popup.sees('Nothing leaves this browser.');
    await popup.press('Prepare it');
    await popup.sees('without AI');
    await popup.sees('To the coast, by train.');
    await popup.press('Continue in…');
    await popup.press('Two');
    await popup.sees('It is in the message box');
    await until(async () => (await tab.text()).includes('Hello, Person 2'), 'the other account is shown');
    assert.equal(new URL(await tab.url()).pathname, '/new');
    assert.match(await box(tab), /Trip plan[\s\S]+Book it for May\./);
    assert.equal((await b.view()).activeId, two);
    assert.deepEqual(sent(b), [], 'sending stays a decision');
    assert.deepEqual(b.site.outside.filter(call => call.origin?.includes('-extension://')), []);
    await popup.close();
  },
};

export const local = {
  name: 'written by a server on this computer',
  people,
  options: () => ({ access: ['http://127.0.0.1/*'] }),
  async run(b, { people: list, kind }) {
    const model = await startModel();
    // Firefox keeps a list of the kinds of data an extension may send.
    const may = async kinds => { if (kind === 'firefox') assert.deepEqual((await b.run(async () => (await chrome.permissions.getAll()).data_collection)).filter(item => item !== 'none').sort(), kinds); };
    try {
      await may([]);
      const page = await b.page(`${b.root}dashboard.html#connections`);
      await page.press('Another server');
      await page.fill('Name', 'My server');
      await page.fill('Address', model.address);
      await page.fill('API key', KEY);
      await page.tap('Connect');
      await page.sees('My server is connected and uses tiny-chat');
      await may(['personalCommunications', 'websiteContent']);
      assert.ok(!JSON.stringify(await b.run(() => chrome.storage.local.get(null))).includes(KEY), 'the key is only in the vault');
      const { tab } = await openChat(b, list);
      let popup = await start(b);
      await popup.sees('straight to My server');
      model.hold = true;
      await popup.press('Write it');
      await popup.sees('My server is writing');
      await popup.press('Stop');
      await popup.sees('Takes this chat along');
      await until(() => model.open === 0, 'the request is ended');
      model.hold = false;
      await popup.press('Write it');
      // It goes on without the popup.
      await popup.close();
      popup = await start(b);
      await popup.sees('to the coast');
      await popup.press('Continue in…');
      await popup.press('New chat in this account');
      await popup.sees('It is in the message box');
      assert.ok((await box(tab)).includes(model.reply));
      const call = model.requests.at(-1);
      assert.match(JSON.stringify(call.body.messages), /To the coast, by train\./);
      assert.deepEqual([call.headers.authorization, call.headers.cookie, call.headers.origin], [`Bearer ${KEY}`, undefined, undefined], 'only the key goes along');
      assert.deepEqual(sent(b), []);
      await popup.close();
      const { connections: [{ id }] } = await b.storage(['connections']);
      await asked(b, 'ai.disconnect', { id });
      await may([]);
    } finally { await model.close(); }
  },
};

export const gemini = {
  name: 'written by Gemini',
  people,
  async run(b, { people: list, kind }) {
    const host = 'generativelanguage.googleapis.com';
    b.site.others.set(host, ({ path }) => /\/models\?|\/models$/.test(path)
      ? { json: { models: [{ name: 'models/gemini-3.5-flash-lite', displayName: 'Gemini 3.5 Flash-Lite', supportedGenerationMethods: ['generateContent'], inputTokenLimit: 1048576, outputTokenLimit: 65536 }] } }
      : { text: `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Handoff from Gemini.' }] }, finishReason: 'STOP' }] })}\n\n`, headers: { 'content-type': 'text/event-stream' } });
    const page = await b.page(`${b.root}dashboard.html#connections`);
    await page.press('Google Gemini');
    await page.fill('API key', KEY);
    await page.tap('Connect');
    await page.sees('is connected and uses gemini-3.5-flash-lite');
    const { tab } = await openChat(b, list);
    // Firefox: somebody took the permission back, or connected before 2.0.1 asked for it.
    if (kind === 'firefox') await b.run(() => chrome.permissions.remove({ data_collection: ['websiteContent', 'personalCommunications'] }));
    const popup = await start(b);
    await popup.press('Write it');
    if (kind === 'firefox') {
      await popup.sees('HotSwap needs your permission to reach this service.');
      assert.ok(!b.site.outside.some(call => call.host === host && call.method === 'POST'), 'no chat went out');
      // Firefox only asks after a real click, and a test can only give one to a page in a tab.
      const page = await b.page(`${b.root}popup.html`);
      await page.tap('Allow access');
      await until(() => b.run(() => chrome.permissions.contains({ data_collection: ['websiteContent', 'personalCommunications'] })), 'Firefox has the permission');
      await page.close();
      await tab.front();
      await popup.press('Start over');
      await popup.press('Write it');
    }
    await popup.sees('Handoff from Gemini.');
    await popup.close();
    const calls = b.site.outside.filter(call => call.host === host);
    assert.deepEqual([...new Set(calls.map(call => call.method))], ['GET', 'POST'], 'the list of models, then the handoff');
    for (const call of calls) assert.deepEqual([call.headers['x-goog-api-key'], call.path.includes(KEY), call.headers.cookie], [KEY, false, undefined], 'the key is a header, never part of an address');
  },
};
