// Words and numbers people read. Kept in one place so the popup, dashboard,
// alerts and toolbar all say the same thing the same way.
import { DAY, HOUR, MINUTE } from './limits.js';

export const percent = value => `${Math.round(value)}%`;

export function duration(ms) {
  const minutes = Math.max(0, Math.ceil(ms / MINUTE));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  if (hours < 24) return rest && hours < 10 ? `${hours} h ${rest} min` : `${hours} h`;
  const days = Math.floor(hours / 24), left = hours % 24;
  return left && days < 4 ? `${days} d ${left} h` : `${days} d`;
}

export function clock(time, now = Date.now(), locale) {
  const date = new Date(time);
  const hour = date.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
  const today = new Date(now);
  if (date.toDateString() === today.toDateString()) return hour;
  if (time - now < 6 * DAY && time > now) return `${date.toLocaleDateString(locale, { weekday: 'short' })} ${hour}`;
  return date.toLocaleDateString(locale, { month: 'short', day: 'numeric' });
}

export function resetText(limit, now = Date.now()) {
  if (!limit) return '';
  if (!limit.resetsAt) return limit.percent > 0 ? '' : 'Not started';
  const left = limit.resetsAt - now;
  if (left <= MINUTE) return 'Resets in a moment';
  return `Resets in ${duration(left)}`;
}

export function ago(time, now = Date.now()) {
  if (!time) return 'never';
  const past = now - time;
  if (past < MINUTE) return 'just now';
  if (past < HOUR) return `${Math.floor(past / MINUTE)} min ago`;
  if (past < DAY) return `${Math.floor(past / HOUR)} h ago`;
  const days = Math.floor(past / DAY);
  return days === 1 ? 'yesterday' : days < 30 ? `${days} days ago` : new Date(time).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function forecastText(forecast, now = Date.now()) {
  if (!forecast) return '';
  if (forecast.state === 'full') return 'Limit reached';
  if (forecast.state === 'short') return `Runs out ~${clock(forecast.at, now)}`;
  if (forecast.state === 'lasts') return 'Lasts until the reset';
  return '';
}

export function money(value, currency = 'USD') {
  try { return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(value); } catch { return `${value.toFixed(2)} ${currency}`; }
}

export function bytes(value) {
  if (value < 1000) return `${value} B`;
  const units = ['KB', 'MB', 'GB'];
  let size = value / 1000, unit = 0;
  while (size >= 1000 && unit < units.length - 1) { size /= 1000; unit++; }
  return `${size < 10 ? size.toFixed(1) : Math.round(size)} ${units[unit]}`;
}

export const plural = (count, one, many = `${one}s`) => `${count.toLocaleString()} ${count === 1 ? one : many}`;

// 1000000 is "1M".
export const compact = value => new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(value);

export function initials(label) {
  const words = String(label || '').replace(/@.*/, '').split(/[\s._-]+/).filter(Boolean);
  const letters = words.length > 1 ? [...words[0]][0] + [...words[1]][0] : [...(words[0] || '?')].slice(0, 2).join('');
  return letters.toUpperCase();
}
