// Everything that happens on its own. Alarms outlive the worker.
import { nextReset } from '../core/alerts.js';
import { read } from './store.js';

export const ALARM = { reset: 'hotswap-reset', poll: 'hotswap-poll', keepAlive: 'hotswap-keep-alive', daily: 'hotswap-daily', forget: 'hotswap-forget' };
const RETIRED = ['auto-refresh-sessions', 'quota-monitor'];

// Creating an alarm again restarts its clock, so only a changed one is replaced.
async function every(name, minutes, delay = minutes) {
  const alarm = await chrome.alarms.get(name);
  if (!minutes) { if (alarm) await chrome.alarms.clear(name); return; }
  if (alarm?.periodInMinutes !== minutes) await chrome.alarms.create(name, { delayInMinutes: delay, periodInMinutes: minutes });
}

export async function planResets(now = Date.now()) {
  const { profiles, usage } = await read('profiles', 'usage');
  const next = nextReset(Object.keys(profiles).map(id => ({ usage: usage[id] })), now), alarm = await chrome.alarms.get(ALARM.reset);
  if (!next) { if (alarm) await chrome.alarms.clear(ALARM.reset); return; }
  // A moment later, so the window has really ended.
  if (!alarm || Math.abs(alarm.scheduledTime - next - 5000) > 5000) await chrome.alarms.create(ALARM.reset, { when: next + 5000 });
}

export async function planAll() {
  const { settings } = await read('settings');
  await Promise.all([
    ...RETIRED.map(name => chrome.alarms.clear(name)),
    every(ALARM.poll, settings.pollMinutes),
    every(ALARM.keepAlive, settings.keepAlive ? settings.keepAliveHours * 60 : 0),
    every(ALARM.daily, 1440, 60),
    planResets(),
  ]);
}
