'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { applyMutation } = require('../src/main/mutations.cjs');
const { getValue, parseICS } = require('../src/main/ics.cjs');

function value(raw, name, kind = 'event') {
  const parsed = parseICS(raw);
  const component = (kind === 'task' ? parsed.tasks : parsed.events)[0];
  return component ? getValue(component, name) : null;
}

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function baseUrl(server) {
  return `http://127.0.0.1:${server.address().port}/`;
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

function escapeXml(value) {
  return String(value).replace(/[<>&"']/g, (ch) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[ch]));
}

// Mimics the FnCal 0.9.38+ CalDAV PUT handler for a standard recurring-task
// completion: the master is rebuilt as the next active occurrence under the
// same UID and a completed archive VTODO (new UID, old DUE,
// X-FNCAL-ARCHIVED-OCCURRENCE, NEXT-OCCURRENCE-ID, COMPLETED stamp) is added.
function nextDateDigits(digits) {
  const date = new Date(Date.UTC(Number(digits.slice(0, 4)), Number(digits.slice(4, 6)) - 1, Number(digits.slice(6, 8)) + 1));
  return `${date.getUTCFullYear()}${String(date.getUTCMonth() + 1).padStart(2, '0')}${String(date.getUTCDate()).padStart(2, '0')}`;
}

function serverCompleteRewrite(currentRaw, incomingRaw, index) {
  const uid = (/^UID:(.+)$/mi.exec(currentRaw) || [])[1] || '';
  const dueLine = (/^DUE[^\r\n]*/mi.exec(currentRaw) || [''])[0];
  const dueDigits = (/(\d{8})/.exec(dueLine) || [])[1] || '';
  const stamp = ((/^COMPLETED:(\S+)/mi.exec(incomingRaw) || [])[1]) || '';
  const archiveRaw = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Test//FnCal//ZH', 'BEGIN:VTODO',
    `UID:server-archive-${index}@fncal`, dueLine, 'SUMMARY:服务端归档实例', 'STATUS:COMPLETED',
    `COMPLETED:${stamp}`, 'PERCENT-COMPLETE:100',
    'X-FNCAL-ARCHIVED-OCCURRENCE:1', `X-FNCAL-NEXT-OCCURRENCE-ID:${uid}`,
    'END:VTODO', 'END:VCALENDAR', '',
  ].join('\r\n');
  const nextDigits = nextDateDigits(dueDigits);
  const activeRaw = incomingRaw
    .replace(/^DUE;VALUE=DATE:\d{8}/mi, `DUE;VALUE=DATE:${nextDigits}`)
    .replace(/^STATUS:COMPLETED/mi, 'STATUS:NEEDS-ACTION')
    .replace(/^(?:COMPLETED|PERCENT-COMPLETE):[^\r\n]*\r?\n?/gmi, '');
  return { archiveRaw, activeRaw };
}

/**
 * Minimal CalDAV object-store mock for write semantics. Discovery/REPORT are
 * covered by caldav.test.cjs; this server only needs PUT/DELETE plus an
 * optional server-side archive write.
 */
async function makeHarness(t) {
  const store = new Map();
  const requests = [];
  let revision = 0;
  let autoArchive = false;
  const server = await listen((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const url = req.url;
      requests.push({ method: req.method, path: req.url, headers: req.headers, body });
      const current = store.get(url);
      if (req.method === 'REPORT') {
        const responses = [...store.entries()].filter(([path]) => path.startsWith(url)).map(([path, item]) => (
          `<D:response><D:href>${escapeXml(path)}</D:href><D:propstat><D:prop><D:getetag>${escapeXml(item.etag)}</D:getetag>`
          + `<C:calendar-data>${escapeXml(item.raw)}</C:calendar-data></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`
        )).join('');
        res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
        res.end(`<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">${responses}</D:multistatus>`);
        return;
      }
      if (req.headers['if-none-match'] === '*' && current) {
        res.writeHead(412, { 'Content-Type': 'text/plain' });
        res.end('precondition failed');
        return;
      }
      if (req.headers['if-match'] && (!current || req.headers['if-match'] !== current.etag)) {
        res.writeHead(412, { 'Content-Type': 'text/plain' });
        res.end('precondition failed');
        return;
      }
      if (req.method === 'PUT') {
        const etag = `"v${++revision}"`;
        const archivable = autoArchive && current && /^RRULE:/mi.test(current.raw)
          && /^STATUS:COMPLETED/mi.test(body) && !/^X-FNCAL-ARCHIVED-OCCURRENCE:/mi.test(current.raw);
        if (archivable) {
          const { archiveRaw, activeRaw } = serverCompleteRewrite(current.raw, body, revision);
          store.set(`/cal/tasks/server-archive-${revision}.ics`, { raw: archiveRaw, etag: `"a${revision}"` });
          store.set(url, { raw: activeRaw, etag });
        } else {
          store.set(url, { raw: body, etag });
        }
        res.writeHead(current ? 204 : 201, { ETag: etag });
        res.end();
        return;
      }
      if (req.method === 'DELETE') {
        if (!current) {
          res.writeHead(404);
          res.end();
          return;
        }
        store.delete(url);
        res.writeHead(204);
        res.end();
        return;
      }
      res.writeHead(405);
      res.end();
    });
  });
  t.after(() => close(server));
  const base = baseUrl(server);

  function makeContext(items = [], resources = []) {
    const ctx = {
      syncs: 0,
      runtime: {
        calendars: [
          { id: 'events', url: `${base}cal/events/`, components: ['VEVENT'] },
          { id: 'tasks', url: `${base}cal/tasks/`, components: ['VTODO'] },
        ],
        items,
        resources,
      },
      clientConfig: () => ({ serverUrl: base, username: 'alice', password: 'secret', allowInsecure: true }),
      async syncNow() {
        ctx.syncs += 1;
        return { synced: ctx.syncs };
      },
    };
    return ctx;
  }
  return { store, requests, base, makeContext, setAutoArchive(value) { autoArchive = Boolean(value); } };
}

function taskFixture(base, extra = {}) {
  const raw = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Test//FnCal//CN',
    'BEGIN:VTODO',
    'UID:task-1',
    'DTSTAMP:20261201T010203Z',
    'LAST-MODIFIED:20261201T010203Z',
    'DUE;VALUE=DATE:20261222',
    'SUMMARY:原有任务',
    'DESCRIPTION:原有备注',
    'X-FNCAL-COLOR:#d73b3c',
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    'TRIGGER:-PT15M',
    'DESCRIPTION:提前提醒',
    'END:VALARM',
    'END:VTODO',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
  return {
    item: {
      id: 'task-1', kind: 'task', uid: 'task-1', calendarId: 'tasks',
      href: '/cal/tasks/existing.ics', completed: false, allDay: true, recurringInstance: false,
      ...extra,
    },
    resource: { calendarId: 'tasks', href: '/cal/tasks/existing.ics', url: `${base}cal/tasks/existing.ics`, raw, etag: '"seed"' },
    raw,
  };
}

test('rejects invalid input with Chinese validation errors before touching the network', async (t) => {
  const h = await makeHarness(t);
  const ctx = h.makeContext();
  await assert.rejects(
    applyMutation(ctx, { action: 'create', kind: 'task', title: '   ', dueDate: '2026-12-22' }),
    (err) => err.code === 'VALIDATION' && err.message === '请填写标题。',
  );
  await assert.rejects(
    applyMutation(ctx, { action: 'create', kind: 'event', title: '会议', allDay: false, startDate: '2026-12-22', endDate: '2026-12-22', startTime: '25:00', endTime: '10:00' }),
    (err) => err.code === 'VALIDATION' && err.message.includes('开始时间'),
  );
  await assert.rejects(
    applyMutation(ctx, { action: 'create', kind: 'task', title: '任务', dueDate: '2026-12-22', color: '#123456' }),
    (err) => err.code === 'VALIDATION' && err.message === '请选择有效的颜色。',
  );
  assert.equal(h.requests.length, 0);
});

test('creates a task with a fresh PUT, validates server concurrency headers and escapes text', async (t) => {
  const h = await makeHarness(t);
  const ctx = h.makeContext();
  const result = await applyMutation(ctx, {
    action: 'create', kind: 'task', title: '  验收   任务 ', dueDate: '2026-12-22',
    notes: '第一行\r\n第二行', color: '#d73b3c',
  });
  assert.equal(result.ok, true);
  assert.equal(result.message, '任务已新建');
  assert.deepEqual(result.state, { synced: 1 });
  assert.equal(h.requests.length, 1);
  const req = h.requests[0];
  assert.equal(req.method, 'PUT');
  assert.match(req.path, /^\/cal\/tasks\/[0-9a-f-]{36}\.ics$/);
  assert.equal(req.headers['if-none-match'], '*');
  assert.equal(req.headers.ifmatch, undefined);
  assert.equal(req.headers.authorization, `Basic ${Buffer.from('alice:secret').toString('base64')}`);
  assert.match(req.headers['content-type'], /^text\/calendar/);
  assert.equal(value(req.body, 'SUMMARY', 'task'), '验收 任务');
  assert.equal(value(req.body, 'DUE', 'task'), '20261222');
  assert.match(value(req.body, 'UID', 'task'), /@fncal-desktop$/);
  assert.match(value(req.body, 'DESCRIPTION', 'task'), /第一行\\n第二行/);
  assert.equal(value(req.body, 'X-FNCAL-COLOR', 'task'), '#D73B3C');
});

test('creates all-day and timed events with the right exclusive end and UTC instants', async (t) => {
  const h = await makeHarness(t);
  const ctx = h.makeContext();
  await applyMutation(ctx, {
    action: 'create', kind: 'event', calendarId: 'events', title: '全天培训',
    allDay: true, startDate: '2026-12-22', endDate: '2026-12-23', location: '会议室',
  });
  let req = h.requests.at(-1);
  assert.match(req.path, /^\/cal\/events\/[0-9a-f-]{36}\.ics$/);
  assert.equal(value(req.body, 'DTSTART'), '20261222');
  assert.equal(value(req.body, 'DTEND'), '20261224');
  assert.equal(value(req.body, 'LOCATION'), '会议室');
  assert.equal(value(req.body, 'X-FNCAL-COLOR'), '');

  await applyMutation(ctx, {
    action: 'create', kind: 'event', calendarId: 'events', title: '晨会',
    allDay: false, startDate: '2026-12-22', endDate: '2026-12-22',
    startTime: '09:30', endTime: '10:15', color: '#9355dc',
  });
  req = h.requests.at(-1);
  const start = new Date(2026, 11, 22, 9, 30, 0, 0);
  const end = new Date(2026, 11, 22, 10, 15, 0, 0);
  const stamp = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  assert.equal(value(req.body, 'DTSTART'), stamp(start));
  assert.equal(value(req.body, 'DTEND'), stamp(end));
  assert.equal(value(req.body, 'X-FNCAL-COLOR'), '#9355DC');
});

test('updates a task in place with If-Match and keeps its VALARM intact', async (t) => {
  const h = await makeHarness(t);
  const f = taskFixture(h.base);
  h.store.set('/cal/tasks/existing.ics', { raw: f.raw, etag: '"seed"' });
  const ctx = h.makeContext([f.item], [f.resource]);
  const result = await applyMutation(ctx, {
    action: 'update', kind: 'task', itemId: 'task-1',
    title: '改期任务', dueDate: '2026-12-24', notes: '更新后的备注', color: '#3171e0',
  });
  assert.equal(result.message, '任务已修改');
  const req = h.requests.at(-1);
  assert.equal(req.method, 'PUT');
  assert.equal(req.headers['if-match'], '"seed"');
  assert.equal(value(req.body, 'UID', 'task'), 'task-1');
  assert.equal(value(req.body, 'SUMMARY', 'task'), '改期任务');
  assert.equal(value(req.body, 'DUE', 'task'), '20261224');
  assert.equal(value(req.body, 'DESCRIPTION', 'task'), '更新后的备注');
  assert.equal(value(req.body, 'X-FNCAL-COLOR', 'task'), '#3171E0');
  assert.match(req.body, /BEGIN:VALARM\r?\nACTION:DISPLAY/);
});

test('surfaces a CalDAV precondition failure as a conflict and refreshes state', async (t) => {
  const h = await makeHarness(t);
  const f = taskFixture(h.base);
  h.store.set('/cal/tasks/existing.ics', { raw: f.raw, etag: '"changed-elsewhere"' });
  const ctx = h.makeContext([f.item], [f.resource]);
  await assert.rejects(
    applyMutation(ctx, { action: 'update', kind: 'task', itemId: 'task-1', title: '冲突', dueDate: '2026-12-24' }),
    (err) => err.code === 'CONFLICT' && err.status === 412 && err.message.includes('版本冲突'),
  );
  assert.equal(ctx.syncs, 1);
  assert.equal(h.requests.length, 1);
  assert.equal(h.store.get('/cal/tasks/existing.ics').raw, f.raw);
  assert.equal(h.store.get('/cal/tasks/existing.ics').etag, '"changed-elsewhere"');
});

test('completes and restores a non-recurring task, preserving unrelated properties', async (t) => {
  const h = await makeHarness(t);
  const f = taskFixture(h.base);
  h.store.set('/cal/tasks/existing.ics', { raw: f.raw, etag: '"seed"' });
  const ctx = h.makeContext([f.item], [f.resource]);
  const done = await applyMutation(ctx, { action: 'complete', kind: 'task', itemId: 'task-1' });
  assert.equal(done.message, '任务已完成');
  let req = h.requests.at(-1);
  assert.equal(req.headers['if-match'], '"seed"');
  assert.equal(value(req.body, 'STATUS', 'task'), 'COMPLETED');
  assert.equal(value(req.body, 'PERCENT-COMPLETE', 'task'), '100');
  assert.match(value(req.body, 'COMPLETED', 'task'), /^\d{8}T\d{6}Z$/);
  assert.match(req.body, /BEGIN:VALARM/);
  assert.equal(value(req.body, 'X-FNCAL-COLOR', 'task'), '#d73b3c');

  const stored = h.store.get('/cal/tasks/existing.ics');
  ctx.runtime.items = [{ ...f.item, completed: true }];
  ctx.runtime.resources = [{ ...f.resource, raw: stored.raw, etag: stored.etag }];
  const restored = await applyMutation(ctx, { action: 'complete', kind: 'task', itemId: 'task-1' });
  assert.equal(restored.message, '任务已恢复为待办');
  req = h.requests.at(-1);
  assert.equal(value(req.body, 'STATUS', 'task'), 'NEEDS-ACTION');
  assert.equal(value(req.body, 'COMPLETED', 'task'), '');
  assert.equal(value(req.body, 'PERCENT-COMPLETE', 'task'), '');
  assert.match(req.body, /BEGIN:VALARM/);
});

test('deletes a task with DELETE and If-Match, and rejects a missing type match', async (t) => {
  const h = await makeHarness(t);
  const f = taskFixture(h.base);
  h.store.set('/cal/tasks/existing.ics', { raw: f.raw, etag: '"seed"' });
  const ctx = h.makeContext([f.item], [f.resource]);
  await assert.rejects(
    applyMutation(ctx, { action: 'delete', kind: 'event', itemId: 'task-1' }),
    (err) => err.code === 'VALIDATION' && err.message.includes('类型不匹配'),
  );
  const result = await applyMutation(ctx, { action: 'delete', kind: 'task', itemId: 'task-1' });
  assert.equal(result.message, '任务已删除');
  const req = h.requests.at(-1);
  assert.equal(req.method, 'DELETE');
  assert.equal(req.path, '/cal/tasks/existing.ics');
  assert.equal(req.headers['if-match'], '"seed"');
  assert.equal(req.body, '');
  assert.equal(h.store.has('/cal/tasks/existing.ics'), false);
});

test('create and delete events use the local-first outbox when available', async (t) => {
  const h = await makeHarness(t);
  const created = [];
  const ctx = h.makeContext();
  ctx.enqueueTask = async (change) => { created.push(change); return { queued: true }; };
  const createResult = await applyMutation(ctx, {
    action: 'create', kind: 'event', calendarId: 'events', title: '离线日程',
    allDay: true, startDate: '2026-12-24', endDate: '2026-12-24',
  });
  assert.equal(createResult.ok, true);
  assert.equal(createResult.queued, true);
  assert.equal(createResult.message, '日程已新建，正在后台同步');
  assert.equal(created.length, 1);
  assert.equal(created[0].kind, 'create');
  assert.equal(created[0].component, 'VEVENT');
  assert.equal(created[0].calendarId, 'events');
  assert.match(created[0].url, new RegExp(`^${h.base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}cal/events/[0-9a-f-]{36}\\.ics$`));
  assert.equal(created[0].href, new URL(created[0].url).pathname);
  assert.match(created[0].uid, /@fncal-desktop$/);
  assert.match(created[0].raw, /BEGIN:VEVENT/);
  assert.equal(h.requests.length, 0, 'no PUT blocks creating an event');

  const f = taskFixture(h.base);
  h.store.set('/cal/tasks/existing.ics', { raw: f.raw, etag: '"seed"' });
  ctx.runtime.items = [f.item];
  ctx.runtime.resources = [f.resource];
  const deleted = [];
  ctx.enqueueTaskDelete = async (change) => { deleted.push(change); return { queued: true, deleted: true }; };
  const taskResult = await applyMutation(ctx, { action: 'delete', kind: 'task', itemId: 'task-1' });
  assert.equal(taskResult.message, '任务已删除，正在后台同步');
  assert.equal(deleted.length, 1);
  assert.equal(deleted[0].component, 'VTODO');
  assert.equal(deleted[0].url, `${h.base}cal/tasks/existing.ics`);

  const eventRaw = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Test//FnCal//CN',
    'BEGIN:VEVENT', 'UID:event-1', 'DTSTAMP:20261201T010203Z',
    'DTSTART:20261222T010000Z', 'DTEND:20261222T020000Z', 'SUMMARY:原有日程',
    'END:VEVENT', 'END:VCALENDAR', '',
  ].join('\r\n');
  h.store.set('/cal/events/event-1.ics', { raw: eventRaw, etag: '"ev-1"' });
  ctx.runtime.items.push({ id: 'event-1', kind: 'event', uid: 'event-1', calendarId: 'events', href: '/cal/events/event-1.ics' });
  ctx.runtime.resources.push({
    url: `${h.base}cal/events/event-1.ics`, href: '/cal/events/event-1.ics', calendarId: 'events', component: 'VEVENT', raw: eventRaw, etag: '"ev-1"',
  });
  const eventResult = await applyMutation(ctx, { action: 'delete', kind: 'event', itemId: 'event-1' });
  assert.equal(eventResult.message, '日程已删除，正在后台同步');
  assert.equal(eventResult.queued, true);
  assert.equal(deleted.length, 2);
  assert.equal(deleted[1].kind, 'delete');
  assert.equal(deleted[1].component, 'VEVENT');
  assert.equal(deleted[1].uid, 'event-1');
  assert.equal(deleted[1].calendarId, 'events');
  assert.equal(deleted[1].url, `${h.base}cal/events/event-1.ics`);
  assert.equal(deleted[1].raw, '');
  assert.equal(h.requests.length, 0, 'no DELETE blocks removing an event');
  assert.equal(h.store.has('/cal/events/event-1.ics'), true);
});

function recurringTaskFixture(base, { uid = 'repeat-1', rrule = 'FREQ=DAILY' } = {}) {
  const raw = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Test//FnCal//CN',
    'BEGIN:VTODO',
    `UID:${uid}`,
    'DTSTAMP:20261201T010203Z',
    'LAST-MODIFIED:20261201T010203Z',
    'DUE;VALUE=DATE:20261222',
    `RRULE:${rrule}`,
    'X-FNCAL-REPEAT-ANCHOR:20261221T160000Z',
    'SUMMARY:每日打卡',
    'DESCRIPTION:重复任务备注',
    'LOCATION:书桌',
    'X-FNCAL-COLOR:#088657',
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    'TRIGGER:-PT15M',
    'DESCRIPTION:提前提醒',
    'END:VALARM',
    'END:VTODO',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
  return {
    item: {
      id: uid, kind: 'task', uid, calendarId: 'tasks', href: `/cal/tasks/${uid}.ics`,
      title: '每日打卡', notes: '重复任务备注', location: '书桌', manualColor: '#088657',
      completed: false, allDay: true, startDate: '2026-12-22', recurringInstance: false,
    },
    resource: { calendarId: 'tasks', href: `/cal/tasks/${uid}.ics`, url: `${base}cal/tasks/${uid}.ics`, raw, etag: '"seed"' },
    raw,
  };
}

test('completing a recurring task sends a standard CalDAV completion and queues no history copy', async (t) => {
  const h = await makeHarness(t);
  const f = recurringTaskFixture(h.base);
  h.store.set('/cal/tasks/repeat-1.ics', { raw: f.raw, etag: '"seed"' });
  const ctx = h.makeContext([f.item], [f.resource]);
  const queued = [];
  ctx.enqueueTask = async (change) => { queued.push(change); return { queued: true }; };
  const result = await applyMutation(ctx, { action: 'complete', kind: 'task', itemId: 'repeat-1' });
  assert.equal(result.ok, true);
  assert.equal(result.queued, true);
  assert.equal(result.message, '本次已完成，下次到期 2026-12-23');
  assert.equal(h.requests.length, 0, 'the outbox path does not touch the network');
  assert.equal(queued.length, 1, 'only the master completion is queued');

  const [master] = queued;
  assert.equal(master.kind, 'complete');
  assert.equal(master.url, f.resource.url);
  assert.equal(master.calendarId, 'tasks');
  assert.equal(master.uid, 'repeat-1');
  assert.equal('historyOf' in master, false, 'no history metadata is sent to the outbox');
  assert.equal('historyCompletedAt' in master, false);
  const masterTask = parseICS(master.raw).tasks[0];
  // The server owns advancing and archiving; the client must not advance DUE
  // itself, because the server only archives a standard completion or an
  // advance whose timestamp matches its own (which all-day dates never do).
  assert.equal(getValue(masterTask, 'DUE'), '20261222');
  assert.equal(getValue(masterTask, 'STATUS'), 'COMPLETED');
  assert.equal(getValue(masterTask, 'RRULE'), 'FREQ=DAILY');
  assert.equal(getValue(masterTask, 'X-FNCAL-REPEAT-ANCHOR'), '20261221T160000Z');
  assert.match(getValue(masterTask, 'X-FNCAL-LAST-COMPLETED'), /^\d{8}T\d{6}Z$/);
  assert.match(getValue(masterTask, 'COMPLETED'), /^\d{8}T\d{6}Z$/);
  assert.equal(getValue(masterTask, 'PERCENT-COMPLETE'), '100');
  assert.match(master.raw, /BEGIN:VALARM/, 'master keeps its alarm');
  assert.doesNotMatch(master.raw, /X-FNCAL-HISTORY-OF/);
});

test('completing the final occurrence of a recurring task completes the master without a history copy', async (t) => {
  const h = await makeHarness(t);
  const f = recurringTaskFixture(h.base, { uid: 'repeat-last', rrule: 'FREQ=DAILY;COUNT=1' });
  const ctx = h.makeContext([f.item], [f.resource]);
  const queued = [];
  ctx.enqueueTask = async (change) => { queued.push(change); return { queued: true }; };
  const result = await applyMutation(ctx, { action: 'complete', kind: 'task', itemId: 'repeat-last' });
  assert.equal(result.message, '最后一次重复任务已完成');
  assert.equal(queued.length, 1);
  assert.equal(queued[0].kind, 'complete');
  const task = parseICS(queued[0].raw).tasks[0];
  assert.equal(getValue(task, 'STATUS'), 'COMPLETED');
  assert.equal(getValue(task, 'DUE'), '20261222');
  assert.equal(getValue(task, 'PERCENT-COMPLETE'), '100');
});

test('recurring completion without an outbox uploads a standard completion and syncs', async (t) => {
  const h = await makeHarness(t);
  const f = recurringTaskFixture(h.base, { uid: 'repeat-sync' });
  h.store.set('/cal/tasks/repeat-sync.ics', { raw: f.raw, etag: '"seed"' });
  const ctx = h.makeContext([f.item], [f.resource]);
  const result = await applyMutation(ctx, { action: 'complete', kind: 'task', itemId: 'repeat-sync' });
  assert.equal(result.ok, true);
  assert.equal(result.message, '本次已完成，下次到期 2026-12-23');
  assert.deepEqual(h.requests.map((r) => r.method), ['PUT']);
  const [masterReq] = h.requests;
  assert.equal(masterReq.headers['if-match'], '"seed"');
  assert.equal(value(masterReq.body, 'DUE', 'task'), '20261222');
  assert.equal(value(masterReq.body, 'STATUS', 'task'), 'COMPLETED');
  assert.equal(h.store.size, 1);
  assert.equal(ctx.syncs, 1);
});

test('recurring completion lets FnCal archive the occurrence and advance the master', async (t) => {
  const h = await makeHarness(t);
  h.setAutoArchive(true);
  const f = recurringTaskFixture(h.base, { uid: 'repeat-server' });
  h.store.set('/cal/tasks/repeat-server.ics', { raw: f.raw, etag: '"seed"' });
  const ctx = h.makeContext([f.item], [f.resource]);
  const result = await applyMutation(ctx, { action: 'complete', kind: 'task', itemId: 'repeat-server' });
  assert.equal(result.ok, true);
  assert.equal(result.message, '本次已完成，下次到期 2026-12-23');
  assert.deepEqual(h.requests.map((r) => r.method), ['PUT'], 'no REPORT lookup or extra history PUT');
  const puts = h.requests.filter((r) => r.method === 'PUT');
  assert.equal(puts.length, 1, 'only the master completion is uploaded');
  assert.equal(puts[0].path, '/cal/tasks/repeat-server.ics');
  assert.equal(puts[0].headers['if-match'], '"seed"');
  assert.equal(h.store.size, 2, 'the server archive exists only because the server created it');
  const archive = [...h.store.entries()].find(([path]) => path.includes('server-archive'));
  assert.ok(archive);
  assert.match(archive[1].raw, /DUE;VALUE=DATE:20261222/);
  assert.match(archive[1].raw, /X-FNCAL-ARCHIVED-OCCURRENCE:1/);
  assert.match(archive[1].raw, /X-FNCAL-NEXT-OCCURRENCE-ID:repeat-server/);
  assert.doesNotMatch(archive[1].raw, /X-FNCAL-HISTORY-OF/);
  const active = h.store.get('/cal/tasks/repeat-server.ics');
  assert.match(active.raw, /DUE;VALUE=DATE:20261223/);
  assert.match(active.raw, /STATUS:NEEDS-ACTION/);
  assert.match(active.raw, /RRULE:FREQ=DAILY/);
  assert.equal(ctx.syncs, 1);
});

test('nextDueFromRaw advances timed weekly tasks on their own weekday and honours FnCal week starts', async () => {
  const { _internal } = require('../src/main/mutations.cjs');
  const { parseICS } = require('../src/main/ics.cjs');
  const task = (lines) => parseICS(['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VTODO', 'UID:repeat-rules', ...lines, 'END:VTODO', 'END:VCALENDAR', ''].join('\r\n')).tasks[0];
  // Tuesday 07:00 Asia/Shanghai. The old synthetic UTC DTSTART made the vendor
  // parser rotate BYDAY to Wednesday.
  const tzid = await _internal.nextDueFromRaw(task([
    'DUE;TZID=Asia/Shanghai:20261222T070000', 'RRULE:FREQ=WEEKLY;BYDAY=TU',
    'X-FNCAL-REPEAT-ANCHOR:20261221T230000Z', 'SUMMARY:周二晨跑',
  ]));
  assert.equal(tzid.nextMs, new Date(2026, 11, 29, 7, 0, 0).getTime());
  const floating = await _internal.nextDueFromRaw(task([
    'DUE:20261222T070000', 'RRULE:FREQ=WEEKLY;BYDAY=TU',
    'X-FNCAL-REPEAT-ANCHOR:20261221T230000Z', 'SUMMARY:周二晨跑',
  ]));
  assert.equal(floating.nextMs, new Date(2026, 11, 29, 7, 0, 0).getTime());
  // FnCal's model anchors weeks on Sunday; an INTERVAL=2 rule must match the
  // server's nextTaskDue (Sun 2027-01-03), not the vendor's Monday default.
  const biweekly = await _internal.nextDueFromRaw(task([
    'DUE;VALUE=DATE:20261221', 'RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=SU,MO',
    'X-FNCAL-REPEAT-ANCHOR:20261219T160000Z', 'SUMMARY:隔周周日与周一',
  ]));
  assert.equal(biweekly.nextMs, new Date(2027, 0, 3, 0, 0, 0).getTime());
  // Floating UNTIL is local time (same as FnCal's parseIcsDate); a Z UNTIL is UTC.
  const untilPast = await _internal.nextDueFromRaw(task([
    'DUE:20261230T090000', 'RRULE:FREQ=DAILY;UNTIL=20261231T070000', 'SUMMARY:本地 UNTIL 已过',
  ]));
  assert.equal(untilPast.nextMs, null);
  const untilFuture = await _internal.nextDueFromRaw(task([
    'DUE:20261230T090000', 'RRULE:FREQ=DAILY;UNTIL=20261231T100000', 'SUMMARY:本地 UNTIL 未到',
  ]));
  assert.equal(untilFuture.nextMs, new Date(2026, 11, 31, 9, 0, 0).getTime());
  const utcUntil = await _internal.nextDueFromRaw(task([
    'DUE:20261230T090000', 'RRULE:FREQ=DAILY;UNTIL=20261231T010000Z', 'SUMMARY:UTC UNTIL',
  ]));
  assert.equal(utcUntil.nextMs, new Date(2026, 11, 31, 9, 0, 0).getTime());
});

test('read-only personal and shared calendars reject every write with a specific reason before network access', async (t) => {
  const h = await makeHarness(t);
  const f = taskFixture(h.base);
  h.store.set('/cal/tasks/existing.ics', { raw: f.raw, etag: '"seed"' });
  const ctx = h.makeContext([f.item], [f.resource]);
  ctx.runtime.calendars = [
    { id: 'events', url: `${h.base}cal/events/`, components: ['VEVENT'], privilegesKnown: true, privileges: ['read'] },
    {
      id: 'tasks', url: `${h.base}cal/tasks/`, components: ['VTODO'], shared: true, ownerName: '张三',
      privilegesKnown: true, privileges: ['read'],
    },
    {
      id: 'shared-rw', url: `${h.base}cal/shared-rw/`, components: ['VTODO'], shared: true, ownerName: '李四',
      privilegesKnown: true, privileges: ['read', 'write-content'],
    },
  ];

  await assert.rejects(
    applyMutation(ctx, { action: 'update', kind: 'task', itemId: 'task-1', title: '只读修改', dueDate: '2026-12-24' }),
    (err) => err.code === 'FORBIDDEN' && err.status === 403
      && /只读共享日历（发起人：张三）/.test(err.message) && /不能修改事项/.test(err.message),
  );
  await assert.rejects(
    applyMutation(ctx, { action: 'delete', kind: 'task', itemId: 'task-1' }),
    (err) => err.code === 'FORBIDDEN' && /只读共享日历（发起人：张三）/.test(err.message) && /不能删除事项/.test(err.message),
  );
  await assert.rejects(
    applyMutation(ctx, { action: 'complete', kind: 'task', itemId: 'task-1' }),
    (err) => err.code === 'FORBIDDEN' && /只读共享日历（发起人：张三）/.test(err.message) && /不能修改事项/.test(err.message),
  );
  await assert.rejects(
    applyMutation(ctx, { action: 'create', kind: 'task', calendarId: 'tasks', title: '只读新建', dueDate: '2026-12-24' }),
    (err) => err.code === 'FORBIDDEN' && /只读共享日历（发起人：张三），只能查看，不能新建事项/.test(err.message),
  );
  await assert.rejects(
    applyMutation(ctx, { action: 'create', kind: 'task', calendarId: 'shared-rw', title: '共享新建', dueDate: '2026-12-24' }),
    (err) => err.code === 'FORBIDDEN' && /读写成员不能新建事项/.test(err.message),
  );
  await assert.rejects(
    applyMutation(ctx, { action: 'create', kind: 'event', calendarId: 'events', title: '只读日程', allDay: true, startDate: '2026-12-24', endDate: '2026-12-24' }),
    (err) => err.code === 'FORBIDDEN' && /只读日历，不能新建事项/.test(err.message),
  );
  assert.equal(h.requests.length, 0, 'permission checks run before HTTP requests');
});

test('shared read-write calendars allow editing existing items but block create, delete, recurrence changes and recurring completion', async (t) => {
  const h = await makeHarness(t);
  const f = taskFixture(h.base);
  h.store.set('/cal/tasks/existing.ics', { raw: f.raw, etag: '"seed"' });
  const ctx = h.makeContext([f.item], [f.resource]);
  ctx.runtime.calendars = [{
    id: 'tasks', url: `${h.base}cal/tasks/`, components: ['VTODO'], shared: true, ownerName: '张三',
    privilegesKnown: true, privileges: ['read', 'write-content'],
  }];

  const updated = await applyMutation(ctx, {
    action: 'update', kind: 'task', itemId: 'task-1', title: '共享改名', dueDate: '2026-12-24',
  });
  assert.equal(updated.message, '任务已修改');
  assert.equal(h.requests.at(-1).headers['if-match'], '"seed"');
  assert.equal(value(h.requests.at(-1).body, 'SUMMARY', 'task'), '共享改名');
  assert.equal(value(h.requests.at(-1).body, 'RRULE', 'task'), '');
  // Mirror the real syncNow refresh: the next write must use the new ETag.
  const storedAfterUpdate = h.store.get('/cal/tasks/existing.ics');
  ctx.runtime.resources = [{ ...f.resource, raw: storedAfterUpdate.raw, etag: storedAfterUpdate.etag }];

  await assert.rejects(
    applyMutation(ctx, { action: 'delete', kind: 'task', itemId: 'task-1' }),
    (err) => err.code === 'FORBIDDEN' && /读写成员只能修改已有事项，不能删除事项/.test(err.message),
  );
  await assert.rejects(
    applyMutation(ctx, { action: 'create', kind: 'task', calendarId: 'tasks', title: '共享新建', dueDate: '2026-12-24' }),
    (err) => err.code === 'FORBIDDEN' && /读写成员不能新建事项/.test(err.message),
  );

  // A non-recurring task can still be completed in a shared read-write calendar.
  const completed = await applyMutation(ctx, { action: 'complete', kind: 'task', itemId: 'task-1' });
  assert.equal(completed.message, '任务已完成');
  assert.equal(value(h.requests.at(-1).body, 'STATUS', 'task'), 'COMPLETED');
  assert.equal(h.requests.at(-1).method, 'PUT');

  // Recurring shared tasks: unchanged recurrence is allowed, changing the
  // rule or completing the series is rejected with a specific message.
  const r = recurringTaskFixture(h.base, { uid: 'repeat-shared' });
  h.store.set('/cal/tasks/repeat-shared.ics', { raw: r.raw, etag: '"seed"' });
  ctx.runtime.items = [r.item];
  ctx.runtime.resources = [r.resource];
  const anchorMs = Date.UTC(2026, 11, 21, 16, 0, 0);
  const sameRule = await applyMutation(ctx, {
    action: 'update', kind: 'task', itemId: 'repeat-shared', title: '只改标题', dueDate: '2026-12-22',
    recurrence: { freq: 'daily', interval: 1 }, repeatAnchor: anchorMs,
  });
  assert.equal(sameRule.message, '任务已修改');
  assert.equal(value(h.requests.at(-1).body, 'RRULE', 'task'), 'FREQ=DAILY');

  const putCountBefore = h.requests.length;
  await assert.rejects(
    applyMutation(ctx, {
      action: 'update', kind: 'task', itemId: 'repeat-shared', title: '改规则', dueDate: '2026-12-22',
      recurrence: { freq: 'weekly', interval: 1, byWeekday: [2], wkst: 0 }, repeatAnchor: anchorMs,
    }),
    (err) => err.code === 'FORBIDDEN' && /读写成员不能修改重复规则/.test(err.message),
  );
  assert.equal(h.requests.length, putCountBefore);
  await assert.rejects(
    applyMutation(ctx, { action: 'complete', kind: 'task', itemId: 'repeat-shared' }),
    (err) => err.code === 'FORBIDDEN' && /不能修改重复规则或完成重复任务/.test(err.message),
  );
  assert.equal(h.requests.length, putCountBefore);
});

test('create and update 403 responses surface FnCal version and server error details', async (t) => {
  let responseBody = '<D:error xmlns:D="DAV:"><D:need-privileges/></D:error>';
  const server = await listen((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(responseBody);
    });
  });
  t.after(() => close(server));
  const base = baseUrl(server);
  const eventRaw = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Test//FnCal//CN',
    'BEGIN:VEVENT', 'UID:event-1', 'DTSTAMP:20261201T010203Z',
    'DTSTART:20261222T010000Z', 'DTEND:20261222T020000Z', 'SUMMARY:原有日程',
    'END:VEVENT', 'END:VCALENDAR', '',
  ].join('\r\n');
  const item = {
    id: 'event-1', kind: 'event', uid: 'event-1', calendarId: 'events', href: '/cal/events/event-1.ics',
    title: '原有日程', allDay: false, recurringInstance: false,
  };
  const resource = {
    calendarId: 'events', href: '/cal/events/event-1.ics', url: `${base}cal/events/event-1.ics`, raw: eventRaw, etag: '"ev-seed"',
  };
  const ctx = {
    runtime: {
      calendars: [{
        id: 'events', url: `${base}cal/events/`, components: ['VEVENT'],
        privilegesKnown: true, privileges: ['read', 'write', 'write-content', 'write-properties'],
      }],
      items: [item],
      resources: [resource],
      serverVersion: '1.0.24',
    },
    clientConfig: () => ({ serverUrl: base, username: 'alice', password: 'secret', allowInsecure: true }),
    syncNow: async () => ({}),
  };

  await assert.rejects(
    applyMutation(ctx, { action: 'create', kind: 'event', calendarId: 'events', title: '新日程', allDay: true, startDate: '2026-12-22', endDate: '2026-12-22' }),
    (err) => err.code === 'FORBIDDEN'
      && /1\.0\.24 版本过旧/.test(err.message)
      && /@fncal-desktop/.test(err.message)
      && /当前账号缺少该操作的 CalDAV 权限/.test(err.message),
  );

  responseBody = '该共享日历不允许修改重复规则';
  await assert.rejects(
    applyMutation(ctx, {
      action: 'update', kind: 'event', itemId: 'event-1', title: '修改日程',
      startDate: '2026-12-22', endDate: '2026-12-22', startTime: '10:00', endTime: '11:00',
    }),
    (err) => err.code === 'FORBIDDEN' && /HTTP 403/.test(err.message)
      && /该共享日历不允许修改重复规则/.test(err.message)
      && !/可能是只读日历/.test(err.message),
  );
});
