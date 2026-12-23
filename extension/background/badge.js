// The number on the toolbar button and its tooltip.
import { currentLimits, findLimit } from '../core/limits.js';
import { percent, resetText } from '../core/format.js';
import { buildView, read } from './store.js';

export async function paintBadge(now = Date.now()) {
  const state = await read('profiles', 'activeProfileId', 'usage', 'live', 'settings');
  const view = buildView(state, now), account = view.accounts.find(item => item.id === view.activeId);
  const item = account && state.settings.badge !== 'off' ? findLimit(account.usage, state.settings.badge, now) : null;
  const full = !!item && item.percent >= 100;
  const lines = account ? [account.label, ...currentLimits(account.usage, now).filter(limit => !limit.scoped).map(limit => `${limit.label}: ${percent(limit.percent)} used${limit.resetsAt ? `, ${resetText(limit, now).toLowerCase()}` : ''}`)] : ['HotSwap for Claude'];
  await Promise.all([
    chrome.action.setBadgeText({ text: item ? String(Math.round(item.percent)) : '' }),
    chrome.action.setBadgeBackgroundColor({ color: full ? '#d4202f' : '#3d3d3d' }),
    chrome.action.setBadgeTextColor?.({ color: '#ffffff' }),
    chrome.action.setTitle({ title: lines.join('\n') }),
  ]);
}
