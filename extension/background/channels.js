// Alert channels: the list is ordinary data, their addresses are secrets.
import { ALERT_KINDS, channelOf, channelPattern, cleanChannel } from '../core/channels.js';
import { wish } from './consent.js';
import { deliver } from './notify.js';
import { channelOrigin, release } from './origins.js';
import { fail } from './serial.js';
import { change, read } from './store.js';
import { removeSecret, setSecret } from './vault.js';

const kindsOf = value => Array.isArray(value) ? ALERT_KINDS.filter(kind => value.includes(kind)) : [...ALERT_KINDS];
const hello = { kind: 'test', title: 'HotSwap is connected', body: 'Alerts about your Claude limits will arrive here.' };

export async function addChannel({ type, values, name, kinds }) {
  const config = cleanChannel(type, values);
  if ((await read('channels')).channels.length >= 10) throw fail('Ten alert channels are the maximum.', 'full');
  if (!await chrome.permissions.contains(wish(channelPattern(type, config), 'alert'))) throw fail('HotSwap needs your permission to send to this address.', 'permission');
  const channel = { id: crypto.randomUUID(), type, name: String(name || '').trim().slice(0, 40) || channelOf(type).name, kinds: kindsOf(kinds), error: null, createdAt: Date.now() };
  await setSecret(`channel:${channel.id}`, JSON.stringify(config));
  // Saved only when a first message has really arrived.
  try { await deliver(channel, hello); } catch (error) { await removeSecret(`channel:${channel.id}`); throw error; }
  await change(['channels'], draft => { draft.channels.push(channel); });
  return channel;
}

export const updateChannel = ({ id, kinds, name }) => change(['channels'], draft => {
  const channel = draft.channels.find(item => item.id === id);
  if (!channel) throw fail('This connection no longer exists.', 'missing');
  if (kinds) channel.kinds = kindsOf(kinds);
  if (typeof name === 'string' && name.trim()) channel.name = name.trim().slice(0, 40);
});

export async function removeChannel({ id }) {
  const channel = (await read('channels')).channels.find(item => item.id === id), origin = channel && await channelOrigin(channel);
  await change(['channels'], draft => { draft.channels = draft.channels.filter(item => item.id !== id); });
  await removeSecret(`channel:${id}`);
  if (origin) await release(origin);
}

export async function testChannel({ id }) {
  const channel = (await read('channels')).channels.find(item => item.id === id);
  if (!channel) throw fail('This connection no longer exists.', 'missing');
  let error = null;
  try { await deliver(channel, hello); } catch (problem) { error = problem; }
  await change(['channels'], draft => { const item = draft.channels.find(entry => entry.id === id); if (item) item.error = error?.message || null; });
  if (error) throw error;
}
