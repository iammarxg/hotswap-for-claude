// One settings object, validated on every read so a damaged or older value can
// never break the worker or a page.

const oneOf = (...values) => value => values.includes(value) ? value : undefined;
const bool = value => typeof value === 'boolean' ? value : undefined;
const whole = (min, max) => value => Number.isInteger(value) && value >= min && value <= max ? value : undefined;
const ident = value => value === null || (typeof value === 'string' && /^[\w:-]{1,80}$/.test(value)) ? value : undefined;

function prompts(value) {
  if (!Array.isArray(value)) return undefined;
  return value.filter(item => item && typeof item.id === 'string' && /^[\w-]{1,60}$/.test(item.id) && typeof item.name === 'string' && item.name.trim() && typeof item.text === 'string' && item.text.trim())
    .slice(0, 20).map(item => ({ id: item.id, name: item.name.trim().slice(0, 40), text: item.text.slice(0, 8000) }));
}

// The built-in prompts of core/prompts.js, by name. A page needs the settings at
// once, but the texts only later.
export const PRESET_IDS = ['handoff', 'brief', 'actions', 'notes'];
export const EXPORT_FORMATS = ['zip', 'markdown', 'html', 'json', 'text'];
export const KEEP_ALIVE_HOURS = [4, 8, 12, 24, 48];
export const POLL_MINUTES = [0, 15, 30, 60];
export const THRESHOLDS = [50, 75, 80, 90, 95];

const SCHEMA = {
  theme: ['dark', oneOf('system', 'dark', 'light')],
  palette: ['mono', oneOf('mono', 'claude')],
  sort: ['recent', oneOf('recent', 'room', 'name')],
  badge: ['session', oneOf('off', 'session', 'weekly')],
  afterSwitch: ['smart', oneOf('smart', 'last', 'new', 'reload')],
  autoSave: [false, bool],
  keepAlive: [true, bool],
  keepAliveHours: [12, value => KEEP_ALIVE_HOURS.includes(value) ? value : undefined],
  pollMinutes: [30, value => POLL_MINUTES.includes(value) ? value : undefined],
  alertReset: [true, bool],
  alertLimit: [true, bool],
  alertThreshold: [false, bool],
  threshold: [80, value => THRESHOLDS.includes(value) ? value : undefined],
  alertSignIn: [true, bool],
  exportFormat: ['zip', oneOf(...EXPORT_FORMATS)],
  exportFiles: [true, bool],
  handoffFiles: [true, bool],
  handoffPreset: ['handoff', ident],
  handoffConnection: [null, ident],
  customPrompts: [[], prompts],
  pagePill: [false, bool],
  backupReminderDays: [30, whole(0, 365)],
};

export const DEFAULT_SETTINGS = Object.freeze(Object.fromEntries(Object.entries(SCHEMA).map(([key, [value]]) => [key, value])));

export function cleanSettings(value) {
  const source = value && typeof value === 'object' ? value : {};
  const settings = Object.fromEntries(Object.entries(SCHEMA).map(([key, [fallback, check]]) => {
    const checked = Object.hasOwn(source, key) ? check(source[key]) : undefined;
    return [key, checked === undefined ? structuredClone(fallback) : checked];
  }));
  if (settings.handoffPreset !== 'none' && !PRESET_IDS.includes(settings.handoffPreset) && !settings.customPrompts.some(item => item.id === settings.handoffPreset)) settings.handoffPreset = 'handoff';
  return settings;
}

// Only known keys with valid values change anything; the rest is refused.
export function patchSettings(current, patch) {
  if (!patch || typeof patch !== 'object') throw new Error('Nothing to change.');
  for (const [key, value] of Object.entries(patch)) {
    if (!SCHEMA[key] || SCHEMA[key][1](value) === undefined) throw new Error('That setting value is not supported.');
  }
  return cleanSettings({ ...current, ...patch });
}

// 1.x kept each option under its own storage key.
export const LEGACY_SETTING_KEYS = ['theme', 'autoRefreshEnabled', 'autoRefreshIntervalHours', 'resetNotificationsEnabled', 'pref_includeAttachments', 'pref_includeSummaryContent'];
export function settingsFromLegacy(stored) {
  const themes = { midnight: { theme: 'dark', palette: 'mono' }, 'claude-light': { theme: 'light', palette: 'claude' }, 'claude-dark': { theme: 'dark', palette: 'claude' } };
  return cleanSettings({
    ...(themes[stored.theme] || {}),
    keepAlive: stored.autoRefreshEnabled, keepAliveHours: stored.autoRefreshIntervalHours,
    alertReset: stored.resetNotificationsEnabled,
    exportFiles: stored.pref_includeAttachments, handoffFiles: stored.pref_includeSummaryContent,
  });
}
