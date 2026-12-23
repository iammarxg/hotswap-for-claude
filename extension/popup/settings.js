// Settings tab: what people change in passing, and backups, which only the popup
// may handle. The dashboard has the rest, and the connections, whose permission
// questions a popup would not survive.
import { fill, h, icon, text } from '../ui/dom.js';
import { oops } from '../ui/overlay.js';
import { call } from '../ui/rpc.js';
import { settingsGroup } from '../ui/settings-form.js';
import { plural } from '../core/format.js';
import { state } from '../ui/state.js';
import { backupGroup } from './backup.js';

const elsewhere = (name, title, note, page) => h('button', { type: 'button', class: 'option panel', onclick: () => call('app.dashboard', { page }).catch(oops) }, icon(name), h('span', { class: 'grow' }, title, h('small', {}, note)), icon('go'));

export function build(root) {
  const look = settingsGroup('look'), backup = backupGroup(), rest = ['switching', 'alerts', 'background'].map(settingsGroup), services = h('span');
  fill(root, look.node, backup.node, elsewhere('link', 'Connections', services, 'connections'), rest.map(group => group.node),
    elsewhere('settings', 'More settings', 'Shortcuts, handoff prompts and usage history', 'settings'),
    h('p', { class: 'foot' }, h('span', {}, `Version ${chrome.runtime.getManifest().version}`), h('a', { href: 'https://github.com/iammarxg/hotswap-for-claude#readme', target: '_blank', rel: 'noreferrer' }, 'Help')));
  return {
    paint: () => {
      for (const group of [look, backup, ...rest]) group.paint();
      const { connections: ai, channels } = state;
      text(services, ai.length || channels.length ? [ai.length && plural(ai.length, 'AI service'), channels.length && plural(channels.length, 'alert channel')].filter(Boolean).join(', ') : 'AI services, phone and chat alerts');
    },
    reveal: section => { if (section === 'backup' || section === 'restore') { backup.node.scrollIntoView({ block: 'start' }); if (section === 'restore') backup.restore(); else backup.open(); } },
  };
}
