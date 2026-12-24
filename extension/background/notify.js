// Shows alerts in this browser and passes them on to connected channels.
import { buildAlert, channelError, channelPattern, publicLabel } from '../core/channels.js';
import { resetAlerts, signInAlerts, usageAlerts, pruneSeen } from '../core/alerts.js';
import { betterAccount, bestAccount } from '../core/accounts.js';
import { roomOf } from '../core/limits.js';
import { wish } from './consent.js';
import { change, read, buildView } from './store.js';
import { getSecret } from './vault.js';
import { fail } from './serial.js';

const SETTING = { reset: 'alertReset', limit: 'alertLimit', threshold: 'alertThreshold', signin: 'alertSignIn' };
const canUseButtons = () => !!chrome.notifications.onButtonClicked;

export async function show({ id, title, body, switchTo, action }) {
  const options = { type: 'basic', iconUrl: chrome.runtime.getURL('icons/icon128.png'), title, message: body };
  if (switchTo) {
    // Firefox has no buttons, so there the message itself is the button.
    if (canUseButtons()) options.buttons = [{ title: action }];
    else options.message = `${body} Click to switch.`;
  }
  await chrome.notifications.create(id, options);
}

export async function deliver(channel, alert) {
  const secret = await getSecret(`channel:${channel.id}`);
  if (!secret) throw fail('This connection has lost its settings. Set it up again.', 'secret');
  const config = JSON.parse(secret);
  if (!await chrome.permissions.contains(wish(channelPattern(channel.type, config), 'alert'))) throw fail('HotSwap needs permission for this address again.', 'permission');
  const hide = value => typeof value === 'string' ? publicLabel(value) : value;
  const { url, init } = buildAlert(channel.type, config, { ...alert, title: hide(alert.title), body: hide(alert.body), account: hide(alert.account) });
  let response;
  try { response = await fetch(url, { ...init, credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(15000) }); } catch { throw fail('The address did not answer.', 'offline'); }
  if (!response.ok) throw fail(channelError(channel.type, response.status), 'refused');
}

async function raise(alerts) {
  if (!alerts.length) return;
  const { settings, channels } = await read('settings', 'channels');
  for (const alert of alerts) {
    if (settings[SETTING[alert.kind]]) {
      const target = alert.switchTo ? (await read('profiles')).profiles[alert.switchTo] : null;
      try { await show({ ...alert, switchTo: target && alert.switchTo, id: `alert|${alert.kind}|${alert.accountId}|${target ? alert.switchTo : ''}|${alert.window || ''}`, action: `Switch to ${target?.label || ''}` }); } catch { /* notifications are off in the system */ }
    }
    await Promise.all(channels.filter(channel => channel.kinds.includes(alert.kind)).map(async channel => {
      let error = null;
      try { await deliver(channel, { ...alert, at: Date.now() }); } catch (problem) { error = problem.message; }
      if (error !== (channel.error || null)) await change(['channels'], draft => { const item = draft.channels.find(entry => entry.id === channel.id); if (item) item.error = error; });
    }));
  }
}

const remember = marks => Object.keys(marks).length ? change(['seen'], draft => { draft.seen = { ...pruneSeen(draft.seen), ...marks }; }) : null;

export async function afterReading(id, previous) {
  const state = await read('profiles', 'activeProfileId', 'usage', 'live', 'seen', 'settings');
  if (id !== state.activeProfileId || !state.usage[id]) return;
  const { accounts, activeId } = buildView(state), account = accounts.find(item => item.id === id);
  const found = betterAccount(accounts, activeId) || bestAccount(accounts, activeId);
  const { alerts, marks } = usageAlerts({ account, previous, usage: state.usage[id], seen: state.seen, threshold: state.settings.threshold, better: found && roomOf(found.usage)?.room >= 10 ? found : null });
  await remember(marks);
  await raise(alerts);
}

export async function afterTime() {
  const state = await read('profiles', 'activeProfileId', 'usage', 'live', 'seen');
  const { accounts } = buildView(state);
  const results = [resetAlerts({ accounts, seen: state.seen }), signInAlerts({ accounts, seen: state.seen })];
  await remember(Object.assign({}, ...results.map(item => item.marks)));
  await raise(results.flatMap(item => item.alerts));
}
