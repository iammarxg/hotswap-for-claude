// A report for bug descriptions. It counts things and never names them: no
// labels, addresses, IDs, cookies, keys, titles or custom prompts.
import { PROVIDERS } from '../core/providers.js';
import { read, session } from './store.js';

const since = time => time ? `${Math.round((Date.now() - time) / 3600000)} h ago` : 'never';

export async function diagnostics() {
  const { profiles, activeProfileId, usage, settings, connections, channels, lastExport, meta, live } = await read('profiles', 'activeProfileId', 'usage', 'settings', 'connections', 'channels', 'lastExport', 'meta', 'live');
  const { customPrompts, handoffConnection, handoffPreset, ...plain } = settings, list = Object.values(profiles);
  const job = await session.get('exportJob'), alarms = await chrome.alarms.getAll(), platform = await chrome.runtime.getPlatformInfo().catch(() => ({}));
  const granted = await chrome.permissions.contains({ origins: ['https://claude.ai/*'] });
  return [
    `HotSwap ${chrome.runtime.getManifest().version}, data version ${meta.schema}`,
    `Browser: ${navigator.userAgent}`, `System: ${platform.os || '?'} ${platform.arch || ''}`.trim(),
    `Access to claude.ai: ${granted ? 'yes' : 'no'}`,
    `Accounts: ${list.length} saved, active ${activeProfileId ? 'yes' : 'no'}, browser ${live?.state || 'not checked'}`,
    ...list.map((profile, index) => `  ${index + 1}. plan ${profile.plan?.id || '?'}, ${profile.cookies.length} cookies, signed out ${profile.signedOutAt ? 'yes' : 'no'}, usage ${usage[profile.id] ? `${usage[profile.id].source}, ${usage[profile.id].limits.length} limits, ${since(usage[profile.id].capturedAt)}` : 'none'}`),
    `AI connections: ${connections.map(item => PROVIDERS.find(provider => provider.id === item.provider)?.name || '?').join(', ') || 'none'}`,
    `Alert channels: ${channels.map(item => `${item.type}${item.error ? ' (failing)' : ''}`).join(', ') || 'none'}`,
    `Settings: ${JSON.stringify({ ...plain, customPrompts: customPrompts.length })}`,
    `Alarms: ${alarms.map(alarm => `${alarm.name} in ${Math.max(0, Math.round((alarm.scheduledTime - Date.now()) / 60000))} min`).join(', ') || 'none'}`,
    `Last export: ${job ? `${job.status}, ${job.format}` : 'none this session'}, last saved ${since(lastExport?.at)}`,
    `Last backup: ${since(meta.backupAt)}`,
  ].join('\n');
}
