// From single readings to the lines and bars people look at. A limit only grows
// inside its window and falls to zero when the window ends, which almost always
// happens between two readings.
import { DAY, HOUR, MINUTE } from './limits.js';

export const windowLength = key => key === 'session' ? 5 * HOUR : 7 * DAY;

// Did a's window end before b was read?
function ended(a, b) {
  if (a.resetsAt && a.resetsAt <= b.at) return true;
  return !!a.resetsAt && !!b.resetsAt && Math.abs(a.resetsAt - b.resetsAt) > 5 * MINUTE && b.percent < a.percent;
}

// The line to draw between from and to: { at, percent, read } in order. `read`
// marks real readings, the others are corners.
export function usageLine(samples, key, { from, to }) {
  const points = [], add = (at, percent, read = false) => points.push({ at, percent, read });
  let last = null;
  for (const next of samples) {
    if (last && ended(last, next)) {
      const end = Math.min(last.resetsAt, next.at), start = next.resetsAt ? next.resetsAt - windowLength(key) : next.at;
      add(end, last.percent);
      add(end, 0);
      // A new window starts with its first message, not when the old one ends.
      if (start > end && start < next.at) add(start, 0);
    }
    add(next.at, next.percent, true);
    last = next;
  }
  // The last reading holds until now, or until its window ended.
  if (last && last.at < to) {
    const end = last.resetsAt && last.resetsAt < to ? last.resetsAt : null;
    add(end ?? to, last.percent);
    if (end) { add(end, 0); add(to, 0); }
  }
  const first = points.findIndex(point => point.at >= from);
  if (first < 0) return [];
  if (first === 0) return points;
  const a = points[first - 1], b = points[first], share = b.at === a.at ? 1 : (from - a.at) / (b.at - a.at);
  return [{ at: from, percent: a.percent + (b.percent - a.percent) * share, read: false }, ...points.slice(first)];
}

const dayOf = time => { const date = new Date(time); date.setHours(0, 0, 0, 0); return date; };

// How much of the limit each day used, in points of a whole limit. A day without
// any reading is unknown, not zero.
export function usePerDay(samples, { from, to }) {
  const days = [], byDay = new Map();
  for (const date = dayOf(from); date.getTime() <= to; date.setDate(date.getDate() + 1)) { const day = { at: date.getTime(), used: 0, known: false }; days.push(day); byDay.set(day.at, day); }
  let last = null;
  for (const next of samples) {
    const day = byDay.get(dayOf(next.at).getTime());
    if (day) {
      day.known = true;
      if (last) day.used += ended(last, next) ? next.percent : Math.max(0, next.percent - last.percent);
    }
    last = next;
  }
  for (const day of days) day.used = Math.round(day.used * 10) / 10;
  return days;
}

// The most a reading ever showed, and how many windows ran out.
export function peaks(samples) {
  let highest = 0, full = 0, before = null;
  for (const item of samples) {
    highest = Math.max(highest, item.percent);
    if (item.percent >= 100 && !(before && before.percent >= 100 && !ended(before, item))) full++;
    before = item;
  }
  return { highest, full };
}

// Spreadsheet programs run cells that start like a formula.
const cell = value => { const text = String(value ?? ''), safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text; return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe; };
export function toCsv(rows) {
  const time = value => value ? new Date(value).toISOString() : '';
  return ['account,limit,time,percent used,resets at', ...rows.map(row => [cell(row.account), cell(row.label), time(row.at), row.percent, time(row.resetsAt)].join(','))].join('\r\n');
}
