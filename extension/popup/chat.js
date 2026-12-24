// Chat tab: export the open conversation, or hand it off to another account.
import { wish } from '../background/consent.js';
import { sortAccounts, canSwitchTo } from '../core/accounts.js';
import { ago, percent, plural } from '../core/format.js';
import { parseMarkdown, toNodes } from '../core/markdown.js';
import { roomOf } from '../core/limits.js';
import { PRESETS } from '../core/prompts.js';
import { originPattern, providerOf, usable } from '../core/providers.js';
import { titleName } from '../export/data.js';
import { chatIdOf, isRunning } from '../export/status.js';
import { decide, save } from '../ui/actions.js';
import { busy, choice, select, toggle } from '../ui/controls.js';
import { appear, copyText, fill, h, icon, progress as moveBar, saveFile, show, text } from '../ui/dom.js';
import { menu, oops, toast } from '../ui/overlay.js';
import { empty, iconButton, progressBar } from '../ui/parts.js';
import { call } from '../ui/rpc.js';
import { state } from '../ui/state.js';

const FORMATS = [
  { value: 'zip', label: 'ZIP with everything', note: 'Web page, Markdown and the original files' },
  { value: 'markdown', label: 'Markdown', note: 'One .md file' },
  { value: 'html', label: 'Web page', note: 'Opens in any browser, ready to print' },
  { value: 'json', label: 'JSON', note: 'For scripts and other tools' },
  { value: 'text', label: 'Plain text' },
];
const dashboard = page => call('app.dashboard', { page }).catch(oops);
const titleOf = tab => (tab?.title || '').replace(/\s*[-–|]\s*Claude\s*$/, '').trim();

// ---- Export --------------------------------------------------------------

function exportPart() {
  const format = select({ label: 'Format', options: FORMATS, value: state.settings.exportFormat, onchange: value => { save({ exportFormat: value }); paint(); } });
  const files = toggle({ label: 'Include files', hint: 'Uploads and files Claude made', value: state.settings.exportFiles, onchange: value => save({ exportFiles: value }) });
  const start = h('button', { type: 'button', class: 'primary', onclick: () => busy(start, () => call('export.start', { format: format.value, includeFiles: state.settings.exportFiles }).catch(oops)) }, icon('download'), 'Export chat');
  const copy = iconButton('copy', 'Copy the chat as Markdown', () => busy(copy, async () => {
    try { const chat = await call('chat.copy'); toast(await copyText(chat.text) ? `Copied ${plural(chat.messages, 'message')}` : 'The browser did not allow copying.', {}); } catch (error) { oops(error); }
  }));
  copy.classList.remove('ghost');
  const buttons = h('div', { class: 'actions' }, start, copy);
  const label = h('p', { class: 'small clip' }), bar = progressBar(), stop = h('button', { type: 'button', class: 'compact', onclick: () => busy(stop, () => call('export.cancel').catch(oops)) }, 'Cancel');
  const progress = h('div', { class: 'job' }, h('div', { class: 'spread' }, label, stop), bar);
  const outcome = h('p', { class: 'small grow' }), reveal = h('button', { type: 'button', class: 'compact', onclick: () => call('export.show').catch(oops) }, icon('folder'), 'Show file');
  const result = h('div', { class: 'spread' }, outcome, reveal);
  const node = h('div', { class: 'panel block' }, h('label', { class: 'field', htmlFor: format.node.id }, 'Format', format.node), files.node, buttons, progress, result, h('p', { class: 'hint' }, 'Exports go to your downloads folder. They are not encrypted.'));

  function paint() {
    const { exportJob: job, lastExport: last, settings } = state, running = isRunning(job);
    format.set(settings.exportFormat);
    files.set(settings.exportFiles);
    show(files.node, format.value === 'zip');
    show(buttons, !running);
    show(progress, running);
    if (running) {
      const { text: step, done, total } = job.progress || {};
      text(label, job.status === 'cancelling' ? 'Stopping' : step || 'Starting');
      moveBar(bar, done || 0, total);
      stop.disabled = job.status === 'cancelling';
    }
    const ended = job && !running && job.status !== 'cancelled' ? job : null, { info } = ended || {}, saved = ended && ended.status !== 'error';
    const count = info && [plural(info.messages, 'message'), info.filesSaved && plural(info.filesSaved, 'file')].filter(Boolean).join(' and ');
    text(outcome, saved ? ended.status === 'complete' ? `Saved ${count}.` : info.filesFailed ? `Saved ${count}. ${plural(info.filesFailed, 'file')} could not be read.` : `Saved ${count}, but part of the chat could not be read.` : ended ? ended.error : last ? `Last export: ${last.title || 'a chat'}, ${ago(last.at)}` : '');
    outcome.className = `small grow ${ended && !saved ? 'error-text' : 'muted'}`;
    show(result, !running && outcome.textContent);
    show(reveal, last?.downloadId != null && (saved || !ended));
  }
  return { node, paint };
}

// ---- Handing over --------------------------------------------------------

function handoffPart(redo) {
  const preset = select({ label: 'What to write', options: [], value: state.settings.handoffPreset, onchange: value => save({ handoffPreset: value }) });
  const writer = select({ label: 'Written by', options: [], value: state.settings.handoffConnection || '', onchange: value => { save({ handoffConnection: value || null }); paint(); } });
  const files = toggle({ label: 'Include text from files', value: state.settings.handoffFiles, onchange: value => save({ handoffFiles: value }) });
  const where = h('p', { class: 'hint' }), connect = h('button', { type: 'button', class: 'link', onclick: () => dashboard('connections') }, 'Connect an AI service');
  const begin = () => call('handoff.start', { preset: preset.value, connection: writer.value || null, includeFiles: state.settings.handoffFiles }).catch(oops);
  const verb = h('span'), start = h('button', { type: 'button', class: 'primary', onclick: () => busy(start, begin) }, icon('spark'), verb);
  const presetField = h('label', { class: 'field', htmlFor: preset.node.id }, 'What to write', preset.node);
  const form = h('div', { class: 'panel block' }, h('p', { class: 'muted small' }, 'Takes this chat along to another account, or to a fresh chat in this one.'), h('label', { class: 'field', htmlFor: writer.node.id }, 'Written by', writer.node), presetField, files.node, h('div', { class: 'actions' }, start), where, connect);

  const heading = h('h2', { class: 'clip' }), note = h('p', { class: 'muted small' }), wait = h('span', { class: 'spinner' });
  const body = h('div', { class: 'prose' }), output = h('div', { class: 'output', tabIndex: 0, role: 'region', ariaLabel: 'The written text' }, body), problem = h('p', { class: 'error-text' });
  const copy = h('button', { type: 'button', onclick: async () => { toast(await copyText(state.handoff.text) ? 'Copied' : 'The browser did not allow copying.'); } }, icon('copy'), 'Copy');
  const keep = iconButton('download', 'Save as a Markdown file', () => saveFile(`${titleName(`${titleName(state.handoff.title)} - ${state.handoff.presetName}`, 130)}.md`, 'text/markdown', state.handoff.text));
  keep.classList.remove('ghost');
  const move = h('button', { type: 'button', class: 'primary', onclick: () => menu(move, places(), { label: 'Continue in' }) }, icon('go'), 'Continue in…');
  const stop = h('button', { type: 'button', onclick: () => call('handoff.stop').catch(oops) }, icon('stop'), 'Stop'), again = h('button', { type: 'button', onclick: () => call('handoff.clear').catch(oops) }, 'Start over');
  const allow = h('button', { type: 'button', class: 'primary', onclick: async () => {
    const connection = usable(state.connections).find(item => item.id === state.handoff?.connection?.id);
    if (connection && await chrome.permissions.request(wish(originPattern(connection.base), 'chat'))) begin();
  } }, 'Allow access');
  const ready = h('div', { class: 'actions' }, move, copy, keep);
  const job = h('div', { class: 'panel block' }, h('div', { class: 'spread' }, h('div', { class: 'grow' }, heading, note), wait), output, problem, ready, h('div', { class: 'actions' }, allow, stop, again));
  let painted = '', shownId = null;

  // The new chat gets the text in its message box. Sending it stays a decision.
  async function carry(id) {
    const { text: content } = state.handoff;
    try {
      const result = await decide(answers => call('handoff.continue', { id, text: content, ...answers }), 'continue');
      if (!result) return;
      if (result.inserted) toast('It is in the message box. Read it, then press send.');
      else toast(await copyText(content) ? 'Copied. Paste it into the message box.' : 'Open HotSwap again and press Copy to paste it yourself.');
    } catch (error) { oops(error); }
  }
  function places() {
    const { accounts = [], activeId } = state.view || {}, now = Date.now(), others = sortAccounts(accounts.filter(account => account.id !== activeId && canSwitchTo(account)), 'room', now);
    return [{ label: 'New chat in this account', icon: 'plus', run: () => carry(null) }, ...(others.length ? [null] : []), ...others.slice(0, 12).map(account => ({ label: account.label, icon: 'swap', note: roomOf(account.usage, now) ? `${percent(roomOf(account.usage, now).room)} left` : account.plan?.name, run: () => carry(account.id) }))];
  }

  function paint() {
    const { handoff, settings } = state, connections = usable(state.connections), writing = handoff?.status === 'reading' || handoff?.status === 'writing';
    show(form, !handoff);
    show(job, handoff);
    if (!handoff) {
      preset.options([...PRESETS.map(item => ({ value: item.id, label: item.name, note: item.note })), ...settings.customPrompts.map(item => ({ value: item.id, label: item.name, note: 'Your own instructions' }))]);
      preset.set(settings.handoffPreset);
      writer.options([...connections.map(item => ({ value: item.id, label: item.name, note: item.model })), { value: '', label: 'No AI', note: 'The chat itself, shortened to its latest part' }]);
      writer.set(connections.some(item => item.id === settings.handoffConnection) ? settings.handoffConnection : '');
      files.set(settings.handoffFiles);
      const connection = connections.find(item => item.id === writer.value), provider = providerOf(connection?.provider);
      text(verb, connection ? 'Write it' : 'Prepare it');
      show(presetField, connection);
      show(files.node, connection);
      text(where, !connection ? 'Nothing leaves this browser.' : provider?.local ? `The chat goes to ${connection.name} on this computer and nowhere else.` : `The chat goes from this browser straight to ${connection.name}. HotSwap has no server of its own.`);
      show(connect, !connections.length);
      return;
    }
    const done = handoff.status === 'done', failed = handoff.status === 'error';
    text(heading, handoff.title || 'Claude chat');
    text(note, handoff.status === 'reading' ? 'Reading the chat' : writing ? `${handoff.connection.name} is writing` : [handoff.presetName, handoff.connection?.name || 'without AI', handoff.cut && 'stopped at the length limit', handoff.omitted > 0 && `${plural(handoff.omitted, 'older message')} left out`].filter(Boolean).join(' · '));
    show(wait, writing);
    if (painted !== handoff.text || shownId !== handoff.id) {
      const follow = output.scrollHeight - output.scrollTop - output.clientHeight < 40;
      painted = handoff.text;
      shownId = handoff.id;
      fill(body, toNodes(parseMarkdown(painted || ''), document));
      if (writing && follow) output.scrollTop = output.scrollHeight;
    }
    show(output, painted);
    text(problem, failed ? handoff.error : '');
    show(problem, failed);
    show(ready, done);
    show(stop, writing);
    show(again, !writing);
    show(allow, failed && handoff.code === 'permission');
  }
  return { node: h('div', { class: 'stack' }, form, job), paint };
}

// ---- The tab -------------------------------------------------------------

export function build(root) {
  let tab = null, known = false, before = null;
  const title = h('h1', { class: 'clip grow' }), parts = { export: exportPart(), handoff: handoffPart() };
  let mode = localStorage.getItem('hotswap-chat') === 'handoff' ? 'handoff' : 'export';
  const modes = choice({ label: 'What to do', options: [{ value: 'export', label: 'Export' }, { value: 'handoff', label: 'Hand off' }], value: mode, onchange: value => { mode = value; localStorage.setItem('hotswap-chat', mode); paint(); } });
  modes.node.classList.add('fill');
  const nothing = empty('chat', 'No chat is open', 'Open a conversation on claude.ai to export it, copy it or hand it off.',
    h('button', { type: 'button', class: 'primary', onclick: () => chrome.tabs.create({ url: 'https://claude.ai/recents' }) }, 'Open Claude'), h('button', { type: 'button', onclick: () => dashboard('chats') }, icon('search'), 'Find a chat'));
  const head = h('div', { class: 'about' }, icon('chat'), title);
  fill(root, head, modes.node, nothing, parts.export.node, parts.handoff.node);

  function paint() {
    const chat = !!chatIdOf(tab?.url), working = isRunning(state.exportJob), written = !!state.handoff;
    text(title, titleOf(tab) || 'This chat');
    show(head, chat);
    // A running job stays reachable after its chat was left.
    show(modes.node, chat || working || written);
    const use = chat || (mode === 'export' ? working : written) ? mode : working ? 'export' : written ? 'handoff' : null;
    modes.set(use || mode);
    show(nothing, known && !use);
    for (const [name, part] of Object.entries(parts)) { show(part.node, use === name); if (use === name) part.paint(); }
    if (use && before && use !== before) appear(parts[use].node, use === 'export' ? -28 : 28);
    before = use;
  }
  async function look() { [tab] = await chrome.tabs.query({ active: true, currentWindow: true }); known = true; paint(); }
  // The side panel stays open while people move between tabs.
  chrome.tabs.onActivated.addListener(look);
  chrome.tabs.onUpdated.addListener((id, change) => { if (id === tab?.id && (change.url || change.title)) look(); });
  look();
  return { paint };
}
