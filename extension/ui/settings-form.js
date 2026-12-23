// The settings, once for the popup and once for the dashboard. A change is saved
// the moment it is made, and a change made elsewhere shows up here.
import { ago } from '../core/format.js';
import { KEEP_ALIVE_HOURS, POLL_MINUTES, THRESHOLDS } from '../core/settings.js';
import { save } from './actions.js';
import { choice, select, toggle } from './controls.js';
import { h, show } from './dom.js';
import { state } from './state.js';

const line = (label, control, hint) => h('div', { class: 'setting' }, h('div', { class: 'grow' }, h('span', {}, label), hint && h('p', { class: 'hint' }, hint)), control.node);
const flip = (key, label, hint) => { const control = toggle({ label, hint, value: state.settings[key], onchange: value => save({ [key]: value }) }); return { node: control.node, paint: () => control.set(state.settings[key]) }; };
function pick(key, label, options, hint) {
  const control = select({ label, options, value: state.settings[key], compact: true, onchange: value => save({ [key]: value }) });
  return { node: line(label, control, hint), paint: () => control.set(state.settings[key]) };
}
function side(key, label, options, round) {
  const control = choice({ label, options, round, value: state.settings[key], onchange: value => save({ [key]: value }) });
  return { node: line(label, control), paint: () => control.set(state.settings[key]) };
}
// Only there while the setting it belongs to is on.
const under = (row, key) => ({ node: row.node, paint: () => { row.paint(); show(row.node, state.settings[key]); } });
const option = (value, label, note) => ({ value, label, note });
const every = hours => hours % 24 ? `${hours} hours` : hours === 24 ? 'day' : `${hours / 24} days`;

function keepAliveNote() {
  const node = h('p', { class: 'hint' });
  return { node, paint: () => { const at = state.meta.keepAliveAt; node.textContent = at ? `Last done ${ago(at)}.` : ''; show(node, at && state.settings.keepAlive); } };
}

const GROUPS = {
  look: ['Appearance', () => [
    side('theme', 'Theme', [{ value: 'system', label: 'Match system', icon: 'system' }, { value: 'dark', label: 'Dark', icon: 'dark' }, { value: 'light', label: 'Light', icon: 'light' }], true),
    side('palette', 'Colors', [option('mono', 'Mono'), option('claude', 'Claude')]),
    pick('badge', 'Number on the button', [option('session', 'Session'), option('weekly', 'Weekly'), option('off', 'None')], 'How much the active account has used.'),
  ]],
  switching: ['Switching', () => [
    pick('afterSwitch', 'Open Claude tabs', [option('smart', 'Stay in place', 'Only chats of the old account make way for a new one'), option('last', 'Last chat', 'Where you left that account'), option('new', 'New chat'), option('reload', 'Only reload')], 'What they show after a switch.'),
    flip('autoSave', 'Save new sign-ins', 'Keeps every account you sign in to on claude.ai.'),
    flip('pagePill', 'Usage inside Claude', 'A small pill on claude.ai with your limits and a quick switch.'),
  ]],
  alerts: ['Alerts on this computer', () => [
    flip('alertReset', 'A used-up limit is back'),
    flip('alertLimit', 'The active account is used up', 'Offers the account with the most left.'),
    flip('alertThreshold', 'The active account is getting low'),
    under(pick('threshold', 'Tell me at', THRESHOLDS.map(value => option(value, `${value}% used`))), 'alertThreshold'),
    flip('alertSignIn', 'An account needs a new sign-in'),
  ]],
  background: ['In the background', () => [
    pick('pollMinutes', 'Check usage', POLL_MINUTES.map(value => option(value, value ? `Every ${value} min` : 'Only when open'))),
    flip('keepAlive', 'Keep sessions alive', 'Uses each saved sign-in now and then, so none ends from disuse. Your open Claude tabs are not touched.'),
    under(pick('keepAliveHours', 'How often', KEEP_ALIVE_HOURS.map(value => option(value, `Every ${every(value)}`))), 'keepAlive'),
    keepAliveNote(),
  ]],
};

export function settingsGroup(id) {
  const [title, build] = GROUPS[id], rows = build();
  const node = h('section', { class: 'panel group' }, h('h2', {}, title), h('div', { class: 'settings' }, rows.map(row => row.node)));
  const paint = () => rows.forEach(row => row.paint());
  paint();
  return { node, paint };
}

const SHORTCUTS = { 'cycle-next-account': 'Next account', 'cycle-prev-account': 'Previous account', 'quick-switch-1': 'Account with the most left', 'export-chat': 'Export the open chat', 'open-dashboard': 'Open the dashboard' };

export async function shortcutRows() {
  const commands = await chrome.commands.getAll(), opens = commands.find(command => command.name.startsWith('_execute'));
  return [...(opens ? [{ ...opens, description: 'Open HotSwap' }] : []), ...commands.filter(command => command !== opens)].map(command => h('div', { class: 'setting' }, h('span', { class: 'grow' }, SHORTCUTS[command.name] || command.description), h('span', { class: 'row tight' }, command.shortcut ? command.shortcut.split(/\+(?=.)/).map(key => h('kbd', {}, key)) : h('span', { class: 'muted small' }, 'Not set'))));
}

// Each browser has its own page for shortcuts, and only Firefox lets an
// extension open it directly.
export function editShortcuts() {
  if (chrome.commands.openShortcutSettings) return chrome.commands.openShortcutSettings();
  const brand = navigator.userAgentData?.brands.some(item => item.brand === 'Microsoft Edge') ? 'edge' : navigator.brave ? 'brave' : 'chrome';
  return chrome.tabs.create({ url: `${brand}://extensions/shortcuts` });
}
