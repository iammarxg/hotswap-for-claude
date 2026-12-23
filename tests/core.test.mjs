import test from 'node:test';
import assert from 'node:assert/strict';
import { bestAccount, betterAccount, cleanLabel, searchAccounts, sortAccounts } from '../extension/core/accounts.js';
import { nextReset, pruneSeen, resetAlerts, signInAlerts, usageAlerts } from '../extension/core/alerts.js';
import { buildAlert, channelPattern, CHANNELS, cleanChannel, publicLabel } from '../extension/core/channels.js';
import { applySetCookies, cookieHeader, parseSetCookie, planSwap, requestJar, signInState, toSetDetails } from '../extension/core/cookies.js';
import { bytes, clock, compact, duration, initials, resetText } from '../extension/core/format.js';
import { compareRoom, current, DAY, forecast, HOUR, mergeStreamUsage, MINUTE, parseStreamUsage, parseUsage, roomOf, toTime } from '../extension/core/limits.js';
import { planFromLegacy, planOf } from '../extension/core/plans.js';
import { PRESETS } from '../extension/core/prompts.js';
import { cleanSettings, DEFAULT_SETTINGS, patchSettings, PRESET_IDS, settingsFromLegacy } from '../extension/core/settings.js';

const NOW = Date.UTC(2026, 11, 23, 12), iso = time => new Date(time).toISOString();
const usage = (session, weekly, { sessionReset = NOW + 2 * HOUR, weeklyReset = NOW + 3 * DAY } = {}) => ({ capturedAt: NOW, source: 'api', limits: [{ key: 'session', label: 'Session', percent: session, resetsAt: sessionReset }, { key: 'weekly', label: 'Weekly', percent: weekly, resetsAt: weeklyReset }], breakdown: [], extra: null, pace: null });
const account = (id, value, extra = {}) => ({ id, label: id, status: 'ok', usage: value, createdAt: 1, ...extra });

test('usage: the new list, the old windows, unknown kinds and money', () => {
  const next = parseUsage({
    limits: [{ kind: 'session', percent: 12, percent_precise: 12.34, resets_at: iso(NOW + HOUR), is_active: true }, { kind: 'weekly_all', percent: 40, resets_at: iso(NOW + DAY) }, { kind: 'weekly_scoped', percent: 5, scope: { model: { display_name: 'Opus' } } }, { kind: 'weekly_scoped', percent: 9 }, { kind: 'design_daily', percent: 3 }, { kind: 'session', percent: 99 }, { percent: 1 }, null],
    seven_day_breakdown: { rows: [{ key: 'claude_code', percent: 30 }, { key: 'chat', display_name: 'Chats', percent: 10 }, { key: 5 }] },
    extra_usage: { is_enabled: true, monthly_limit: 5000, used_credits: 1234, currency: 'EUR', decimal_places: 2, utilization: 24.7 }, pace: { runs_out_at: iso(NOW + 30 * MINUTE) },
  }, NOW);
  assert.deepEqual(next.limits.map(item => [item.key, item.label, item.percent, !!item.scoped, !!item.binding]), [['session', 'Session', 12.3, false, true], ['weekly', 'Weekly', 40, false, false], ['weekly:opus', 'Opus weekly', 5, true, false], ['other:design-daily', 'Design daily', 3, true, false]]);
  assert.deepEqual(next.breakdown.map(item => item.label), ['Claude code', 'Chats']);
  assert.deepEqual([next.extra.used, next.extra.limit, next.extra.currency, next.pace.runsOutAt], [12.34, 50, 'EUR', NOW + 30 * MINUTE]);
  assert.deepEqual(parseUsage({ five_hour: { utilization: 61, resets_at: iso(NOW) }, seven_day_opus: { utilization: 0 }, seven_day: null }, NOW).limits.map(item => item.key), ['session', 'weekly:opus']);
  for (const body of [null, {}, [], 'x', { limits: 'x' }]) assert.deepEqual(parseUsage(body, NOW).limits, []);
});

test('times: seconds, milliseconds and text; nonsense is no time', () => {
  assert.equal(toTime(1893456000), 1893456000000);
  assert.equal(toTime(1893456000000), 1893456000000);
  assert.equal(toTime('2030-01-01T00:00:00Z'), 1893456000000);
  for (const value of [0, -1, NaN, null, 'soon', {}]) assert.equal(toTime(value), null);
});

test('numbers from the page are clamped, and inside a window they only grow', () => {
  const stream = parseStreamUsage({ session: { percentage: 900, resetsAt: NOW + HOUR }, weekly: { percentage: 'x' }, other: { percentage: 1 } }, NOW);
  assert.deepEqual(stream.limits, [{ key: 'session', label: 'Session', percent: 100, resetsAt: NOW + HOUR }]);
  assert.equal(parseStreamUsage({ session: { percentage: 5, resetsAt: NOW + 400 * DAY } }, NOW), null);
  const old = usage(50, 20), lower = parseStreamUsage({ session: { percentage: 45, resetsAt: old.limits[0].resetsAt + 1000 } }, NOW), fresh = parseStreamUsage({ session: { percentage: 1, resetsAt: NOW + 7 * HOUR } }, NOW);
  assert.equal(mergeStreamUsage(old, lower).limits[0].percent, 50);
  assert.equal(mergeStreamUsage(old, fresh).limits[0].percent, 1, 'a new window starts low');
  assert.equal(mergeStreamUsage(old, fresh).limits[1].percent, 20);
});

test('a window whose reset has passed counts as empty', () => {
  const item = { key: 'session', percent: 100, resetsAt: NOW - 1 };
  assert.deepEqual([current(item, NOW).percent, current(item, NOW - 10).percent], [0, 100]);
  assert.equal(roomOf(usage(100, 30, { sessionReset: NOW - 1 }), NOW).room, 70);
});

test('room is the tighter window; a full weekly limit is not hidden by a fresh session', () => {
  assert.deepEqual(roomOf(usage(10, 100), NOW), { room: 0, availableAt: NOW + 3 * DAY });
  assert.deepEqual(roomOf(usage(100, 100), NOW), { room: 0, availableAt: NOW + 3 * DAY });
  assert.equal(roomOf(null, NOW), null);
  const list = [usage(100, 10), usage(100, 100), usage(60, 10), usage(5, 100, { weeklyReset: NOW + HOUR }), null];
  assert.deepEqual([...list].sort((a, b) => compareRoom(a, b, NOW)).map(item => list.indexOf(item)), [2, 3, 0, 1, 4]);
});

test('forecasts: Claude\'s own estimate, recent pace, average pace, and silence when it is too early', () => {
  const at = (percent, samples = [], pace = null) => forecast({ ...usage(percent, 10), pace }, 'session', { now: NOW, samples });
  assert.equal(at(0).state, 'idle');
  assert.equal(at(100).state, 'full');
  assert.deepEqual(at(40), { state: 'lasts', projected: 67 });
  assert.equal(at(80).state, 'short', '80% after three of five hours');
  assert.equal(at(70, [{ key: 'session', at: NOW - 30 * MINUTE, percent: 70 }]).state, 'lasts', 'a pause counts');
  assert.deepEqual(at(50, [{ key: 'session', at: NOW - 30 * MINUTE, percent: 20 }]), { state: 'short', at: NOW + 50 * MINUTE });
  assert.equal(forecast(usage(2, 2, { sessionReset: NOW + 5 * HOUR - MINUTE }), 'session', { now: NOW }).state, 'early');
  const claimed = { ...usage(30, 10), pace: { runsOutAt: NOW + HOUR } }; claimed.limits[0].binding = true;
  assert.deepEqual(forecast(claimed, 'session', { now: NOW }), { state: 'short', at: NOW + HOUR });
  assert.equal(forecast({ limits: [] }, 'session', { now: NOW }), null);
});

test('the best account: most room, never a signed-out one, and only suggested when it helps', () => {
  const list = [account('a', usage(90, 10)), account('b', usage(20, 30)), account('c', usage(0, 0), { status: 'signed-out' }), account('d', null)];
  assert.equal(bestAccount(list, 'a', NOW).id, 'b');
  assert.equal(bestAccount([list[0], list[2], list[3]], 'a', NOW).id, 'd', 'unknown is better than nothing');
  assert.equal(bestAccount([list[0], account('e', usage(100, 10)), list[3]], 'a', NOW).id, 'd');
  assert.equal(bestAccount([list[0]], 'a', NOW), null);
  assert.equal(betterAccount(list, 'a', NOW).id, 'b');
  assert.equal(betterAccount([account('a', usage(50, 10)), list[1]], 'a', NOW), null, 'half full needs no advice');
  assert.equal(betterAccount([account('a', usage(80, 10)), account('b', usage(70, 10))], 'a', NOW), null, 'hardly better');
});

test('sorting, searching and names', () => {
  const list = [account('b10', usage(50, 0), { lastUsedAt: 1 }), account('b2', usage(10, 0), { lastUsedAt: 3 }), account('a', null, { lastUsedAt: 2, pinned: true, email: 'Ann@Example.com', plan: { name: 'Max 5x' } })];
  assert.deepEqual(sortAccounts(list, 'recent', NOW).map(item => item.id), ['a', 'b2', 'b10']);
  assert.deepEqual(sortAccounts(list, 'name', NOW).map(item => item.id), ['a', 'b2', 'b10']);
  assert.deepEqual(sortAccounts(list, 'room', NOW).map(item => item.id), ['a', 'b2', 'b10']);
  assert.deepEqual(searchAccounts(list, 'example MAX').map(item => item.id), ['a']);
  assert.equal(cleanLabel(' \u0000 a\n b '), 'a b');
  assert.equal(cleanLabel('😀'.repeat(50)), '😀'.repeat(40));
  assert.deepEqual(['Work Laptop', 'ann@example.com', '', '😀 x'].map(initials), ['WL', 'AN', '?', '😀X']);
});

test('plans from capabilities, tiers and Claude\'s own names', () => {
  assert.deepEqual([planFromLegacy('claude_max_5x'), planFromLegacy('claude_free'), planFromLegacy(undefined)], [{ id: 'max_5x', name: 'Max 5x' }, null, null]);
  const plan = extra => planOf({ capabilities: ['chat'], rate_limit_tier: 'default', ...extra })?.name;
  assert.equal(plan({}), 'Free');
  assert.equal(plan({ capabilities: ['claude_pro'] }), 'Pro');
  assert.equal(plan({ capabilities: ['claude_max'], rate_limit_tier: 'default_claude_max_20x', plan_display_name: 'Claude Max' }), 'Max 20x');
  assert.equal(plan({ capabilities: ['claude_max'], plan_display_name: 'Claude Max 5x' }), 'Max 5x');
  assert.equal(plan({ raven_type: 'enterprise' }), 'Enterprise');
  assert.equal(plan({ raven_type: 'team', plan_display_label: 'Team Premium' }), 'Team Premium');
  assert.equal(planOf(null), null);
});

test('alerts fire once per window and never for old news', () => {
  const me = account('me', usage(85, 10)), before = usage(70, 10), later = usage(85, 10);
  const first = usageAlerts({ account: me, previous: before, usage: later, seen: {}, threshold: 80, now: NOW });
  assert.deepEqual(first.alerts.map(item => item.kind), ['threshold']);
  assert.equal(usageAlerts({ account: me, previous: before, usage: later, seen: first.marks, threshold: 80, now: NOW }).alerts.length, 0);
  assert.equal(usageAlerts({ account: me, previous: null, usage: usage(100, 100), seen: {}, now: NOW }).alerts.length, 0, 'the first reading is not news');
  const full = usageAlerts({ account: me, previous: before, usage: usage(100, 10), seen: {}, threshold: 80, better: account('Spare', usage(0, 0)), now: NOW });
  assert.deepEqual(full.alerts.map(item => [item.kind, item.switchTo]), [['limit', 'Spare']], 'one alert, not two');
  const wobble = usage(100, 10, { sessionReset: NOW + 2 * HOUR + 900 });
  assert.equal(usageAlerts({ account: me, previous: before, usage: wobble, seen: full.marks, threshold: 80, now: NOW }).alerts.length, 0, 'reset times wobble by a second');
});

test('reset alerts: only windows that mattered, recently, with room left', () => {
  const ended = { sessionReset: NOW - MINUTE }, run = (value, extra) => resetAlerts({ accounts: [account('a', value, extra)], seen: {}, now: NOW }).alerts.length;
  assert.equal(run(usage(95, 10, ended)), 1);
  assert.equal(run(usage(40, 10, ended)), 0);
  assert.equal(run(usage(95, 100, ended)), 0, 'the weekly limit still blocks');
  assert.equal(run(usage(95, 10, { sessionReset: NOW - 13 * HOUR })), 0);
  assert.equal(run(usage(95, 10, ended), { status: 'signed-out' }), 0);
  const both = resetAlerts({ accounts: [account('a', usage(100, 100, { sessionReset: NOW - 1, weeklyReset: NOW - 1 }))], seen: {}, now: NOW });
  assert.equal(both.alerts[0].body, 'Its session and weekly limit has reset.');
  assert.equal(nextReset([account('a', usage(5, 10)), account('b', usage(0, 10, { sessionReset: NOW + 1 }))], NOW), NOW + 2 * HOUR, 'an unused window has nothing to announce');
  assert.deepEqual(pruneSeen({ a: NOW, b: NOW - 41 * DAY }, NOW), { a: NOW });
  assert.equal(signInAlerts({ accounts: [account('a', null, { status: 'soon', expiresAt: NOW + 2 * DAY }), account('b', null, { status: 'signed-out', signedOutAt: 5 }), account('c', null)], seen: {}, now: NOW }).alerts.length, 2);
});

test('cookies: the smallest swap, with same-named cookies set again and check cookies left alone', () => {
  const make = (name, value, extra = {}) => ({ name, value, domain: '.claude.ai', path: '/', secure: true, session: true, hostOnly: false, ...extra });
  const live = [make('sessionKey', 'a'), make('same', '1'), make('gone', '1', { path: '/sub' }), make('gone', '2'), make('cf_clearance', 'live'), make('stray', 'x')];
  const saved = [make('sessionKey', 'b'), make('same', '1'), make('gone', '2'), make('cf_clearance', 'old'), make('dead', '1', { session: false, expirationDate: 1000 })];
  const plan = planSwap(live, saved, NOW);
  assert.deepEqual(plan.remove.map(item => [item.name, item.path]), [['gone', '/sub'], ['stray', '/']]);
  assert.deepEqual(plan.set.map(item => item.name), ['sessionKey', 'gone'], 'removing by name also took the other one');
  assert.deepEqual(planSwap(saved.slice(0, 3), saved.slice(0, 3), NOW), { set: [], remove: [] });
  assert.deepEqual(toSetDetails(make('a', '1', { hostOnly: true, domain: 'claude.ai' })), { url: 'https://claude.ai/', name: 'a', value: '1', path: '/', secure: true, httpOnly: false, sameSite: 'unspecified' });
});

test('cookies: the header of an isolated request and what a reply changes', () => {
  const make = (name, value, extra = {}) => ({ name, value, domain: '.claude.ai', path: '/', secure: true, session: true, hostOnly: false, ...extra });
  const jar = [make('a', '1'), make('api', '2', { path: '/api' }), make('host', '3', { hostOnly: true, domain: 'www.claude.ai' }), make('old', '4', { session: false, expirationDate: 5 }), make('cf_clearance', 'saved')];
  assert.equal(cookieHeader(requestJar(jar, [make('cf_clearance', 'live'), make('sessionKey', 'never')]), 'https://claude.ai/api/account', NOW), 'api=2; a=1; cf_clearance=live');
  const url = 'https://claude.ai/api/x', at = line => parseSetCookie(line, url, NOW);
  assert.deepEqual([at('a=b=c; Path=/; Secure; HttpOnly; SameSite=None; Max-Age=60').value, at('a=1; Max-Age=60').expirationDate, at('a=1; Max-Age=60; Expires=Thu, 01 Jan 1970 00:00:00 GMT').expirationDate], ['b=c', NOW / 1000 + 60, NOW / 1000 + 60]);
  for (const bad of ['', '=x', 'a', 'a=1; Domain=evil.com', `a=${'x'.repeat(70000)}`, 'a\u0001=1']) assert.equal(at(bad), null, bad.slice(0, 20));
  const { cookies, changed } = applySetCookies(jar, ['a=9; Domain=claude.ai; Path=/; Secure', 'api=; Domain=claude.ai; Path=/api; Max-Age=0', 'cf_clearance=x; Domain=claude.ai'], url, NOW);
  assert.equal(changed, true);
  assert.deepEqual([cookies.find(item => item.name === 'a').value, cookies.some(item => item.name === 'api'), cookies.find(item => item.name === 'cf_clearance').value], ['9', false, 'saved']);
  assert.equal(applySetCookies(jar, ['a=1; Domain=claude.ai; Path=/; Secure'], url, NOW).changed, false);
});

test('only the sign-in cookie decides whether an account is still good', () => {
  const session = days => [{ name: 'sessionKey', expirationDate: (NOW + days * DAY) / 1000 }, { name: 'short', expirationDate: 1 }];
  assert.deepEqual([28, 2, -1].map(days => signInState(session(days), NOW).state), ['ok', 'soon', 'expired']);
  assert.deepEqual([signInState([], NOW).state, signInState([{ name: 'x' }], NOW).state], ['expired', 'unknown']);
});

test('settings survive damage, refuse nonsense and take over 1.x choices', () => {
  assert.deepEqual(cleanSettings(null), DEFAULT_SETTINGS);
  assert.equal(cleanSettings({ theme: 'neon', threshold: 81, keepAlive: 'yes' }).theme, 'dark');
  assert.equal(cleanSettings({ handoffPreset: 'gone' }).handoffPreset, 'handoff');
  const mine = [{ id: 'mine', name: ' Mine ', text: 'x' }, { id: 'bad id', name: 'x', text: 'x' }, { id: 'e', name: '', text: 'x' }];
  assert.deepEqual(cleanSettings({ customPrompts: mine, handoffPreset: 'mine' }).customPrompts, [{ id: 'mine', name: 'Mine', text: 'x' }]);
  assert.throws(() => patchSettings(DEFAULT_SETTINGS, { nope: 1 }));
  assert.notEqual(cleanSettings({}).customPrompts, cleanSettings({}).customPrompts);
  assert.deepEqual([settingsFromLegacy({ theme: 'claude-light' }).palette, settingsFromLegacy({ theme: 'midnight' }).theme, settingsFromLegacy({}).keepAlive], ['claude', 'dark', true]);
});

test('alert channels: real addresses only, and labels lose their mail address', () => {
  const good = { ntfy: { topic: 'abc_123' }, telegram: { token: '123456:ABCDEFGHIJKLMNOPQRSTUVWX', chat: '-1001' }, discord: { url: 'https://discord.com/api/webhooks/1/x' }, slack: { url: 'https://hooks.slack.com/services/T/B/x' }, webhook: { url: 'https://n8n.example.com/hook' } };
  const patterns = { ntfy: 'https://ntfy.sh/*', telegram: 'https://api.telegram.org/*', discord: 'https://discord.com/*', slack: 'https://hooks.slack.com/*', webhook: 'https://n8n.example.com/*' };
  const alert = { kind: 'limit', title: 'Full', body: 'It resets in 2 h.', account: 'a', window: 'session', percent: 100, resetsAt: NOW, at: NOW };
  for (const { id } of CHANNELS) {
    const config = cleanChannel(id, good[id]);
    assert.equal(channelPattern(id, config), patterns[id]);
    const { url, init } = buildAlert(id, config, alert);
    assert.ok(new URL(url).protocol === 'https:' && JSON.parse(init.body), id);
    assert.throws(() => cleanChannel(id, {}), id);
  }
  for (const [type, values] of [['discord', { url: 'https://discord.com.evil.example/api/webhooks/1' }], ['slack', { url: 'https://example.com' }], ['webhook', { url: 'http://example.com' }], ['webhook', { url: 'https://u:p@example.com' }], ['telegram', { token: '../x', chat: '1' }], ['ntfy', { topic: 'a b' }]]) assert.throws(() => cleanChannel(type, values), JSON.stringify(values));
  assert.deepEqual(JSON.parse(buildAlert('discord', good.discord, { ...alert, title: '@everyone' }).init.body).allowed_mentions, { parse: [] });
  assert.equal(publicLabel('Work (someone@example.com)'), 'Work (so…@example.com)');
});

test('words for times and sizes', () => {
  assert.deepEqual([compact(950), compact(200000), compact(1048576)], ['950', '200K', '1M']);
  assert.deepEqual([0, 59 * MINUTE, 90 * MINUTE, 12 * HOUR + MINUTE, 50 * HOUR, 9 * DAY].map(duration), ['0 min', '59 min', '1 h 30 min', '12 h', '2 d 2 h', '9 d']);
  assert.equal(resetText({ percent: 0, resetsAt: null }), 'Not started');
  assert.equal(resetText({ percent: 5, resetsAt: NOW + 10 }, NOW), 'Resets in a moment');
  assert.match(clock(NOW + 2 * DAY, NOW, 'en-GB'), /^Fri \d\d:\d\d$/);
  assert.deepEqual([999, 1500, 25000000].map(bytes), ['999 B', '1.5 KB', '25 MB']);
});

test('the settings know every preset, without loading the prompts themselves', () => {
  assert.deepEqual(PRESET_IDS, PRESETS.map(item => item.id));
});
