'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {
  discoverCalendars,
  fetchRange,
  fetchAll,
  testConnection,
  putResource,
  deleteResource,
  normalizeServerUrl,
  APP_UA,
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

function eventRaw(uid, summary) {
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0',
    'BEGIN:VEVENT', `UID:${uid}`, 'DTSTART:20261225T010000Z', 'DTEND:20261225T020000Z',
    `SUMMARY:${summary}`, 'END:VEVENT', 'END:VCALENDAR',
  ].join('\r\n');
}

function privSet(names) {
  return `<d:current-user-privilege-set>${names.map((name) => `<d:privilege><d:${name}/></d:privilege>`).join('')}</d:current-user-privilege-set>`;
}

function calendarResponse(href, { name, owner, privileges, ctag, token, comps = ['VEVENT'] }) {
  return xmlResponse(href, [
    '<d:resourcetype><d:collection/><c:calendar/></d:resourcetype>',
    `<d:displayname>${name}</d:displayname>`,
    '<ical:calendar-color>#3272d9</ical:calendar-color>',
    `<c:supported-calendar-component-set>${comps.map((comp) => `<c:comp name="${comp}"/>`).join('')}</c:supported-calendar-component-set>`,
    ...(ctag ? [`<cs:getctag>"${ctag}"</cs:getctag>`] : []),
    ...(token ? [`<d:sync-token>${token}</d:sync-token>`] : []),
    ...(owner ? [`<d:owner><d:href>${owner}</d:href></d:owner>`] : []),
    ...(privileges ? [privSet(privileges)] : []),
  ].join(''));
}

test('discovers shared calendars with owner and privilege-set, probes version and sends dynamic User-Agent', async (t) => {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({ method: req.method, url: req.url, ua: req.headers['user-agent'] });
    const send = (status, xml) => {
      res.writeHead(status, { 'Content-Type': 'application/xml; charset=utf-8' });
      res.end(xml);
    };
    if (req.url === '/api/version') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"version":"1.0.27"}');
      return;
    }
    if (req.method === 'PROPFIND' && req.url === '/') {
      send(207, multistatus(xmlResponse('/', '<d:current-user-principal><d:href>/principals/alice/</d:href></d:current-user-principal>')));
      return;
    }
    if (req.method === 'PROPFIND' && req.url === '/principals/alice/') {
      send(207, multistatus(xmlResponse('/principals/alice/', '<c:calendar-home-set><d:href>/calendars/alice/</d:href></c:calendar-home-set>')));
      return;
    }
    if (req.method === 'PROPFIND' && req.url === '/principals/bob/') {
      send(207, multistatus(xmlResponse('/principals/bob/', '<d:displayname>张三</d:displayname>')));
      return;
    }
    if (req.method === 'PROPFIND' && req.url === '/principals/carol/') {
      send(207, multistatus(xmlResponse('/principals/carol/', '<d:displayname>李四</d:displayname>')));
      return;
    }
    if (req.method === 'PROPFIND' && req.url === '/calendars/alice/') {
      const home = xmlResponse('/calendars/alice/', '<d:resourcetype><d:collection/></d:resourcetype>');
      const personal = calendarResponse('/calendars/alice/personal/', {
        name: '工作', owner: '/principals/alice/', ctag: 'c1', token: 'urn:uuid:personal:1',
        privileges: ['read', 'write', 'write-content', 'write-properties'],
      });
      const sharedRw = calendarResponse('/calendars/alice/shared-rw/', {
        name: '工作', owner: '/principals/bob/', ctag: 'c2', token: 'urn:uuid:shared-rw:1',
        privileges: ['read', 'write-content'],
      });
      const sharedRo = calendarResponse('/calendars/alice/shared-ro/', {
        name: '公告', owner: '/principals/carol/', ctag: 'c3', token: 'urn:uuid:shared-ro:1',
        privileges: ['read'],
      });
      const readOnly = calendarResponse('/calendars/alice/archive/', {
        name: '归档', owner: '/principals/alice/', ctag: 'c4', token: 'urn:uuid:archive:1',
        privileges: ['read'],
      });
      send(207, multistatus(home + personal + sharedRw + sharedRo + readOnly));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const result = await testConnection({
    serverUrl: `http://127.0.0.1:${server.address().port}/`,
    username: 'alice',
    password: 'secret',
  });
  assert.equal(result.serverVersion, '1.0.27');
  assert.equal(result.calendars.serverVersion, '1.0.27');
  const byId = new Map(result.calendars.map((cal) => [cal.id, cal]));

  const personal = byId.get('/calendars/alice/personal/');
  assert.equal(personal.shared, false);
  assert.equal(personal.permission, 'owner');
  assert.equal(personal.canEdit, true);
  assert.equal(personal.canCreate, true);
  assert.equal(personal.canDelete, true);
  assert.equal(personal.canChangeRecurrence, true);
  assert.equal(personal.privilegesKnown, true);

  const sharedRw = byId.get('/calendars/alice/shared-rw/');
  assert.equal(sharedRw.shared, true);
  assert.equal(sharedRw.ownerName, '张三');
  assert.equal(sharedRw.permission, 'read-write');
  assert.equal(sharedRw.canEdit, true);
  assert.equal(sharedRw.canCreate, false);
  assert.equal(sharedRw.canDelete, false);
  assert.equal(sharedRw.canChangeRecurrence, false);

  const sharedRo = byId.get('/calendars/alice/shared-ro/');
  assert.equal(sharedRo.shared, true);
  assert.equal(sharedRo.ownerName, '李四');
  assert.equal(sharedRo.permission, 'read-only');
  assert.equal(sharedRo.canEdit, false);

  const readOnly = byId.get('/calendars/alice/archive/');
  assert.equal(readOnly.shared, false);
  assert.equal(readOnly.permission, 'read-only');
  assert.equal(readOnly.canEdit, false);
  assert.equal(readOnly.canCreate, false);

  assert.equal(APP_UA, `FnCal-Desktop/${require('../package.json').version} (+local widget)`);
  assert.doesNotMatch(APP_UA, /FnCal-Desktop\/0\.2\b/);
  assert.equal(requests.every((r) => r.ua === APP_UA), true);
  assert.equal(requests.some((r) => r.method === 'GET' && r.url === '/api/version'), true);
  assert.equal(requests.some((r) => r.method === 'PROPFIND' && r.url === '/principals/bob/'), true);
  assert.equal(requests.some((r) => r.method === 'PROPFIND' && r.url === '/principals/carol/'), true);
});

test('fetchAll uses ctag skip and sync-collection deltas, recovers from expired tokens and falls back per calendar', async (t) => {
  const calendarId = '/calendars/alice/events/';
  const state = {
    ctag: 'c1',
    token: 'urn:uuid:cal:1',
    supportsSync: true,
    rejectToken: '',
    resources: new Map([
      ['/calendars/alice/events/a.ics', { etag: '"a1"', raw: eventRaw('event-a', '初始日程') }],
    ]),
    deltas: new Map(),
  };
  const requests = [];
  const reports = () => requests.filter((r) => r.method === 'REPORT');
  const syncRequests = () => reports().filter((r) => r.body.includes('sync-collection'));
  const queryRequests = () => reports().filter((r) => r.body.includes('calendar-query'));
  const resourceResponse = (href) => {
    const item = state.resources.get(href);
    if (!item) return `<d:response><d:href>${href}</d:href><d:status>HTTP/1.1 404 Not Found</d:status></d:response>`;
    return xmlResponse(href, `<d:getetag>${item.etag}</d:getetag><c:calendar-data><![CDATA[${item.raw}]]></c:calendar-data>`);
  };

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      requests.push({ method: req.method, url: req.url, body });
      const send = (status, xml, type = 'application/xml; charset=utf-8') => {
        res.writeHead(status, { 'Content-Type': type });
        res.end(xml);
      };
      if (req.url === '/api/version') {
        send(200, '{"version":"1.0.27"}', 'application/json');
        return;
      }
      if (req.method === 'PROPFIND' && req.url === '/') {
        send(207, multistatus(xmlResponse('/', '<d:current-user-principal><d:href>/principals/alice/</d:href></d:current-user-principal>')));
        return;
      }
      if (req.method === 'PROPFIND' && req.url === '/principals/alice/') {
        send(207, multistatus(xmlResponse('/principals/alice/', '<c:calendar-home-set><d:href>/calendars/alice/</d:href></c:calendar-home-set>')));
        return;
      }
      if (req.method === 'PROPFIND' && req.url === '/calendars/alice/') {
        const home = xmlResponse('/calendars/alice/', '<d:resourcetype><d:collection/></d:resourcetype>');
        const cal = calendarResponse(calendarId, {
          name: '事件', owner: '/principals/alice/', ctag: state.ctag, token: state.token,
          privileges: ['read', 'write', 'write-content', 'write-properties'],
        });
        send(207, multistatus(home + cal));
        return;
      }
      if (req.method === 'REPORT' && req.url === calendarId) {
        if (body.includes('sync-collection')) {
          if (!state.supportsSync) {
            send(405, 'sync-collection not supported', 'text/plain');
            return;
          }
          const tokenMatch = /<D:sync-token>([\s\S]*?)<\/D:sync-token>/.exec(body);
          const token = tokenMatch ? tokenMatch[1] : '';
          if (state.rejectToken && token === state.rejectToken) {
            state.rejectToken = '';
            send(403, '<?xml version="1.0"?><D:error xmlns:D="DAV:"><D:valid-sync-token/></D:error>');
            return;
          }
          if (!token) {
            const responses = [...state.resources.keys()].map(resourceResponse).join('');
            send(207, multistatus(`${responses}<d:sync-token>${state.token}</d:sync-token>`));
            return;
          }
          const delta = state.deltas.get(token);
          if (delta) {
            const deleted = delta.deleted.map((href) => `<d:response><d:href>${href}</d:href><d:status>HTTP/1.1 404 Not Found</d:status></d:response>`);
            const changed = delta.changed.map(resourceResponse);
            send(207, multistatus(`${deleted.join('')}${changed.join('')}<d:sync-token>${state.token}</d:sync-token>`));
            return;
          }
          if (token === state.token) {
            send(207, multistatus(`<d:sync-token>${state.token}</d:sync-token>`));
            return;
          }
          send(403, '<?xml version="1.0"?><D:error xmlns:D="DAV:"><D:valid-sync-token/></D:error>');
          return;
        }
        if (body.includes('calendar-query')) {
          const responses = [...state.resources.keys()].map(resourceResponse).join('');
          send(207, multistatus(responses));
          return;
        }
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const cfg = {
    serverUrl: `http://127.0.0.1:${server.address().port}/`,
    username: 'alice',
    password: 'secret',
  };

  // 1. First sync uses an initial sync-collection snapshot and stores its token.
  const r1 = await fetchAll(cfg);
  assert.equal(r1.resources.length, 1);
  assert.equal(r1.resources[0].href, '/calendars/alice/events/a.ics');
  assert.equal(r1.syncState[calendarId].complete, true);
  assert.equal(r1.syncState[calendarId].syncToken, 'urn:uuid:cal:1');
  assert.equal(r1.syncState[calendarId].syncCollection, true);
  assert.equal(syncRequests().length, 1);
  assert.equal(queryRequests().length, 0);
  assert.match(syncRequests()[0].body, /<D:sync-level>1<\/D:sync-level>/);
  assert.match(syncRequests()[0].body, /<D:getetag\/><C:calendar-data\/>/);

  // 2. Unchanged ctag skips the whole calendar without any REPORT.
  const reportCountAfterFirst = reports().length;
  const r2 = await fetchAll(cfg, {
    previousCalendars: r1.calendars, previousResources: r1.resources, syncState: r1.syncState,
  });
  assert.deepEqual(r2.incremental.skipped, [calendarId]);
  assert.equal(r2.resources.length, 1);
  assert.equal(reports().length, reportCountAfterFirst);

  // 3. Changed ctag uses a delta and merges updates plus 404 deletions.
  state.ctag = 'c2';
  state.token = 'urn:uuid:cal:2';
  state.resources.delete('/calendars/alice/events/a.ics');
  state.resources.set('/calendars/alice/events/b.ics', { etag: '"b1"', raw: eventRaw('event-b', '增量日程') });
  state.deltas.set('urn:uuid:cal:1', {
    changed: ['/calendars/alice/events/b.ics'],
    deleted: ['/calendars/alice/events/a.ics'],
  });
  const r3 = await fetchAll(cfg, {
    previousCalendars: r2.calendars, previousResources: r2.resources, syncState: r2.syncState,
  });
  assert.deepEqual(r3.incremental.incremental, [calendarId]);
  assert.deepEqual(r3.resources.map((r) => r.href), ['/calendars/alice/events/b.ics']);
  assert.equal(r3.syncState[calendarId].syncToken, 'urn:uuid:cal:2');

  // 4. An expired token falls back to a full calendar-query for this calendar
  //    only, and keeps incremental sync enabled for the next change.
  state.ctag = 'c3';
  state.token = 'urn:uuid:cal:3';
  state.rejectToken = 'urn:uuid:cal:2';
  state.resources.set('/calendars/alice/events/c.ics', { etag: '"c1"', raw: eventRaw('event-c', '回退日程') });
  const queryBeforeExpired = queryRequests().length;
  const r4 = await fetchAll(cfg, {
    previousCalendars: r3.calendars, previousResources: r3.resources, syncState: r3.syncState,
  });
  assert.equal(queryRequests().length, queryBeforeExpired + 1);
  assert.deepEqual(r4.incremental.full, [calendarId]);
  assert.deepEqual(r4.resources.map((r) => r.href).sort(), [
    '/calendars/alice/events/b.ics', '/calendars/alice/events/c.ics',
  ]);
  assert.notEqual(r4.syncState[calendarId].syncCollection, false);

  // 5. Incremental sync resumes using the fresh token from discovery.
  state.ctag = 'c4';
  state.token = 'urn:uuid:cal:4';
  state.resources.delete('/calendars/alice/events/b.ics');
  state.resources.set('/calendars/alice/events/d.ics', { etag: '"d1"', raw: eventRaw('event-d', '恢复增量') });
  state.deltas.set('urn:uuid:cal:3', {
    changed: ['/calendars/alice/events/d.ics'],
    deleted: ['/calendars/alice/events/b.ics'],
  });
  const r5 = await fetchAll(cfg, {
    previousCalendars: r4.calendars, previousResources: r4.resources, syncState: r4.syncState,
  });
  assert.deepEqual(r5.incremental.incremental, [calendarId]);
  assert.deepEqual(r5.resources.map((r) => r.href).sort(), [
    '/calendars/alice/events/c.ics', '/calendars/alice/events/d.ics',
  ]);

  // 6. A server rejecting sync-collection falls back once and remembers it.
  state.supportsSync = false;
  state.ctag = 'c5';
  state.token = 'urn:uuid:cal:5';
  state.resources.set('/calendars/alice/events/e.ics', { etag: '"e1"', raw: eventRaw('event-e', '全量回退') });
  const r6 = await fetchAll(cfg, {
    previousCalendars: r5.calendars, previousResources: r5.resources, syncState: r5.syncState,
  });
  assert.deepEqual(r6.incremental.full, [calendarId]);
  assert.equal(r6.resources.length, 3);
  assert.equal(r6.syncState[calendarId].syncCollection, false);

  // 7. Later changes skip the failed sync-collection attempt and use REPORT only.
  state.ctag = 'c6';
  state.token = 'urn:uuid:cal:6';
  state.resources.delete('/calendars/alice/events/c.ics');
  const syncBefore = syncRequests().length;
  const queryBefore = queryRequests().length;
  const r7 = await fetchAll(cfg, {
    previousCalendars: r6.calendars, previousResources: r6.resources, syncState: r6.syncState,
  });
  assert.equal(syncRequests().length, syncBefore);
  assert.equal(queryRequests().length, queryBefore + 1);
  assert.deepEqual(r7.incremental.full, [calendarId]);
  assert.equal(r7.resources.length, 2);
});

test('write failures include server error details for 403 responses', async (t) => {
  const server = http.createServer((req, res) => {
    if (req.method === 'PUT') {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('共享日历不能删除或修改重复规则');
      return;
    }
    if (req.method === 'DELETE') {
      res.writeHead(403, { 'Content-Type': 'application/xml; charset=utf-8' });
      res.end('<?xml version="1.0"?><D:error xmlns:D="DAV:"><D:need-privileges/></D:error>');
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const cfg = {
    serverUrl: `http://127.0.0.1:${server.address().port}/`,
    username: 'alice',
    password: 'secret',
  };
  const url = `${cfg.serverUrl}calendars/alice/events/x.ics`;
  await assert.rejects(
    putResource(cfg, { url, raw: eventRaw('event-x', '测试') }),
    (err) => err.code === 'FORBIDDEN' && err.status === 403
      && /共享日历不能删除或修改重复规则/.test(err.message)
      && /共享日历不能删除或修改重复规则/.test(err.serverDetail)
      && !/可能是只读日历/.test(err.message),
  );
  await assert.rejects(
    deleteResource(cfg, { url, ifMatch: '"e1"' }),
    (err) => err.code === 'FORBIDDEN' && err.status === 403
      && /当前账号缺少该操作的 CalDAV 权限/.test(err.message)
      && /当前账号缺少该操作的 CalDAV 权限/.test(err.serverDetail),
  );
});
