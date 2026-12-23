import assert from 'node:assert/strict';
import test from 'node:test';
import { peaks, toCsv, usageLine, usePerDay, windowLength } from '../extension/core/series.js';

const HOUR = 3600000, DAY = 24 * HOUR;
const START = new Date(2026, 5, 10, 8).getTime();
const reading = (hours, percent, resets = null) => ({ at: START + hours * HOUR, percent, resetsAt: resets === null ? null : START + resets * HOUR });
const brief = points => points.map(point => [Math.round((point.at - START) / HOUR * 100) / 100, Math.round(point.percent * 10) / 10]);

test('a line grows inside a window and falls to zero where the window ended', () => {
  const samples = [reading(0, 10, 4), reading(2, 60, 4), reading(6, 20, 10)];
  // The second window is 5 hours long and resets at 10, so it began at 5.
  assert.deepEqual(brief(usageLine(samples, 'session', { from: START, to: START + 7 * HOUR })), [[0, 10], [2, 60], [4, 60], [4, 0], [5, 0], [6, 20], [7, 20]]);
});

test('a window that ended after the last reading is empty now', () => {
  assert.deepEqual(brief(usageLine([reading(0, 80, 3)], 'session', { from: START, to: START + 9 * HOUR })), [[0, 80], [3, 80], [3, 0], [9, 0]]);
});

test('the line starts at the left edge when there was a reading before it', () => {
  const points = usageLine([reading(0, 10, 100), reading(4, 50, 100)], 'weekly', { from: START + 2 * HOUR, to: START + 4 * HOUR });
  assert.deepEqual(brief(points), [[2, 30], [4, 50]]);
  assert.equal(points[0].read, false);
  assert.deepEqual(usageLine([], 'weekly', { from: START, to: START + DAY }), []);
});

test('jitter inside a window is not a reset', () => {
  assert.deepEqual(brief(usageLine([reading(0, 41, 50), reading(1, 40.6, 50.001), reading(2, 45, 50)], 'weekly', { from: START, to: START + 2 * HOUR })), [[0, 41], [1, 40.6], [2, 45]]);
});

test('use per day adds up increases and counts a new window from zero', () => {
  const samples = [reading(0, 10, 30), reading(3, 25, 30), reading(26, 40, 30), reading(50, 12, 198)];
  const days = usePerDay(samples, { from: START, to: START + 3 * DAY });
  assert.deepEqual(days.map(day => [day.used, day.known]), [[15, true], [15, true], [12, true], [0, false]]);
  assert.equal(new Date(days[0].at).getHours(), 0);
});

test('peaks count every window that ran out once', () => {
  assert.deepEqual(peaks([reading(0, 100, 5), reading(1, 100, 5), reading(6, 30, 11), reading(8, 100, 11)]), { highest: 100, full: 2 });
  assert.deepEqual(peaks([]), { highest: 0, full: 0 });
});

test('CSV cells cannot become formulas or break the table', () => {
  const csv = toCsv([{ account: '=HYPERLINK("x")', label: 'Session', at: START, percent: 12.5, resetsAt: null }, { account: 'Work, "main"', label: 'Weekly', at: START, percent: 3, resetsAt: START }]);
  const lines = csv.split('\r\n');
  assert.equal(lines.length, 3);
  assert.ok(lines[1].startsWith(`"'=HYPERLINK(""x"")",Session,`));
  assert.ok(lines[2].startsWith('"Work, ""main""",Weekly,'));
});

test('windows have the length Claude uses', () => { assert.equal(windowLength('session'), 5 * HOUR); assert.equal(windowLength('weekly:opus'), 7 * DAY); });
