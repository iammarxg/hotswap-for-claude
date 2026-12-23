// Places an alert can be sent to besides this browser. Addresses and tokens are
// secrets: anyone who has them can post, so the caller keeps them in the vault.
export const CHANNELS = [
  { id: 'ntfy', name: 'ntfy', note: 'Push to your phone', help: 'https://docs.ntfy.sh', fields: [
    { key: 'topic', label: 'Topic', placeholder: 'A long name nobody can guess', hint: 'Subscribe to the same topic in the ntfy app. Anyone who knows it can read along.', secret: true },
    { key: 'server', label: 'Server', placeholder: 'https://ntfy.sh', optional: true },
    { key: 'token', label: 'Access token', optional: true, secret: true },
  ] },
  { id: 'telegram', name: 'Telegram', note: 'From your own bot', help: 'https://core.telegram.org/bots/features#botfather', fields: [
    { key: 'token', label: 'Bot token', placeholder: '123456:ABC…', secret: true },
    { key: 'chat', label: 'Chat ID', placeholder: 'A number, or @channel', hint: 'Send your bot a message first. The bot @userinfobot tells you your number.' },
  ] },
  { id: 'discord', name: 'Discord', note: 'Into a channel', help: 'https://support.discord.com/hc/articles/228383668', fields: [
    { key: 'url', label: 'Webhook address', placeholder: 'https://discord.com/api/webhooks/…', secret: true },
  ] },
  { id: 'slack', name: 'Slack', note: 'Into a channel', help: 'https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks', fields: [
    { key: 'url', label: 'Webhook address', placeholder: 'https://hooks.slack.com/services/…', secret: true },
  ] },
  { id: 'webhook', name: 'Webhook', note: 'JSON to any address', fields: [
    { key: 'url', label: 'Address', placeholder: 'https://…', secret: true },
  ] },
];

const BY_ID = new Map(CHANNELS.map(item => [item.id, item]));
export const channelOf = id => BY_ID.get(id) || null;
export const ALERT_KINDS = ['reset', 'limit', 'threshold', 'signin'];

function address(value, label) {
  let url;
  try { url = new URL(value); } catch { throw new Error(`Enter the full ${label}, starting with https://.`); }
  const local = url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
  if (url.protocol !== 'https:' && !local) throw new Error(`The ${label} has to start with https://.`);
  if (url.username || url.password) throw new Error(`Leave the user name and password out of the ${label}.`);
  return url;
}

export function cleanChannel(type, values) {
  const channel = channelOf(type);
  if (!channel) throw new Error('Unknown channel.');
  const config = {};
  for (const field of channel.fields) {
    const value = typeof values?.[field.key] === 'string' ? values[field.key].trim() : '';
    if (!value && !field.optional) throw new Error(`Fill in "${field.label}".`);
    if (value.length > 2000 || /[\x00-\x1f\x7f]/.test(value)) throw new Error(`"${field.label}" is not valid.`);
    if (value) config[field.key] = value;
  }
  if (type === 'ntfy') {
    if (!/^[\w-]{1,64}$/.test(config.topic)) throw new Error('A topic can have letters, numbers, - and _ (64 at most).');
    config.server = address(config.server || 'https://ntfy.sh', 'server address').origin;
  }
  if (type === 'telegram') {
    if (!/^\d+:[\w-]{20,}$/.test(config.token)) throw new Error('That does not look like a Telegram bot token.');
    if (!/^(-?\d+|@\w{4,})$/.test(config.chat)) throw new Error('The chat ID is a number, or a channel name starting with @.');
  }
  if (type === 'discord') {
    const url = address(config.url, 'webhook address');
    if (!/^(ptb\.|canary\.)?discord(app)?\.com$/.test(url.hostname) || !url.pathname.startsWith('/api/webhooks/')) throw new Error('That is not a Discord webhook address.');
  }
  if (type === 'slack') {
    const url = address(config.url, 'webhook address');
    if (url.hostname !== 'hooks.slack.com') throw new Error('That is not a Slack webhook address.');
  }
  if (type === 'webhook') address(config.url, 'address');
  return config;
}

// The host permission this channel needs, e.g. https://ntfy.sh/*
export function channelPattern(type, config) {
  const url = new URL(type === 'telegram' ? 'https://api.telegram.org' : type === 'ntfy' ? config.server : config.url);
  return `${url.protocol}//${url.hostname}/*`;
}

// People often label an account with its address. Other services only need
// enough to tell accounts apart.
export function publicLabel(label) {
  return String(label || 'Claude account').replace(/([^\s@()<>"',;:]{1,2})[^\s@()<>"',;:]*@([^\s@]+)/g, '$1…@$2');
}

const PRIORITY = { limit: 4, signin: 4, reset: 3, threshold: 3, test: 3 };
const TAG = { limit: 'hourglass', signin: 'key', reset: 'white_check_mark', threshold: 'chart_with_upwards_trend', test: 'wave' };

export function buildAlert(type, config, alert) {
  const post = (url, body, headers = {}) => ({ url, init: { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) } });
  const line = `${alert.title}\n${alert.body}`;
  if (type === 'ntfy') return post(`${config.server}/`, { topic: config.topic, title: alert.title, message: alert.body, priority: PRIORITY[alert.kind] || 3, tags: [TAG[alert.kind] || 'bell'], click: 'https://claude.ai/new' }, config.token ? { authorization: `Bearer ${config.token}` } : {});
  if (type === 'telegram') return post(`https://api.telegram.org/bot${config.token}/sendMessage`, { chat_id: config.chat, text: line, link_preview_options: { is_disabled: true } });
  if (type === 'discord') return post(config.url, { content: `**${alert.title}**\n${alert.body}`.slice(0, 1900), allowed_mentions: { parse: [] } });
  if (type === 'slack') return post(config.url, { text: `*${alert.title}*\n${alert.body}` });
  return post(config.url, { source: 'hotswap', event: alert.kind, title: alert.title, message: alert.body, account: alert.account || null, window: alert.window || null, percent: alert.percent ?? null, resetsAt: alert.resetsAt ? new Date(alert.resetsAt).toISOString() : null, at: new Date(alert.at || Date.now()).toISOString() });
}

export function channelError(type, status) {
  const name = channelOf(type)?.name || 'The channel';
  if (status === 401 || status === 403) return `${name} refused the message. Check the ${type === 'telegram' ? 'bot token and chat ID' : type === 'ntfy' ? 'access token' : 'address'}.`;
  if (status === 404 || status === 410) return `${name} does not know this ${type === 'telegram' ? 'bot token' : 'address'} any more.`;
  if (status === 400) return `${name} could not use the message.${type === 'telegram' ? ' Send your bot a message first, then check the chat ID.' : ''}`;
  if (status === 429) return `${name} is limiting messages right now.`;
  return `${name} did not accept the message (${status}).`;
}
