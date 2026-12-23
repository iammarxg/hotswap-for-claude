// Chat exports: the whole pipeline from the popup to the file on disk.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { conversation, full, person, uuid } from '../support/claude.mjs';
import { until, unzip } from '../support/driver.mjs';
import { asked, saveAccounts } from '../support/steps.mjs';

const job = async b => (await b.session(['exportJob'])).exportJob;
const ended = (b, ms) => until(async () => { const found = await job(b); return ['complete', 'incomplete', 'error', 'cancelled'].includes(found?.status) && found; }, 'the export ends', ms);
const staged = b => b.run(() => new Promise((resolve, reject) => {
  const request = indexedDB.open('hotswap-export-staging-v2', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('chunks');
  request.onerror = () => reject(request.error);
  request.onsuccess = () => { const count = request.result.transaction('chunks').objectStore('chunks').count(); count.onsuccess = () => { request.result.close(); resolve(count.result); }; };
}));
const readers = tab => tab.evaluate(() => window.__hotSwapExportV3?.jobs.size ?? 0);
const fileOf = async (b, id) => { const [item] = await b.run(id => chrome.downloads.search({ id }), id); return item; };
const chatTab = async b => { const popup = await b.popup(); await popup.press('Chat'); return popup; };

const KINDS = ['html', 'js', 'css', 'md', 'zip', 'xpi', 'pdf', 'pptx', 'bat', 'sh', 'png', 'jpg', 'webp', 'csv', 'json', 'txt'];
const outputs = new Map(KINDS.map(kind => [`/mnt/user-data/outputs/${kind}/same.${kind}`, { bytes: Buffer.from(`synthetic ${kind}\r\n\u0000\u00ff`) }]));
outputs.set('/mnt/user-data/outputs/large.zip', { bytes: Buffer.from(Array.from({ length: 700000 }, (_, index) => index % 251)) });
outputs.set('/mnt/user-data/outputs/empty.txt', { bytes: Buffer.alloc(0) });
outputs.set('/mnt/user-data/outputs/retry.bin', { bytes: Buffer.from('complete after an answer that was cut off') });
const uploads = new Map([['upload', { bytes: Buffer.from('originalbytes'), name: 'original.png' }], ['/mnt/user-data/uploads/input.pptx', { bytes: Buffer.from('original blob\r\n\u0000') }]]);

const withLongChat = () => {
  const people = [person(1), person(2)], chat = conversation(21, 'A long chat: part 1/2 <draft>');
  const turns = Array.from({ length: 1000 }, (_, index) => `${'the same words again '.repeat(10)}\n${Array.from({ length: 8 }, (_, line) => `sentinel-${index}-${line}`).join('\n')}`);
  const content = full(chat, turns, {
    files: [{ file_uuid: 'upload', file_name: 'original.png', file_kind: 'image', size_bytes: 13 }, { file_uuid: 'uploaded-blob', file_kind: 'blob', path: '/mnt/user-data/uploads/input.pptx', file_name: 'input.pptx', size_bytes: 16 }],
    made: [...outputs.keys(), '/mnt/user-data/outputs/missing.pdf', '/mnt/user-data/outputs/oversized.zip'],
  });
  // An answer that was replaced by another one. It is not on screen.
  content.chat_messages.push({ uuid: uuid(999999), parent_message_uuid: content.chat_messages.at(-2).uuid, sender: 'assistant', content: [{ type: 'text', text: 'ANOTHER BRANCH' }] });
  people[0].chats = [chat];
  people[0].full = { [chat.uuid]: content };
  return people;
};
async function openChat(b, people) {
  for (const [name, file] of [...outputs, ...uploads]) b.site.files.set(name, file);
  const { ids } = await saveAccounts(b, ['One']), tab = await b.page(`https://claude.ai/chat/${people[0].chats[0].uuid}`);
  await tab.front();
  return { ids, tab };
}
const manual = async (b, tab) => {
  const known = await b.run(async () => (await chrome.downloads.search({})).map(item => item.id));
  await tab.evaluate(() => { const link = document.createElement('a'); link.href = '/manual.bin'; link.download = 'manual.bin'; document.body.append(link); link.click(); link.remove(); });
  const item = await until(() => b.run(async known => (await chrome.downloads.search({})).find(item => !known.includes(item.id) && item.state === 'complete' && /manual/.test(item.filename)) || null, known), 'an ordinary download');
  assert.equal(await readFile(item.filename, 'utf8'), 'an ordinary download');
};

export const everything = {
  name: 'a chat of 1,000 messages with all its files',
  people: withLongChat,
  async run(b, { people }) {
    const { tab } = await openChat(b, people);
    b.site.files.set('/mnt/user-data/outputs/oversized.zip', { bytes: Buffer.from('never fetched'), size: 4294967295 });
    b.site.short.add('/mnt/user-data/outputs/retry.bin');
    b.site.slow = true;
    let popup = await chatTab(b);
    await popup.sees('A long chat');
    await popup.press('Export chat');
    await popup.sees('Saving file 1 of 23');
    await popup.close();
    await manual(b, tab);
    await tab.front();
    popup = await chatTab(b);
    await popup.sees('Saving file 1 of 23');
    await popup.close();
    b.site.slow = false;
    const done = await ended(b, 40000), item = await fileOf(b, done.downloadId);
    assert.equal(done.status, 'incomplete', done.error);
    assert.equal(path.basename(path.dirname(item.filename)), 'HotSwap-Claude-Exports');
    assert.match(path.basename(item.filename), /^A long chat- part 1-2 -draft- [\d-]{10} [\d.]{5} INCOMPLETE\.zip$/);
    const files = unzip(await readFile(item.filename)), report = JSON.parse(files.get('export-report.json')), transcript = files.get('transcript.md').toString();
    assert.equal(report.messageCount, 1000);
    for (const line of ['sentinel-0-0', 'sentinel-500-5', 'sentinel-999-7']) { assert.ok(transcript.includes(line)); assert.ok(files.get('transcript.html').includes(line)); }
    assert.ok(!transcript.includes('ANOTHER BRANCH'), 'only the answers on screen are exported');
    const saved = report.files.filter(file => file.status === 'saved');
    assert.equal(saved.length, 21);
    for (const file of saved) assert.deepEqual(files.get(file.localPath), (uploads.get(file.fileUuid) || uploads.get(file.filePath) || outputs.get(file.filePath)).bytes, `${file.filename} is the exact original`);
    assert.deepEqual(report.files.filter(file => file.status === 'failed').map(file => [file.filename, file.error]), [['missing.pdf', 'HTTP_404'], ['oversized.zip', 'ZIP_CAPACITY_EXCEEDED']]);
    assert.ok(!/\]\(attachments\/[^)]*missing/.test(transcript), 'a missing file gets no link');
    assert.equal(b.site.requests.filter(request => request.query.includes('retry.bin')).length, 2, 'an answer that was cut off is asked for again');
    await until(async () => await readers(tab) === 0, 'nothing stays behind in the page');
    await until(async () => await staged(b) === 0, 'temporary data is gone');
    await tab.front();
    popup = await chatTab(b);
    await popup.sees('Saved 1,000 messages and 21 files. 2 files could not be read.');
    await popup.close();
    await manual(b, tab);
  },
};

export const stopping = {
  name: 'cancel, and a switch while one is running',
  people: withLongChat,
  async run(b, { people }) {
    const { tab, ids: [one] } = await openChat(b, people);
    await tab.goto('https://claude.ai/sign-in/2');
    const { id: two } = await asked(b, 'accounts.save', { label: 'Two' });
    await asked(b, 'accounts.switch', { id: one });
    await until(async () => (await tab.text()).includes('Hello, Person 1'), 'the tab shows the first account');
    await tab.goto(`https://claude.ai/chat/${people[0].chats[0].uuid}`);
    b.site.slow = true;
    for (const how of ['button', 'switch']) {
      await tab.front();
      let popup = await chatTab(b);
      await popup.press('Export chat');
      await popup.sees('Saving file 1 of');
      const { runnerTabId } = await job(b);
      if (how === 'button') await popup.press('Cancel');
      else {
        await popup.press('Accounts');
        await popup.press('Switch to Two');
        await popup.sees('An export is still running');
        await popup.press('Stop it and switch');
        await popup.sees('Switched to Two');
      }
      assert.equal((await ended(b)).status, 'cancelled');
      await until(() => b.run(id => chrome.tabs.get(id).then(() => false, () => true), runnerTabId), 'the export tab is closed');
      await until(async () => await staged(b) === 0, 'temporary data is gone');
      if (how === 'button') assert.equal(await readers(tab), 0, 'the page stops reading');
      await popup.close();
    }
    assert.equal((await b.view()).activeId, two);
    assert.deepEqual((await b.run(() => chrome.downloads.search({}))).filter(item => item.filename.endsWith('.zip')), [], 'no archive is made');
    b.site.slow = false;
  },
};

const withShortChat = () => {
  const people = [person(1), person(2)], chat = conversation(31, 'Formats');
  people[0].chats = [chat];
  people[0].full = { [chat.uuid]: full(chat, ['Show me a <table>', '| A | B |\n|---|---|\n| 1 | 2 |\n\n```js\nconst x = 1;\n```', 'Thanks', 'You are welcome.']) };
  return people;
};

export const formats = {
  name: 'Markdown, web page, JSON, plain text and the clipboard',
  people: withShortChat,
  async run(b, { people }) {
    const { tab } = await openChat(b, people), looks = { markdown: ['md', /\| 1 \| 2 \|[\s\S]+const x = 1;/], html: ['html', /<td>2<\/td>[\s\S]+const x = 1;/], json: ['json', /"role": "assistant"/], text: ['txt', /You:\nShow me a <table>/] };
    for (const [format, [ext, expected]] of Object.entries(looks)) {
      await tab.front();
      await asked(b, 'export.start', { format, includeFiles: false });
      const done = await ended(b), item = await fileOf(b, done.downloadId);
      assert.equal(done.status, 'complete', done.error);
      assert.match(path.basename(item.filename), new RegExp(`^Formats .+\\.${ext}$`));
      assert.match(await readFile(item.filename, 'utf8'), expected);
      await until(() => b.run(id => chrome.tabs.get(id).then(() => false, () => true), done.runnerTabId), 'the export tab closes itself');
    }
    await tab.front();
    const copy = await asked(b, 'chat.copy');
    assert.deepEqual([copy.messages, copy.text.includes('const x = 1;')], [4, true]);
    // A page that is no chat.
    await tab.goto('https://claude.ai/new');
    assert.equal((await b.ask('export.start', { format: 'zip' })).code, 'no-chat');
  },
};

// Claude keeps only the rows on screen in the page and reuses them.
const recycled = ({ total, missing = null, known = true }) => `<main data-autoscroll-container="true" style="height:320px;overflow:auto;position:relative"><div data-testid="transcript-list" style="height:${total * 100}px;position:relative"></div></main><script>{
  const scroll = document.querySelector('main'), list = scroll.firstChild;
  const make = (tag, props, ...children) => { const node = Object.assign(document.createElement(tag), props); node.append(...children); return node; };
  const pool = Array.from({ length: 6 }, () => { const content = make('div', { className: 'font-claude-response-body' }), article = make('article', {}, content), row = make('div', {}, article); article.setAttribute('role', 'article'); article.setAttribute('aria-setsize', '${total}'); row.dataset.testid = 'transcript-row'; row.dataset.perfRow = 'assistant'; row.style.position = 'absolute'; list.append(row); return row; });
  const render = () => { const start = Math.floor(scroll.scrollTop / 100); pool.forEach((row, offset) => {
    const index = start + offset, content = row.firstChild.firstChild;
    row.hidden = index >= ${total};
    if (index === ${missing}) { row.remove(); return; }
    if (!row.isConnected) list.append(row);
    if (row.hidden) return;
    row.style.top = index * 100 + 'px';
    if (${known}) { row.dataset.index = index; row.firstChild.setAttribute('aria-posinset', index + 1); }
    content.replaceChildren('turn-' + index + '\\n' + Array.from({ length: 14 }, (_, line) => 'line-' + index + '-' + line).join('\\n'));
    if (index === 12) content.append(make('pre', {}, make('code', { className: 'language-js', textContent: '  const exact = 1;\\n\\n\\n  end();\\n' })));
    if (index === 13) content.append(make('table', {}, make('tr', {}, make('th', { textContent: 'A' }), make('th', { textContent: 'B' })), make('tr', {}, make('td', { textContent: 'x' }), make('td', { textContent: 'y' }))));
  }); };
  let pending;
  scroll.addEventListener('scroll', () => { clearTimeout(pending); pending = setTimeout(render, 70); });
  scroll.scrollTop = 1800;
  render();
}</script>`;

export const fallback = {
  name: 'reads the page itself when Claude does not answer',
  people: withShortChat,
  async run(b, { people }) {
    const chat = people[0].chats[0].uuid, { tab } = await openChat(b, people), top = () => tab.evaluate(() => document.querySelector('main').scrollTop);
    const read = async options => {
      b.site.pages.set(chat, recycled(options));
      await tab.goto(`https://claude.ai/chat/${chat}`);
      await tab.front();
      await asked(b, 'export.start', { format: 'json', includeFiles: false });
    };
    const result = async () => { const done = await ended(b, 40000); assert.ok(done.downloadId, done.error); return { status: done.status, ...JSON.parse(await readFile((await fileOf(b, done.downloadId)).filename, 'utf8')) }; };
    b.site.down = true;
    await read({ total: 60 });
    const whole = await result();
    assert.deepEqual([whole.status, whole.messages.length], ['complete', 60]);
    assert.ok(whole.messages.every((message, index) => message.text.startsWith(`turn-${index}\n`)), 'in the right order, although it starts in the middle');
    assert.ok(whole.messages[12].text.includes('  const exact = 1;\n\n\n  end();\n'), 'code keeps its spaces and empty lines');
    assert.ok(whole.messages[13].text.includes('| A | B |\n| --- | --- |\n| x | y |'), 'tables stay tables');
    assert.equal(await top(), 1800, 'the page is back where it was');
    await read({ total: 36, missing: 31 });
    const gap = await result();
    assert.deepEqual([gap.status, gap.complete, gap.messages.length], ['incomplete', false, 35]);
    await read({ total: 5, known: false });
    const unknown = await result();
    assert.equal(unknown.status, 'incomplete', 'rows without a number cannot be checked');
    assert.ok(unknown.messages.length >= 5);
    await read({ total: 60 });
    await until(async () => { const at = await top(); return at > 0 && at < 1800; }, 'the page is being read');
    await asked(b, 'export.cancel');
    assert.equal((await ended(b)).status, 'cancelled');
    await until(async () => await top() === 1800, 'the page is back where it was after a cancel');
  },
};
