'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {
  discoverCalendars,
  fetchRange,
  normalizeServerUrl,
} = require('../src/main/caldav.cjs');

const EXPECTED_AUTH = 'Basic ' + Buffer.from('caldav:secret').toString('base64');
const EVENTS_ICS = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'BEGIN:VEVENT',
  'UID:event-1',
  'DTSTART:20261225T010000Z',
  'DTEND:20261225T020000Z',
  'SUMMARY:年终 & 周会',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');
const TASKS_ICS = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'BEGIN:VTODO',
  'UID:task-1',
  'DUE;VALUE=DATE:20261224',
  'SUMMARY:检查 NAS 备份',
  'END:VTODO',
  'END:VCALENDAR',
].join('\r\n');

function multistatus(xml) {
  return `<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:ical="http://apple.com/ns/ical/">${xml}</d:multistatus>`;
}

function xmlResponse(href, props) {
  return `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${props}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
}

function createMockServer(requests) {
  return http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      requests.push({ method: req.method, url: req.url, body, auth: req.headers.authorization });
      if (req.headers.authorization !== EXPECTED_AUTH) {
        res.writeHead(401, { 'Content-Type': 'text/plain', 'WWW-Authenticate': 'Basic realm="FnCal"' });
        res.end('Unauthorized');
        return;
      }
      const send = (xml) => {
        res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
        res.end(xml);
      };
      if (req.method === 'PROPFIND' && req.url === '/') {
        send(multistatus(xmlResponse('/', '<d:current-user-principal><d:href>/principals/caldav/</d:href></d:current-user-principal>')));
        return;
      }
      if (req.method === 'PROPFIND' && req.url === '/principals/caldav/') {
        send(multistatus(xmlResponse('/principals/caldav/', '<c:calendar-home-set><d:href>/calendars/caldav/</d:href></c:calendar-home-set>')));
        return;
      }
      if (req.method === 'PROPFIND' && req.url === '/calendars/caldav/') {
        const home = xmlResponse('/calendars/caldav/', '<d:resourcetype><d:collection/></d:resourcetype>');
        const events = xmlResponse('/calendars/caldav/events/', [
          '<d:resourcetype><d:collection/><c:calendar/></d:resourcetype>',
          '<d:displayname>工作 &amp; 日程</d:displayname>',
          '<ical:calendar-color>#FF6B6BFF</ical:calendar-color>',
          '<ical:calendar-order>1</ical:calendar-order>',
          '<c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set>',
        ].join(''));
        const tasks = xmlResponse('/calendars/caldav/tasks/', [
          '<d:resourcetype><d:collection/><c:calendar/></d:resourcetype>',
          '<d:displayname>任务</d:displayname>',
          '<ical:calendar-color>#00897B</ical:calendar-color>',
          '<ical:calendar-order>2</ical:calendar-order>',
          '<c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set>',
        ].join(''));
        send(multistatus(home + events + tasks));
        return;
      }
      if (req.method === 'REPORT' && req.url === '/calendars/caldav/events/') {
        const response = xmlResponse('/calendars/caldav/events/event-1.ics', `<d:getetag>"e1"</d:getetag><c:calendar-data><![CDATA[${EVENTS_ICS}]]></c:calendar-data>`);
        send(multistatus(response));
        return;
      }
      if (req.method === 'REPORT' && req.url === '/calendars/caldav/tasks/') {
        const response = xmlResponse('/calendars/caldav/tasks/task-1.ics', `<d:getetag>"t1"</d:getetag><c:calendar-data>${TASKS_ICS.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</c:calendar-data>`);
        send(multistatus(response));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });
}

test('normalizeServerUrl validates schemes and strips credentials, query and hash', () => {
  assert.equal(normalizeServerUrl('nas.example.com:10086'), 'https://nas.example.com:10086/');
  assert.equal(normalizeServerUrl('http://user:pass@127.0.0.1:5288/path?x=1#frag'), 'http://127.0.0.1:5288/path');
  assert.throws(() => normalizeServerUrl('ftp://nas.example.com'), /只支持 http:\/\/ 或 https:\/\//);
  assert.throws(() => normalizeServerUrl(''), /请填写/);
});

test('fetchRange discovers calendars and requests raw VEVENT and VTODO reports', async (t) => {
  const requests = [];
  const server = createMockServer(requests);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const port = server.address().port;
  const range = { startMs: Date.UTC(2026, 11, 1), endMs: Date.UTC(2027, 0, 1) };

  const result = await fetchRange({
    serverUrl: `http://127.0.0.1:${port}/`,
    username: 'caldav',
    password: 'secret',
  }, range);

  assert.equal(result.calendars.length, 2);
  assert.deepEqual(result.calendars.map((c) => c.displayName), ['工作 & 日程', '任务']);
  assert.deepEqual(result.calendars.map((c) => c.components), [['VEVENT'], ['VTODO']]);
  assert.equal(result.items.length, 2);

  const event = result.items.find((item) => item.kind === 'event');
  assert.equal(event.title, '年终 & 周会');
  assert.equal(event.color, '#FF6B6BFF');
  assert.equal(event.startMs, Date.UTC(2026, 11, 25, 1, 0, 0));
  assert.equal(event.endMs, Date.UTC(2026, 11, 25, 2, 0, 0));

  const task = result.items.find((item) => item.kind === 'task');
  assert.equal(task.title, '检查 NAS 备份');
  assert.equal(task.allDay, true);
  assert.equal(task.startDate, '2026-12-24');
  assert.equal(task.color, '#00897B');

  const reports = requests.filter((r) => r.method === 'REPORT');
  assert.equal(reports.length, 2);
  for (const report of reports) {
    assert.equal(report.auth, EXPECTED_AUTH);
    assert.match(report.body, /<D:getetag\/><C:calendar-data\/>/);
    assert.doesNotMatch(report.body, /<C:expand\b/, 'raw resources are expanded locally to keep all-day dates and metadata intact');
    assert.match(report.body, /<C:time-range start="20261201T000000Z" end="20270101T000000Z"\/>/);
  }
  assert.match(reports.find((r) => r.url.endsWith('events/')).body, /<C:comp-filter name="VEVENT">/);
  assert.match(reports.find((r) => r.url.endsWith('tasks/')).body, /<C:comp-filter name="VTODO">/);
  assert.equal(result.range.startMs, range.startMs);
  assert.equal(result.range.endMs, range.endMs);
});

test('fetchRange expands raw recurring resources locally and preserves master and override colors', async (t) => {
  const requests = [];
  const expanded = [
    'BEGIN:VCALENDAR', 'VERSION:2.0',
    'BEGIN:VEVENT', 'UID:weekly-1', 'RECURRENCE-ID:20261205T020000Z', 'DTSTART:20261205T020000Z', 'DTEND:20261205T030000Z', 'SUMMARY:周末读书会', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:weekly-1', 'RECURRENCE-ID:20261212T020000Z', 'DTSTART:20261212T020000Z', 'DTEND:20261212T030000Z', 'SUMMARY:周末读书会（改期）', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:weekly-1', 'RECURRENCE-ID:20261219T020000Z', 'DTSTART:20261219T020000Z', 'DTEND:20261219T030000Z', 'SUMMARY:周末读书会', 'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  const unexpanded = [
    'BEGIN:VCALENDAR', 'VERSION:2.0',
    'BEGIN:VEVENT', 'UID:weekly-1', 'DTSTART:20261205T020000Z', 'DTEND:20261205T030000Z', 'RRULE:FREQ=WEEKLY;COUNT=3', 'SUMMARY:周末读书会', 'X-FNCAL-COLOR:violet', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:weekly-1', 'RECURRENCE-ID:20261212T020000Z', 'DTSTART:20261212T020000Z', 'DTEND:20261212T030000Z', 'SUMMARY:周末读书会（改期）', 'X-FNCAL-COLOR:teal', 'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      requests.push({ method: req.method, url: req.url, body });
      const send = (xml) => {
        res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
        res.end(multistatus(xml));
      };
      if (req.method === 'PROPFIND' && req.url === '/') {
        send(xmlResponse('/', '<d:current-user-principal><d:href>/principals/caldav/</d:href></d:current-user-principal>'));
      } else if (req.method === 'PROPFIND' && req.url === '/principals/caldav/') {
        send(xmlResponse('/principals/caldav/', '<c:calendar-home-set><d:href>/calendars/caldav/</d:href></c:calendar-home-set>'));
      } else if (req.method === 'PROPFIND' && req.url === '/calendars/caldav/') {
        send(xmlResponse('/calendars/caldav/events/', [
          '<d:resourcetype><d:collection/><c:calendar/></d:resourcetype>',
          '<d:displayname>我的日历</d:displayname>',
          '<ical:calendar-color>#3272d9</ical:calendar-color>',
          '<c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set>',
        ].join('')));
      } else if (req.method === 'REPORT' && req.url === '/calendars/caldav/events/') {
        // FnCal raw resources retain X-FNCAL-COLOR, including on overrides.
        send(xmlResponse('/calendars/caldav/events/weekly-1.ics', `<d:getetag>"r1"</d:getetag><c:calendar-data><![CDATA[${unexpanded}]]></c:calendar-data>`));
      } else {
        res.writeHead(404);
        res.end();
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const range = { startMs: Date.UTC(2026, 11, 1), endMs: Date.UTC(2027, 0, 1) };
  const result = await fetchRange({
    serverUrl: `http://127.0.0.1:${server.address().port}/`,
    username: 'caldav',
    password: 'secret',
  }, range);

  const reports = requests.filter((r) => r.method === 'REPORT');
  assert.equal(reports.length, 1, 'one raw report is enough; no server-side expanded copy is needed');
  assert.doesNotMatch(reports[0].body, /<C:expand/);
  assert.equal(result.items.length, 3, 'raw masters must not become duplicate visible items');
  const masterOccurrences = result.items.filter((item) => item.title === '周末读书会');
  assert.equal(masterOccurrences.length, 2);
  for (const item of masterOccurrences) {
    assert.equal(item.colorOverride, true);
    assert.equal(item.color, '#9355dc');
    assert.equal(item.manualColor, '#9355dc');
    assert.equal(item.recurringInstance, true);
  }
  const override = result.items.find((item) => item.title === '周末读书会（改期）');
  assert.equal(override.colorOverride, true);
  assert.equal(override.color, '#078477');
  assert.equal(override.manualColor, '#078477');
  assert.equal(override.recurringInstance, true);
});

test('discoverCalendars reports a friendly authentication error on HTTP 401', async (t) => {
  const requests = [];
  const server = createMockServer(requests);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const port = server.address().port;
  await assert.rejects(
    discoverCalendars({ serverUrl: `http://127.0.0.1:${port}/`, username: 'caldav', password: 'wrong' }),
    (err) => err.code === 'AUTH' && /401/.test(err.message),
  );
});
