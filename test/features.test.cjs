'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const recurrence = require('../src/shared/recurrence.js');
const helpers = require('../src/shared/calendar-helpers.js');
const appearance = require('../src/main/appearance.cjs');
const preferences = require('../src/main/preferences.cjs');
const { createTaskIcs } = require('../src/main/ics-edit.cjs');
const ics = require('../src/main/ics.cjs');
const icsEdit = require('../src/main/ics-edit.cjs');
const dock = require('../src/main/window-dock.cjs');
const { migrateLegacyData, discoverPortableLegacyDirs } = require('../src/main/storage.cjs');

function localDateKey(date) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
}

test('task completion sinks below all unfinished entries regardless of time, kind or stability', () => {
  const day = new Date(2026, 11, 17).getTime();
  const items = [
    { id: 'done-early', kind: 'task', completed: true, allDay: true, title: '已完成' },
    { id: 'late', kind: 'task', completed: false, startMs: day + 3600000 * 18, title: '晚间任务' },
    { id: 'event', kind: 'event', completed: false, startMs: day + 3600000 * 9, title: '上午日程' },
    { id: 'done-late', kind: 'task', completed: true, startMs: day + 3600000 * 23, title: '很晚完成' },
    { id: 'open-all-day', kind: 'task', completed: false, allDay: true, title: '全天任务' },
    { id: 'early', kind: 'task', completed: false, startMs: day + 3600000 * 8, title: '早晨任务' },
  ];
  const sorted = helpers.sortDayItems(items, day);
  assert.deepEqual(sorted.map((item) => item.id), [
    'open-all-day', 'early', 'event', 'late', 'done-early', 'done-late',
  ]);
  const restored = sorted.map((item) => item.id === 'done-early'
    ? { ...item, completed: false, allDay: false, startMs: day + 3600000 * 7 }
    : item);
  const resorted = helpers.sortDayItems(restored, day);
  assert.deepEqual(resorted.map((item) => item.id), [
    'open-all-day', 'done-early', 'early', 'event', 'late', 'done-late',
  ]);
  // Sorting never mutates the cached input array.
  assert.equal(items[0].id, 'done-early');
});

test('ISO-8601 week numbers handle Monday/Sunday and year boundaries', () => {
  const cases = [
    ['2020-12-31', 53, 2020], ['2021-01-01', 53, 2020], ['2021-01-04', 1, 2021],
    ['2022-01-01', 52, 2021], ['2022-01-03', 1, 2022], ['2023-01-01', 52, 2022],
    ['2023-01-02', 1, 2023], ['2024-12-29', 52, 2024], ['2024-12-30', 1, 2025],
    ['2025-12-28', 52, 2025], ['2025-12-29', 1, 2026], ['2026-01-01', 1, 2026],
    ['2026-12-31', 53, 2026], ['2027-01-01', 53, 2026], ['2027-01-04', 1, 2027],
    ['2028-12-31', 52, 2028], ['2029-01-01', 1, 2029],
  ];
  for (const [key, week, weekYear] of cases) {
    const [y, m, d] = key.split('-').map(Number);
    assert.deepEqual(helpers.isoWeekInfo(new Date(y, m - 1, d)), { week, weekYear }, key);
  }
  // First visible row may start on Sunday, but its ISO label belongs to Monday.
  const sunday = new Date(2025, 11, 28);
  assert.equal(localDateKey(helpers.weekMondayInRow(sunday, 0)), '2025-12-29');
  const monday = new Date(2025, 11, 29);
  assert.equal(localDateKey(helpers.weekMondayInRow(monday, 1)), '2025-12-29');
  assert.equal(helpers.isoWeekInfo(helpers.weekMondayInRow(sunday, 0)).week, 1);
});

test('recurrence normalization and RRULE text follow FnCal service/web conventions', () => {
  const allDay = new Date(2026, 11, 17).getTime();
  const at = (y, m, d, h = 0, min = 0) => new Date(y, m, d, h, min).getTime();
  const rule = (input, start = allDay, overrides = {}) => recurrence.rruleText({
    recurrence: recurrence.normalizeRecurrence(input, start), start, allDay: true, ...overrides,
  });
  assert.equal(rule({ freq: 'daily' }), 'FREQ=DAILY');
  assert.equal(rule({ freq: 'daily', interval: 3 }, allDay, { allDay: false }), 'FREQ=DAILY;INTERVAL=3');
  assert.equal(rule({ freq: 'weekly', byWeekday: [5, 1, 3, 1], interval: 2 }),
    'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE,FR');
  assert.equal(rule({ freq: 'monthly', monthlyMode: 'date', interval: 1 }), 'FREQ=MONTHLY');
  assert.equal(rule({ freq: 'monthly', monthlyMode: 'weekday', monthlyNth: -1 }, at(2026, 11, 17)),
    'FREQ=MONTHLY;BYDAY=-1TH');
  assert.equal(rule({ freq: 'monthly', monthlyMode: 'weekday', monthlyNth: 2 }, at(2026, 11, 17)),
    'FREQ=MONTHLY;BYDAY=2TH');
  assert.equal(rule({ freq: 'yearly', interval: 2 }), 'FREQ=YEARLY;INTERVAL=2');
  assert.equal(rule({ freq: 'daily', count: 5, until: allDay, interval: 9999 }),
    'FREQ=DAILY;INTERVAL=999;COUNT=5');
  assert.equal(rule({ freq: 'daily', interval: 0 }, allDay, { allDay: false }), 'FREQ=DAILY');
  assert.equal(rule({ freq: 'daily', until: at(2026, 11, 31), count: 5 }, allDay, { allDay: false }),
    'FREQ=DAILY;COUNT=5');
  // The editor stores the chosen inclusive end date as local 23:59:59.999.
  const endOfDay = new Date(2026, 11, 31, 23, 59, 59, 999).getTime();
  assert.equal(rule({ freq: 'daily', until: endOfDay }), 'FREQ=DAILY;UNTIL=20261231');
  assert.equal(rule({ freq: 'daily', until: endOfDay }, allDay, { allDay: false }),
    'FREQ=DAILY;UNTIL=20261231T155959Z');
  // Timed weekly rules rotate like the server when DTSTART is UTC (16:30Z is
  // already Wednesday in UTC, Tuesday in this Asia/Shanghai test environment).
  const localLate = at(2026, 11, 17, 0, 30);
  assert.equal(rule({ freq: 'weekly', byWeekday: [3], wkst: 0 }, localLate, { allDay: false }),
    'FREQ=WEEKLY;BYDAY=TU');
  assert.equal(rule({ freq: 'weekly', byWeekday: [3], wkst: 0 }, at(2026, 11, 17, 9), { allDay: false }),
    'FREQ=WEEKLY;BYDAY=WE');
  assert.equal(rule({ freq: 'weekly' }, allDay, { allDay: false }), 'FREQ=WEEKLY;BYDAY=WE');
  assert.equal(recurrence.rruleText({ rruleRaw: ' FREQ=DAILY;COUNT=2 ', recurrence: { freq: 'yearly' } }),
    'FREQ=DAILY;COUNT=2');
  assert.equal(recurrence.rruleText({ recurrence: { freq: 'lunar' } }), 'FREQ=LUNAR');
});

test('recurrence presets, parsing and descriptions retain end conditions', () => {
  const start = new Date(2026, 11, 17, 9, 0).getTime(); // Thursday
  assert.equal(recurrence.matchPreset({ freq: 'weekly', byWeekday: [4] }, start), 'weekly');
  assert.equal(recurrence.matchPreset({ freq: 'weekly', byWeekday: [1, 2, 3, 4, 5] }, start), 'weekday');
  assert.equal(recurrence.matchPreset({ freq: 'daily', count: 4 }, start), 'custom');
  assert.equal(recurrence.matchPreset({ freq: 'monthly', monthlyMode: 'weekday' }, start), 'monthly');
  const parsed = recurrence.parseRrule('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH;COUNT=8', { startMs: start });
  assert.deepEqual(parsed, {
    freq: 'weekly', interval: 2, byWeekday: [1, 4], wkst: 0, monthlyMode: null, monthlyNth: null, count: 8, until: null,
  });
  assert.equal(recurrence.rruleText({ recurrence: parsed, start, allDay: false }), 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH;COUNT=8');
  assert.equal(recurrence.rruleText({ recurrence: recurrence.parseRrule('FREQ=MONTHLY;BYDAY=-1TH', { startMs: start }), start, allDay: false }),
    'FREQ=MONTHLY;BYDAY=-1TH');
  assert.equal(recurrence.rruleText({ recurrence: recurrence.normalizeRecurrence(recurrence.parseRrule('FREQ=YEARLY;UNTIL=20281231', { startMs: start, allDay: true }), start), start, allDay: true }),
    'FREQ=YEARLY;UNTIL=20281231');
  assert.equal(recurrence.parseRrule('FREQ=SECONDLY'), null);
  assert.equal(recurrence.describeRecurrence({ freq: 'daily', interval: 3, count: 5 }, start), '每 3 天，共 5 次');
  assert.match(recurrence.describeRecurrence({ freq: 'weekly', interval: 1, byWeekday: [1, 3] }, start), /每周 周一、周三/);
});

test('new VTODO includes canonical recurrence and repeat anchor', () => {
  const dueMs = new Date(2026, 11, 17, 9, 0).getTime();
  const raw = createTaskIcs({
    uid: 'repeat-create@fncal-desktop', title: '每周例会', allDay: false,
    dueDate: '2026-12-17', dueMs, recurrence: { freq: 'weekly', interval: 1, byWeekday: [4], wkst: 0 }, now: 1000,
  });
  assert.match(raw, /DUE:20261217T010000Z/);
  assert.match(raw, /RRULE:FREQ=WEEKLY;BYDAY=TH/);
  assert.match(raw, /X-FNCAL-REPEAT-ANCHOR:20261217T010000Z/);
  const daily = createTaskIcs({
    uid: 'daily-create@fncal-desktop', title: '每日打卡', dueDate: '2026-12-17', dueMs,
    recurrence: { freq: 'daily', interval: 2, count: 3 }, now: 1000,
  });
  assert.match(daily, /DUE;VALUE=DATE:20261217/);
  assert.match(daily, /RRULE:FREQ=DAILY;INTERVAL=2;COUNT=3/);
});

test('non-connection preferences keep legacy defaults and are preserved when the connection form omits them', () => {
  assert.deepEqual(preferences.normalizePreferences(null), { weekStart: 1, launchAtStartup: false });
  assert.deepEqual(preferences.normalizePreferences({ weekStart: 0, launchAtStartup: true }), { weekStart: 0, launchAtStartup: true });
  assert.deepEqual(preferences.normalizePreferences({ weekStart: 'bad', launchAtStartup: 0 }), { weekStart: 1, launchAtStartup: false });
  // Saving only connection fields must not reset weekStart or launchAtStartup.
  assert.deepEqual(
    preferences.mergePreferences({ serverUrl: 'https://fncal.example/', username: 'alice' }, { weekStart: 0, launchAtStartup: true }),
    { weekStart: 0, launchAtStartup: true },
  );
  // Legacy callers that still send these fields keep working.
  assert.deepEqual(
    preferences.mergePreferences({ weekStart: 1, launchAtStartup: false }, { weekStart: 0, launchAtStartup: true }),
    { weekStart: 1, launchAtStartup: false },
  );
  assert.deepEqual(preferences.validatePreferences({ weekStart: 0 }, { weekStart: 1, launchAtStartup: true }), { weekStart: 0, launchAtStartup: true });
  assert.deepEqual(preferences.validatePreferences({ launchAtStartup: false }, { weekStart: 0, launchAtStartup: true }), { weekStart: 0, launchAtStartup: false });
  assert.throws(() => preferences.validatePreferences({ weekStart: 2 }, {}), /一周开始/);
  assert.throws(() => preferences.validatePreferences({ launchAtStartup: 'yes' }, {}), /开机自动启动/);
});

test('appearance supports themes, week numbers, day pane toggle, and clamps or rejects bad opacity', () => {
  assert.deepEqual(appearance.normalizeAppearance({ theme: 'dark', opacity: '82.4' }), { theme: 'dark', opacity: 82, showWeek: true, showAgenda: false });
  assert.deepEqual(appearance.normalizeAppearance({ theme: 'unknown', opacity: 5 }), { theme: 'system', opacity: 70, showWeek: true, showAgenda: false });
  assert.deepEqual(appearance.normalizeAppearance({ theme: 'light', opacity: 90, showWeek: false }), { theme: 'light', opacity: 90, showWeek: false, showAgenda: false });
  assert.deepEqual(appearance.normalizeAppearance({ theme: 'light', opacity: 90, showAgenda: true }), { theme: 'light', opacity: 90, showWeek: true, showAgenda: true });
  assert.equal(appearance.normalizeAppearance({ showWeek: 'false' }).showWeek, true, 'legacy/invalid values default to visible');
  assert.equal(appearance.normalizeAppearance({ showAgenda: 'true' }).showAgenda, false, 'only an explicit boolean enables the day pane');
  assert.equal(appearance.normalizeOpacity(500), 100);
  assert.deepEqual(appearance.validateAppearance({ theme: 'light' }, { theme: 'dark', opacity: 85 }), { theme: 'light', opacity: 85, showWeek: true, showAgenda: false });
  assert.deepEqual(
    appearance.validateAppearance({ showWeek: false }, { theme: 'dark', opacity: 85, showWeek: true }),
    { theme: 'dark', opacity: 85, showWeek: false, showAgenda: false },
  );
  assert.deepEqual(
    appearance.validateAppearance({ showAgenda: true }, { theme: 'dark', opacity: 85, showWeek: true, showAgenda: false }),
    { theme: 'dark', opacity: 85, showWeek: true, showAgenda: true },
  );
  assert.deepEqual(
    appearance.validateAppearance({ showAgenda: false }, { theme: 'dark', opacity: 85, showWeek: true, showAgenda: true }),
    { theme: 'dark', opacity: 85, showWeek: true, showAgenda: false },
  );
  assert.throws(() => appearance.validateAppearance({ theme: 'neon' }, {}), /主题/);
  assert.throws(() => appearance.validateAppearance({ opacity: 69 }, {}), /不透明度/);
  assert.throws(() => appearance.validateAppearance({ opacity: 'abc' }, {}), /不透明度/);
  assert.throws(() => appearance.validateAppearance({ showWeek: 'yes' }, {}), /显示周次设置必须是开启或关闭/);
  assert.throws(() => appearance.validateAppearance({ showAgenda: 'yes' }, {}), /当日清单开关必须是开启或关闭/);
});

test('desktop docking snaps the visible card, not its transparent shadow, to work-area edges', () => {
  const work = { x: 0, y: 0, width: 1920, height: 1040 };
  // Outer window 380x660, transparent 10 DIP inset -> visible card 360x640.
  const nearLeft = { x: -2, y: 200, width: 380, height: 660 };
  const left = dock.snapBounds(nearLeft, work);
  assert.equal(left.snapped, true);
  assert.equal(left.horizontal, 'left');
  assert.equal(left.vertical, null);
  assert.deepEqual(left.bounds, { x: -10, y: 200, width: 380, height: 660 });
  assert.deepEqual(dock.visualBounds(left.bounds), { x: 0, y: 210, width: 360, height: 640 });
  const anchor = dock.anchorFromSnap(left, work, 7);
  assert.deepEqual(anchor, { horizontal: 'left', vertical: null, offsetX: 0, offsetY: 210, displayId: '7' });
  const restored = dock.boundsForDock(anchor, work, 380, 660);
  assert.deepEqual(restored, left.bounds);
  // Just outside the visible right/bottom edges snaps flush; moving further
  // than the threshold leaves free positioning untouched.
  const nearRightBottom = { x: 1920 - 380 - 10, y: 1040 - 660 + 12, width: 380, height: 660 };
  assert.deepEqual(dock.snapBounds(nearRightBottom, work).bounds, { x: 1550, y: 390, width: 380, height: 660 });
  assert.equal(dock.snapBounds({ x: 100, y: 100, width: 380, height: 660 }, work).snapped, false);
});

test('desktop docking handles negative multi-monitor coordinates and scaled DIP work areas', () => {
  // Secondary monitor to the left of primary, Windows scaling 150%:
  // physical 1920x1080 -> 1280x720 DIPs, work area x=-1280.
  const leftMonitor = { x: -1280, y: 0, width: 1280, height: 720 };
  const snap = dock.snapBounds({ x: -1280 + 6, y: 48, width: 380, height: 660 }, leftMonitor);
  assert.equal(snap.horizontal, 'left');
  assert.equal(snap.bounds.x, -1290);
  assert.equal(snap.bounds.y, 48);
  const anchor = dock.anchorFromSnap(snap, leftMonitor, 'DISPLAY-LEFT');
  assert.equal(anchor.offsetY, 58);
  const rescaled = { ...leftMonitor, width: 1600, height: 900 }; // e.g. changed to 125% scale
  const moved = dock.boundsForDock(anchor, rescaled, 380, 660);
  assert.deepEqual(dock.visualBounds(moved), { x: -1280, y: 58, width: 360, height: 640 });
  assert.deepEqual(dock.boundsForDock({ ...anchor, vertical: 'bottom' }, rescaled, 380, 660), { x: -1290, y: 250, width: 380, height: 660 });
  // If scaling makes the work area shorter than the widget, an anchored
  // horizontal edge still wins and the card stays at the top instead of
  // letting its edge fall outside the screen.
  const shortWorkArea = { ...leftMonitor, width: 960, height: 540 };
  const clamped = dock.boundsForDock(anchor, shortWorkArea, 380, 660);
  assert.deepEqual(dock.visualBounds(clamped), { x: -1280, y: 0, width: 360, height: 640 });
  // Saved bounds remain reachable across a monitor removal.
  assert.deepEqual(dock.normalizeSavedBounds({ x: -5000, y: 50, width: 380, height: 660 }, { x: 0, y: 0, width: 1920, height: 1040 }),
    { x: -288, y: 50, width: 380, height: 660 });
});

test('docked windows keep a breathing gap from the work-area edge', () => {
  const work = { x: 0, y: 0, width: 1920, height: 1040 };
  // Outer window 380x660, pad 10, gap 10: the visible card sits 10 DIP inside.
  const nearLeft = { x: -2, y: 200, width: 380, height: 660 };
  const left = dock.snapBounds(nearLeft, work, { gap: 10 });
  assert.equal(left.snapped, true);
  assert.equal(left.horizontal, 'left');
  assert.deepEqual(left.bounds, { x: 0, y: 200, width: 380, height: 660 });
  assert.deepEqual(dock.visualBounds(left.bounds), { x: 10, y: 210, width: 360, height: 640 });
  const anchor = dock.anchorFromSnap(left, work, 7);
  assert.deepEqual(anchor, { horizontal: 'left', vertical: null, offsetX: 10, offsetY: 210, displayId: '7' });
  assert.deepEqual(dock.boundsForDock(anchor, work, 380, 660, { gap: 10 }), left.bounds);
  // A card flush with the right/bottom screen border snaps inward by the gap.
  const flushRightBottom = { x: 1920 - 380 + 10, y: 1040 - 660 + 10, width: 380, height: 660 };
  const rightBottom = dock.snapBounds(flushRightBottom, work, { gap: 10 });
  assert.equal(rightBottom.horizontal, 'right');
  assert.equal(rightBottom.vertical, 'bottom');
  assert.deepEqual(dock.visualBounds(rightBottom.bounds), { x: 1550, y: 390, width: 360, height: 640 });
  assert.equal(1920 - (1550 + 360), 10);
  assert.equal(1040 - (390 + 640), 10);
  const restored = dock.boundsForDock(dock.anchorFromSnap(rightBottom, work, 1), work, 380, 660, { gap: 10 });
  assert.deepEqual(restored, rightBottom.bounds);
  // Real 150% display geometry (2560x1392 DIP work area, 974x774 window docked right/top).
  const big = { x: 0, y: 0, width: 2560, height: 1392 };
  const bigBounds = dock.boundsForDock({ horizontal: 'right', vertical: 'top', offsetX: 1606, offsetY: 0, displayId: '1' }, big, 974, 774, { gap: 10 });
  assert.deepEqual(bigBounds, { x: 1586, y: 0, width: 974, height: 774 });
  assert.deepEqual(dock.visualBounds(bigBounds), { x: 1596, y: 10, width: 954, height: 754 });
  // Free-side offsets are clamped inside the gap too.
  const free = dock.boundsForDock({ horizontal: null, vertical: 'top', offsetX: 0, offsetY: 0, displayId: '1' }, work, 380, 660, { gap: 10 });
  assert.equal(dock.visualBounds(free).x, 10);
  // When the card fills the work area the gap shrinks to zero so it stays on screen.
  const exact = { x: 0, y: 0, width: 340, height: 620 };
  assert.deepEqual(dock.visualBounds(dock.boundsForDock({ horizontal: 'right', vertical: 'bottom' }, exact, 360, 640, { gap: 10 })), { x: 0, y: 0, width: 340, height: 620 });
  // A gap larger than half the free travel is capped so opposite edges still fit.
  const halfClamped = dock.boundsForDock({ horizontal: 'left', vertical: 'top' }, { x: 0, y: 0, width: 360, height: 640 }, 360, 640, { gap: 10 });
  assert.deepEqual(dock.visualBounds(halfClamped), { x: 10, y: 10, width: 340, height: 620 });
});

test('dock snapping keeps its edge threshold symmetric and prefers the current side on a tie', () => {
  const work = { x: 0, y: 0, width: 1920, height: 1040 };
  // 15 DIP past the left edge (outer x = -25, visible card at -15): still caught.
  const pastEdge = dock.snapBounds({ x: -25, y: 200, width: 380, height: 660 }, work, { gap: 10 });
  assert.equal(pastEdge.snapped, true);
  assert.equal(pastEdge.horizontal, 'left');
  assert.equal(dock.visualBounds(pastEdge.bounds).x, 10);
  // 25 DIP inside (visible card at 25): outside the 20 DIP zone, stays free.
  const inside = dock.snapBounds({ x: 15, y: 200, width: 380, height: 660 }, work, { gap: 10 });
  assert.equal(inside.horizontal, null);
  // A card as wide as the work area minus the gap is equidistant from both
  // edges; the tie keeps the side the window is already docked to.
  const narrow = { x: 0, y: 0, width: 400, height: 1040 };
  const tied = { x: 0, y: 200, width: 400, height: 660 };
  assert.equal(dock.snapBounds(tied, narrow, { gap: 10, preferHorizontal: 'left' }).horizontal, 'left');
  assert.equal(dock.snapBounds(tied, narrow, { gap: 10, preferHorizontal: 'right' }).horizontal, 'right');
});

test('re-anchoring keeps docked sides and free-axis positions across work-area changes and resizes', () => {
  const big = { x: 0, y: 0, width: 2560, height: 1392 };
  const small = { x: 0, y: 0, width: 1366, height: 728 };
  const stored = { horizontal: 'right', vertical: 'bottom', offsetX: 1070, offsetY: 762, displayId: '1' };
  const start = dock.boundsForDock(stored, big, 1500, 640, { pad: 10, gap: 10 });
  assert.deepEqual(start, { x: 1060, y: 752, width: 1500, height: 640 });
  // A work area narrower than the window must not drop the right/bottom sides.
  const shrunk = dock.reanchorBounds(stored, small, start, { pad: 10, gap: 10 });
  assert.deepEqual(shrunk.bounds, { x: -10, y: 88, width: 1500, height: 640 });
  assert.equal(shrunk.anchor.horizontal, 'right');
  assert.equal(shrunk.anchor.vertical, 'bottom');
  assert.deepEqual(dock.boundsForDock(shrunk.anchor, big, 1500, 640, { pad: 10, gap: 10 }), start);
  // Resizing the unanchored (west) edge of a bottom-docked window keeps the new
  // left edge instead of snapping back to the stale offsetX.
  const work = { x: 0, y: 0, width: 1920, height: 1040 };
  const bottomDocked = { horizontal: null, vertical: 'bottom', offsetX: 410, offsetY: 410, displayId: '1' };
  const resized = dock.reanchorBounds(bottomDocked, work, { x: 500, y: 400, width: 780, height: 640 }, { pad: 10, gap: 10 });
  assert.deepEqual(resized.bounds, { x: 500, y: 400, width: 780, height: 640 });
  assert.equal(resized.anchor.horizontal, null);
  assert.equal(resized.anchor.offsetX, 510);
  assert.equal(resized.anchor.vertical, 'bottom');
  // An exact-fit card is equidistant from both edges; a right-docked window
  // stays right-docked (and returns to the right side when the screen grows).
  const narrow = { x: 0, y: 0, width: 1366, height: 1040 };
  const rightDocked = { horizontal: 'right', vertical: null, offsetX: 496, offsetY: 410, displayId: '1' };
  const full = dock.reanchorBounds(rightDocked, narrow, { x: 0, y: 400, width: 1366, height: 640 }, { pad: 10, gap: 10 });
  assert.deepEqual(full.bounds, { x: 0, y: 400, width: 1366, height: 640 });
  assert.equal(full.anchor.horizontal, 'right');
  assert.equal(dock.boundsForDock(full.anchor, work, 1366, 640, { pad: 10, gap: 10 }).x, 554);
});

test('server-archived recurring occurrences are displayed directly without client history helpers', () => {
  assert.equal(ics.findArchivedOccurrence, undefined, 'client no longer searches for server archives');
  assert.equal(icsEdit.createHistoryTaskIcs, undefined, 'client no longer writes history VTODOs');
  const archive = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VTODO',
    'UID:arch-1@caldav.local', 'DUE;VALUE=DATE:20261222', 'SUMMARY:每日打卡',
    'STATUS:COMPLETED', 'COMPLETED:20261220T081530Z', 'PERCENT-COMPLETE:100',
    'X-FNCAL-ARCHIVED-OCCURRENCE:1', 'X-FNCAL-NEXT-OCCURRENCE-ID:master-1',
    'END:VTODO', 'END:VCALENDAR', '',
  ].join('\r\n');
  const calendar = { id: 'tasks', color: '#3171e0' };
  const items = ics.extractComponents(archive, calendar, '/cal/tasks/arch-1.ics');
  assert.equal(items.length, 1);
  assert.equal(items[0].uid, 'arch-1@caldav.local');
  assert.equal(items[0].completed, true);
  assert.equal(items[0].startDate, '2026-12-22');
  assert.equal('historyOf' in items[0], false, 'retired history field is not exposed to the UI');
});

test('legacy data migration preserves server URL, cache and outbox without overwriting current data', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fncal-migrate-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const oldA = path.join(root, 'old-a');
  const oldB = path.join(root, 'old-b');
  const target = path.join(root, 'current');
  fs.mkdirSync(oldA, { recursive: true });
  fs.mkdirSync(oldB, { recursive: true });
  const hash = 'a'.repeat(24);
  fs.writeFileSync(path.join(oldB, 'config.json'), JSON.stringify({ serverUrl: 'https://old-b.example/' }));
  fs.writeFileSync(path.join(oldB, 'cache.json'), '{"resources":["b"]}');
  fs.writeFileSync(path.join(oldB, `outbox-${hash}.json`), '{"entries":[1]}');
  fs.writeFileSync(path.join(oldA, 'config.json'), JSON.stringify({ serverUrl: 'https://old-a.example/' }));
  fs.writeFileSync(path.join(oldA, 'cache.json'), '{"resources":["a"]}');
  fs.copyFileSync(path.join(oldB, `outbox-${hash}.json`), path.join(oldA, `outbox-${hash}.json`));
  const first = migrateLegacyData({ targetDir: target, legacyDirs: [oldA, oldB] });
  assert.deepEqual(first.copied.map((item) => item.name).sort(), ['cache.json', 'config.json', `outbox-${hash}.json`]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(target, 'config.json'), 'utf8')).serverUrl, 'https://old-a.example/');
  assert.equal(fs.readFileSync(path.join(target, 'cache.json'), 'utf8'), '{"resources":["a"]}');
  assert.equal(fs.readFileSync(path.join(target, `outbox-${hash}.json`), 'utf8'), '{"entries":[1]}');
  // A newer version's existing config/cache/outbox must never be replaced or
  // merged with a sibling's stale data.
  fs.writeFileSync(path.join(target, 'config.json'), JSON.stringify({ serverUrl: 'https://new.example/', schemaVersion: 4 }));
  fs.writeFileSync(path.join(target, 'cache.json'), '{"resources":["new"]}');
  fs.writeFileSync(path.join(target, `outbox-${hash}.json`), '{"entries":[2]}');
  assert.deepEqual(migrateLegacyData({ targetDir: target, legacyDirs: [oldA, oldB] }).copied, []);
  assert.equal(JSON.parse(fs.readFileSync(path.join(target, 'config.json'), 'utf8')).serverUrl, 'https://new.example/');
  assert.equal(fs.readFileSync(path.join(target, 'cache.json'), 'utf8'), '{"resources":["new"]}');
  assert.equal(fs.readFileSync(path.join(target, `outbox-${hash}.json`), 'utf8'), '{"entries":[2]}');
});

test('portable migration discovers sibling FnCal folders but skips the active folder itself', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fncal-siblings-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const name of ['FnCal Desktop-win32-x64', 'FnCal Desktop-win32-x64 (1)', 'unrelated']) {
    fs.mkdirSync(path.join(root, name), { recursive: true });
  }
  const own = path.join(root, 'FnCal Desktop-win32-x64 (1)');
  const found = discoverPortableLegacyDirs(own, fs).map((dir) => path.relative(root, dir));
  assert.ok(found.includes(path.join('FnCal Desktop-win32-x64', 'data')));
  assert.ok(found.includes('FnCal Desktop-win32-x64'));
  assert.ok(!found.some((dir) => dir.startsWith('FnCal Desktop-win32-x64 (1)')));
  assert.ok(!found.some((dir) => dir.startsWith('unrelated')));
});

test('an unconfigured placeholder profile is replaced by the configured portable account and backed up', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fncal-placeholder-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const target = path.join(root, 'appdata-profile');
  const emptyProfile = path.join(root, 'empty-profile');
  const portable = path.join(root, 'portable-data');
  fs.mkdirSync(target, { recursive: true });
  fs.mkdirSync(emptyProfile, { recursive: true });
  fs.mkdirSync(portable, { recursive: true });
  // Stale first-run placeholder in %APPDATA% with its own credential-store key.
  fs.writeFileSync(path.join(target, 'config.json'), JSON.stringify({ schemaVersion: 3, serverUrl: '', username: '' }));
  fs.writeFileSync(path.join(target, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: 'stale-placeholder-key' } }));
  // An unrelated empty profile appears before the real portable data.
  fs.writeFileSync(path.join(emptyProfile, 'config.json'), JSON.stringify({ schemaVersion: 3, serverUrl: '' }));
  // The real account still lives in the portable data folder.
  const configured = {
    schemaVersion: 3, serverUrl: 'https://fncal.example/', username: 'demo-user',
    passwordEnc: 'c2VhbGVk', appearance: { theme: 'dark', opacity: 82, showWeek: true },
  };
  fs.writeFileSync(path.join(portable, 'config.json'), JSON.stringify(configured));
  fs.writeFileSync(path.join(portable, 'cache.json'), '{"cached":true}');
  fs.writeFileSync(path.join(portable, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: 'portable-account-key' } }));
  const hash = 'b'.repeat(24);
  fs.writeFileSync(path.join(portable, `outbox-${hash}.json`), '{"entries":[1]}');
  const result = migrateLegacyData({ targetDir: target, legacyDirs: [emptyProfile, portable] });
  assert.equal(result.replacedPlaceholder, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(target, 'config.json'), 'utf8')), configured);
  assert.equal(fs.readFileSync(path.join(target, 'cache.json'), 'utf8'), '{"cached":true}');
  assert.equal(fs.readFileSync(path.join(target, `outbox-${hash}.json`), 'utf8'), '{"entries":[1]}');
  // The sealing key travels with the sealed password and the stale one is kept.
  assert.equal(JSON.parse(fs.readFileSync(path.join(target, 'Local State'), 'utf8')).os_crypt.encrypted_key, 'portable-account-key');
  assert.equal(JSON.parse(fs.readFileSync(path.join(target, 'Local State.bak'), 'utf8')).os_crypt.encrypted_key, 'stale-placeholder-key');
  // The previous placeholder is preserved as a backup.
  assert.equal(JSON.parse(fs.readFileSync(path.join(target, 'config.json.bak'), 'utf8')).serverUrl, '');
  // Running again keeps the configured account untouched.
  const second = migrateLegacyData({ targetDir: target, legacyDirs: [emptyProfile, portable] });
  assert.deepEqual(second.copied, []);
  assert.equal(second.replacedPlaceholder, false);
});
