// Services outside HotSwap: AI services that write handoffs, and channels that
// carry alerts to a phone or a chat. Keys go to the worker once and never come
// back to a page.
import { wish } from '../background/consent.js';
import { ALERT_KINDS, CHANNELS, channelOf, channelPattern, cleanChannel } from '../core/channels.js';
import { ago, compact } from '../core/format.js';
import { cleanBase, originPattern, providerOf, PROVIDERS, usable } from '../core/providers.js';
import { save } from '../ui/actions.js';
import { busy } from '../ui/controls.js';
import { fill, h, icon, keyed, show, text } from '../ui/dom.js';
import { ask, askText, dialog, menu, oops, toast } from '../ui/overlay.js';
import { iconButton } from '../ui/parts.js';
import { call } from '../ui/rpc.js';
import { state } from '../ui/state.js';

const KIND_NAMES = { limit: 'Used up', threshold: 'Getting low', reset: 'Ready again', signin: 'Needs a sign-in' };
const outside = (label, href) => h('a', { href, target: '_blank', rel: 'noreferrer' }, label);

// One dialog for every service. The browser only shows its permission question
// right after a click, so that comes before anything that takes time.
function setUp({ title, intro, name, kind, fields, action, pattern, run }) {
  return dialog(close => {
    const problem = h('p', { class: 'error-text', role: 'alert' }), button = h('button', { type: 'submit', class: 'primary' }, action);
    const inputs = fields.map(({ key, label, hint, link, suggest, secret, optional, ...props }, index) => {
      const input = h('input', { type: secret ? 'password' : 'text', id: `setup-${key}`, autocomplete: 'off', spellcheck: false, required: !optional, maxLength: 2000, autofocus: index === 0, ...props });
      const side = link ? outside(link.label, link.href) : suggest ? h('button', { type: 'button', class: 'link', onclick: () => { input.value = suggest(); input.focus(); } }, 'Suggest one') : null;
      return { key, input, node: h('div', { class: 'field' }, h('div', { class: 'spread' }, h('label', { htmlFor: input.id }, label, optional && h('span', { class: 'muted' }, ' (optional)')), side), input, hint && h('span', { class: 'hint' }, hint)) };
    });
    const send = event => {
      event.preventDefault();
      text(problem, '');
      const values = Object.fromEntries(inputs.map(({ key, input }) => [key, input.value.trim()]));
      let asked;
      try { asked = chrome.permissions.request(wish(pattern(values), kind)); } catch (error) { text(problem, error.message); return; }
      busy(button, async () => {
        try {
          if (!await asked) throw new Error(`Without that permission, HotSwap cannot reach ${name}.`);
          close(await run(values));
        } catch (error) { text(problem, error.message); }
      });
    };
    return h('form', { class: 'stack', onsubmit: send }, h('h2', {}, title), [].concat(intro).filter(Boolean).map(line => h('p', { class: 'muted small' }, line)), inputs.map(item => item.node), problem, h('div', { class: 'actions' }, button, h('button', { type: 'button', class: 'ghost', onclick: () => close() }, 'Cancel')));
  }, { label: title });
}

// ---- AI services ----------------------------------------------------------

const loaded = new Map();

async function addService(provider) {
  const { local, custom, name } = provider, address = values => cleanBase(custom || local ? values.base : provider.base);
  const result = await setUp({
    title: custom ? 'Connect another service' : `Connect ${name}`, name: custom ? 'this address' : name, kind: 'chat', action: 'Connect',
    intro: [
      custom ? 'Any service or server that speaks the OpenAI format works, for example vLLM, LiteLLM or a company gateway.' : local ? `Start ${name} on this computer first. Chats you hand off then never leave it.` : `Your key is stored encrypted in this browser. A chat goes straight from here to ${name}, and only when you ask for a handoff.`,
      provider.id === 'claude' && 'HotSwap uses Claude Opus 5.6 unless you choose another model. Anthropic keeps requests to it for 30 days. If it declines a request, the API answers with another Claude model.',
    ],
    fields: [
      custom && { key: 'name', label: 'Name', placeholder: 'My server', maxLength: 40, optional: true },
      (custom || local) && { key: 'base', label: 'Address', value: provider.base, placeholder: 'https://example.com/v1', hint: local && `Only change it if ${name} uses another port.` },
      !local && { key: 'key', label: 'API key', secret: true, optional: custom, link: provider.keys && { label: 'Get a key', href: provider.keys } },
      custom && { key: 'model', label: 'Model', optional: true, hint: 'Needed if the service has no list of models.' },
    ].filter(Boolean),
    pattern: values => originPattern(address(values)),
    run: values => call('ai.connect', { provider: provider.id, ...values }),
  });
  if (!result) return;
  loaded.set(result.connection.id, result.models);
  toast(`${result.connection.name} is connected and uses ${result.connection.model}`);
}

const size = tokens => tokens ? `${compact(tokens)} tokens` : '';

// Some services offer hundreds of models, so this is a searchable list.
const chooseModel = connection => dialog(close => {
  const list = h('ul', { class: 'models' }), problem = h('p', { class: 'error-text' }), wait = h('div', { class: 'row muted small' }, h('span', { class: 'spinner' }), `Asking ${connection.name}`);
  const input = h('input', { type: 'search', placeholder: 'Find or type a model', ariaLabel: 'Find a model', autocomplete: 'off', spellcheck: false, autofocus: true, oninput: () => paint() });
  let models = loaded.get(connection.id) || null;
  const pick = async model => {
    close();
    if (model === connection.model) return;
    try { await call('ai.update', { id: connection.id, model }); toast(`${connection.name} now uses ${model}`); } catch (error) { oops(error); }
  };
  const row = ({ id, name, input: tokens }, own) => h('li', {}, h('button', { type: 'button', class: id === connection.model ? 'on' : '', onclick: () => pick(id) }, h('span', { class: 'grow' }, h('span', { class: 'clip' }, own ? `Use "${id}"` : id), (name || tokens) && h('span', { class: 'note' }, [name, size(tokens)].filter(Boolean).join(' · '))), id === connection.model && icon('check')));
  function paint() {
    const words = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean), found = (models || []).filter(({ id, name }) => words.every(word => `${id} ${name || ''}`.toLowerCase().includes(word))), typed = input.value.trim();
    show(wait, !models && !problem.textContent);
    fill(list, found.slice(0, 200).map(item => row(item)), typed.length > 2 && !/\s/.test(typed) && !(models || []).some(item => item.id === typed) && row({ id: typed }, true));
  }
  if (!models) call('ai.models', { id: connection.id }).then(result => { models = result; loaded.set(connection.id, result); }, error => { text(problem, error.message); }).finally(paint);
  paint();
  return h('div', { class: 'stack' }, h('h2', {}, `Model for ${connection.name}`), h('div', { class: 'search' }, icon('search'), input), wait, problem, list, h('div', { class: 'actions' }, h('button', { type: 'button', class: 'ghost', onclick: () => close() }, 'Close')));
}, { label: 'Choose a model' });

async function rename(item, cmd) {
  const name = await askText({ title: 'Rename', label: 'Name', value: item.name });
  if (name && name !== item.name) await call(cmd, { id: item.id, name }).catch(oops);
}

async function remove(item, cmd, body) {
  if (await ask({ title: `Remove ${item.name}?`, body, actions: [{ id: 'yes', label: 'Remove', kind: 'danger' }] })) await call(cmd, { id: item.id }).then(() => { toast(`${item.name} was removed`); }, oops);
}

const painters = new WeakMap();

function serviceRow() {
  const name = h('strong', { class: 'clip' }), badge = h('span', { class: 'badge ok' }, 'Default'), sub = h('p', { class: 'muted small clip' }), model = h('span', { class: 'clip' });
  let item = null;
  const change = h('button', { type: 'button', class: 'compact model', title: 'Change the model', onclick: () => chooseModel(item) }, model, icon('down'));
  const more = iconButton('more', 'More', () => menu(more, [
    state.settings.handoffConnection !== item.id && { label: 'Use it by default', icon: 'check', run: () => save({ handoffConnection: item.id }) },
    { label: 'Change the model', icon: 'spark', run: () => chooseModel(item) },
    { label: 'Rename', icon: 'edit', run: () => rename(item, 'ai.update') },
    null,
    { label: 'Remove', icon: 'remove', danger: true, run: () => remove(item, 'ai.disconnect', 'Its key is deleted from this browser. You can connect it again at any time.') },
  ].filter(entry => entry !== false)));
  const node = h('li', { class: 'service' }, h('span', { class: 'avatar' }, icon('spark')), h('div', { class: 'grow' }, h('div', { class: 'row tight' }, name, badge), sub), change, more);
  painters.set(node, next => {
    item = next;
    const provider = providerOf(item.provider);
    text(name, item.name);
    text(sub, [item.name !== provider.name && !provider.custom && provider.name, (provider.custom || provider.local) && new URL(item.base).host, item.lastUsedAt ? `Used ${ago(item.lastUsedAt)}` : 'Not used yet'].filter(Boolean).join(' · '));
    text(model, item.model);
    change.ariaLabel = `Model: ${item.model}. Change it`;
    show(badge, state.connections.length > 1 && state.settings.handoffConnection === item.id);
  });
  return node;
}

// ---- Alert channels -------------------------------------------------------

// About 100 bits: whoever knows the topic can read the alerts.
const topic = () => `hotswap-${[...crypto.getRandomValues(new Uint8Array(20))].map(byte => 'abcdefghjkmnpqrstuvwxyz23456789'[byte % 31]).join('')}`;

async function addChannel(channel) {
  const added = await setUp({
    title: `Send alerts to ${channel.id === 'webhook' ? 'a webhook' : channel.name}`, name: channel.name, kind: 'alert', action: 'Connect and send a test', intro: channel.intro,
    fields: [{ key: 'name', label: 'Name', placeholder: channel.name, maxLength: 40, optional: true, autofocus: false }, ...channel.fields.map(({ key, label, placeholder, optional, hint }, index) => ({ key, label, placeholder, optional, hint, autofocus: index === 0, secret: key === 'token', suggest: key === 'topic' && topic, link: index === 0 && channel.help && key !== 'topic' && { label: 'How to get it', href: channel.help } }))].sort((a, b) => (a.key === 'name') - (b.key === 'name')),
    pattern: values => channelPattern(channel.id, cleanChannel(channel.id, values)),
    run: ({ name, ...values }) => call('channels.add', { type: channel.id, name, values }),
  });
  if (added) toast(`${added.name} is connected. A test message is on its way.`);
}

function channelRow() {
  const name = h('strong', { class: 'clip' }), sub = h('p', { class: 'muted small clip' }), problem = h('p', { class: 'error-text' });
  let item = null;
  const kinds = [...ALERT_KINDS].sort((a, b) => Object.keys(KIND_NAMES).indexOf(a) - Object.keys(KIND_NAMES).indexOf(b)).map(kind => {
    const chip = h('button', { type: 'button', class: 'chip', onclick: () => {
      const on = item.kinds.includes(kind);
      if (on && item.kinds.length === 1) { toast('Keep at least one, or remove the channel.'); return; }
      call('channels.update', { id: item.id, kinds: on ? item.kinds.filter(other => other !== kind) : [...item.kinds, kind] }).catch(oops);
    } }, KIND_NAMES[kind]);
    return { kind, chip };
  });
  const test = h('button', { type: 'button', class: 'compact', onclick: () => busy(test, () => call('channels.test', { id: item.id }).then(() => { toast(`Test sent to ${item.name}`); }, oops)) }, 'Send a test');
  const more = iconButton('more', 'More', () => menu(more, [
    { label: 'Rename', icon: 'edit', run: () => rename(item, 'channels.update') }, null,
    { label: 'Remove', icon: 'remove', danger: true, run: () => remove(item, 'channels.remove', 'Its address is deleted from this browser and no more alerts go there.') },
  ]));
  const node = h('li', { class: 'service channel' }, h('span', { class: 'avatar' }, icon('bell')), h('div', { class: 'grow' }, name, sub), h('div', { class: 'chips', role: 'group', ariaLabel: 'Alerts it gets' }, kinds.map(({ chip }) => chip)), test, more, problem);
  painters.set(node, next => {
    item = next;
    const type = channelOf(item.type)?.name || item.type;
    text(name, item.name);
    text(sub, item.name === type ? channelOf(item.type)?.note : type);
    for (const { kind, chip } of kinds) chip.ariaPressed = String(item.kinds.includes(kind));
    text(problem, item.error ? `The last message did not arrive. ${item.error}` : '');
    show(problem, item.error);
  });
  return node;
}

// ---- The page -------------------------------------------------------------

const tile = (name, note, run) => h('button', { type: 'button', class: 'tile', onclick: run }, icon('plus'), h('span', { class: 'grow' }, h('span', { class: 'clip' }, name), note && h('small', { class: 'clip' }, note)));

export function build(root, { go }) {
  const services = h('ul', { class: 'services' }), noService = h('p', { class: 'muted small' }, 'None yet. Handoffs work without one too: HotSwap then passes on the latest part of the chat instead of a summary.');
  const channels = h('ul', { class: 'services' }), noChannel = h('p', { class: 'muted small' }, 'None yet. Alerts only show up in this browser.');
  const online = PROVIDERS.filter(item => !item.local && !item.custom), own = PROVIDERS.filter(item => item.local || item.custom);
  fill(root,
    h('header', { class: 'head' }, h('div', { class: 'grow' }, h('h1', {}, 'Connections'), h('p', { class: 'muted' }, 'Services HotSwap may use for you. Nothing is sent to any of them until you connect it.'))),
    h('section', { class: 'panel part' }, h('header', {}, h('h2', {}, 'AI services'), h('p', { class: 'muted small' }, 'Write a handoff of a chat, so another account can go on with it. You start one in the popup.')), services, noService,
      h('h3', {}, 'Add an online service'), h('div', { class: 'tiles' }, online.map(item => tile(item.name, '', () => addService(item)))),
      h('h3', {}, 'Add your own'), h('div', { class: 'tiles' }, own.map(item => tile(item.custom ? 'Another server' : item.name, item.local ? 'On this computer' : 'OpenAI format', () => addService(item)))),
      h('p', { class: 'hint' }, 'Keys are encrypted in this browser and are not part of a backup. What a service does with a chat, and what it costs, is up to its own terms.')),
    h('section', { class: 'panel part' }, h('header', {}, h('h2', {}, 'Alerts on other devices'), h('p', { class: 'muted small' }, 'Get told on your phone or in a chat, also when you are not at this computer. The browser has to be running.')), channels, noChannel,
      h('h3', {}, 'Add a channel'), h('div', { class: 'tiles' }, CHANNELS.map(item => tile(item.name, item.note, () => addChannel(item)))),
      h('p', { class: 'hint' }, 'A message holds the account name you gave and its limit. Mail addresses are shortened. ', h('button', { type: 'button', class: 'link', onclick: () => go('settings') }, 'Alerts on this computer'), ' are in the settings.')));
  return { paint: () => {
    for (const [list, items, create, none] of [[services, usable(state.connections), serviceRow, noService], [channels, state.channels.filter(item => channelOf(item.type)), channelRow, noChannel]]) {
      keyed(list, items, item => item.id, create, (node, item) => painters.get(node)(item));
      show(list, items.length);
      show(none, !items.length);
    }
  } };
}
