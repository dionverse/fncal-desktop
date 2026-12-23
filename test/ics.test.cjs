'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseICS,
  extractComponents,
  parseDateTimeValue,
  parseDurationToMs,
  normalizeManualColor,
  unfoldLines,
} = require('../src/main/ics.cjs');
const icsEdit = require('../src/main/ics-edit.cjs');

const CALENDAR = {
  id: '/calendars/caldav/events/',
  displayName: '工作',
  color: '#3171E0',
};

const SAMPLE = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'CALSCALE:GREGORIAN',
  'BEGIN:VEVENT',
  'UID:evt-allday',
  'DTSTART;VALUE=DATE:20261224',
  'DTEND;VALUE=DATE:20261226',
  'SUMMARY:年终结算',
  'DESCRIPTION:第一行\\n第二行',
  'X-FNCAL-COLOR:#d73b3c',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:evt-tz',
  'DTSTART;TZID=Asia/Shanghai:20261225T090000',
  'DURATION:PT1H30M',
  'SUMMARY:折叠的标',
  ' 题',
  'LOCATION:会议室A',
  'BEGIN:VALARM',
  'ACTION:DISPLAY',
  'TRIGGER:-PT15M',
  'DESCRIPTION:不应覆盖事件描述',
  'DURATION:PT5M',
  'END:VALARM',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:evt-utc',
  'DTSTART:20261225T090000Z',
  'DTEND:20261225T100000Z',
  'SUMMARY:跨区会议',
  'CATEGORIES:工作,重要',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:evt-repeat',
  'RECURRENCE-ID:20261226T010000Z',
  'DTSTART:20261226T030000Z',
  'DTEND:20261226T033000Z',
  'SUMMARY:重复实例',
  'END:VEVENT',
  'BEGIN:VTODO',
  'UID:task-allday',
  'DUE;VALUE=DATE:20261217',
  'SUMMARY:物资采购',
  'STATUS:NEEDS-ACTION',
  'END:VTODO',
  'BEGIN:VTODO',
  'UID:task-timed',
  'DUE:20261220T060000Z',
  'SUMMARY:已完成的测试任务',
  'STATUS:COMPLETED',
  'PRIORITY:1',
  'END:VTODO',
  'END:VCALENDAR',
].join('\r\n');

test('unfoldLines joins folded lines and normalizes line endings', () => {
  assert.equal(unfoldLines('SUMMARY:折叠的标\r\n 题\rDESCRIPTION:a\\nb'), 'SUMMARY:折叠的标题\nDESCRIPTION:a\\nb');
});

test('parseICS reads VEVENT and VTODO while ignoring VALARM properties', () => {
  const { events, tasks } = parseICS(SAMPLE);
  assert.equal(events.length, 4);
  assert.equal(tasks.length, 2);
  assert.equal(events[1].props.find((p) => p.name === 'DESCRIPTION'), undefined);
  assert.ok(events[1].props.some((p) => p.name === 'SUMMARY' && p.value === '折叠的标题'));
});

test('extractComponents maps all-day events, time zones, durations and manual colors', () => {
  const items = extractComponents(SAMPLE, CALENDAR, '/calendars/caldav/events/evt.ics');
  const events = items.filter((item) => item.kind === 'event');
  const tasks = items.filter((item) => item.kind === 'task');

  const allDay = events[0];
  assert.equal(allDay.uid, 'evt-allday');
  assert.equal(allDay.title, '年终结算');
  assert.equal(allDay.allDay, true);
  assert.equal(allDay.startDate, '2026-12-24');
  assert.equal(allDay.endDateExclusive, '2026-12-26');
  assert.equal(allDay.notes, '第一行\n第二行');
  assert.equal(allDay.color, '#D73B3C');
  assert.equal(allDay.colorOverride, true);
  assert.equal(allDay.manualColor, '#D73B3C');

  const zoned = events[1];
  assert.equal(zoned.title, '折叠的标题');
  assert.equal(zoned.startMs, Date.UTC(2026, 11, 25, 1, 0, 0));
  assert.equal(zoned.endMs - zoned.startMs, 90 * 60 * 1000);
  assert.equal(zoned.allDay, false);
  assert.equal(zoned.location, '会议室A');
  assert.equal(zoned.color, '#3171E0');
  assert.equal(zoned.colorOverride, false);
  assert.deepEqual(zoned.categories, []);

  const utc = events[2];
  assert.equal(utc.startMs, Date.UTC(2026, 11, 25, 9, 0, 0));
  assert.equal(utc.endMs, Date.UTC(2026, 11, 25, 10, 0, 0));
  assert.deepEqual(utc.categories, ['工作', '重要']);

  const repeated = events[3];
  assert.equal(repeated.recurringInstance, true);
  assert.notEqual(repeated.id, utc.id);
  assert.equal(repeated.endMs - repeated.startMs, 30 * 60 * 1000);

  const taskAllDay = tasks[0];
  assert.equal(taskAllDay.completed, false);
  assert.equal(taskAllDay.allDay, true);
  assert.equal(taskAllDay.startDate, '2026-12-17');
  assert.equal(taskAllDay.endDateExclusive, '2026-12-18');
  assert.equal(taskAllDay.title, '物资采购');

  const taskTimed = tasks[1];
  assert.equal(taskTimed.completed, true);
  assert.equal(taskTimed.priority, 1);
  assert.equal(taskTimed.allDay, false);
  assert.equal(taskTimed.startMs, Date.UTC(2026, 11, 20, 6, 0, 0));
});

test('date-time helpers parse UTC, offsets, floating values and all-day dates', () => {
  assert.deepEqual(parseDateTimeValue('20261224', { VALUE: 'DATE' }), {
    allDay: true, dateKey: '2026-12-24', ms: new Date(2026, 11, 24).getTime(),
  });
  assert.equal(parseDateTimeValue('20261225T090000Z').ms, Date.UTC(2026, 11, 25, 9, 0, 0));
  assert.equal(parseDateTimeValue('20261225T090000+0800').ms, Date.UTC(2026, 11, 25, 1, 0, 0));
  assert.equal(parseDateTimeValue('20261225T090000', { TZID: 'Asia/Shanghai' }).ms, Date.UTC(2026, 11, 25, 1, 0, 0));
  assert.equal(parseDateTimeValue('not-a-date'), null);
});

test('durations support weeks, days and time components', () => {
  assert.equal(parseDurationToMs('PT1H30M'), 5400000);
  assert.equal(parseDurationToMs('P1D'), 86400000);
  assert.equal(parseDurationToMs('-PT15M'), -900000);
  assert.equal(parseDurationToMs('P1W2D'), 9 * 86400000);
});

test('manual colors are limited to named palette values or hex colors', () => {
  assert.equal(normalizeManualColor('red'), '#d73b3c');
  assert.equal(normalizeManualColor('#abc'), '#AABBCC');
  assert.equal(normalizeManualColor('"#112233"'), '#112233');
  assert.equal(normalizeManualColor('url(javascript:alert(1))'), null);
});

test('setMasterProps edits a VEVENT nested inside VCALENDAR and leaves sibling events intact', () => {
  const updated = icsEdit.setMasterProps(SAMPLE, 'VEVENT', {
    SUMMARY: '修改后的年会',
    LOCATION: '新地点',
  }, ['DESCRIPTION']);
  const { events, tasks } = parseICS(updated);
  assert.equal(events.length, 4);
  assert.equal(events[0].props.find((p) => p.name === 'SUMMARY').value, '修改后的年会');
  assert.equal(events[0].props.find((p) => p.name === 'LOCATION').value, '新地点');
  assert.equal(events[0].props.find((p) => p.name === 'DESCRIPTION'), undefined);
  assert.equal(events[1].props.find((p) => p.name === 'SUMMARY').value, '折叠的标题');
  assert.equal(tasks.length, 2);
});

test('setMasterProps edits a newly created event with one VEVENT inside VCALENDAR', () => {
  const raw = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    'UID:fresh-event',
    'DTSTAMP:20261216T114001Z',
    'DTSTART;VALUE=DATE:20261218',
    'DTEND;VALUE=DATE:20261219',
    'SUMMARY:新建日程',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n') + '\r\n';
  const updated = icsEdit.setMasterProps(raw, 'VEVENT', {
    SUMMARY: '新建日程（已修改）',
    DTSTART: 'DTSTART;VALUE=DATE:20261219',
    DTEND: 'DTEND;VALUE=DATE:20261220',
  }, ['DESCRIPTION', 'LOCATION', 'X-FNCAL-COLOR']);
  const items = extractComponents(updated, CALENDAR, '/calendars/caldav/events/fresh.ics');
  assert.equal(items.length, 1);
  assert.equal(items[0].uid, 'fresh-event');
  assert.equal(items[0].title, '新建日程（已修改）');
  assert.equal(items[0].startDate, '2026-12-19');
  assert.equal(items[0].endDateExclusive, '2026-12-20');
  assert.ok(updated.endsWith('END:VCALENDAR\r\n'));
});
