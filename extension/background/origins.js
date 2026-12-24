// Access to a service's address is given back once nothing uses it any more.
import { channelPattern } from '../core/channels.js';
import { cleanConnection, originPattern } from '../core/providers.js';
import { giveBack } from './consent.js';
import { read } from './store.js';
import { getSecret } from './vault.js';

export async function channelOrigin({ id, type }) {
  try { return channelPattern(type, JSON.parse(await getSecret(`channel:${id}`))); } catch { return null; }
}

export async function release(origin) {
  const { connections, channels } = await read('connections', 'channels');
  const used = [...connections.map(cleanConnection).filter(Boolean).map(item => originPattern(item.base)), ...await Promise.all(channels.map(channelOrigin))];
  if (!used.includes(origin)) await giveBack({ origin });
  if (!connections.length) await giveBack({ kind: 'chat' });
  if (!channels.length) await giveBack({ kind: 'alert' });
}
