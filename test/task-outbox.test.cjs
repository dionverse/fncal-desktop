'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createTaskOutbox, _internal } = require('../src/main/task-outbox.cjs');
const { applyMutation } = require('../src/main/mutations.cjs');
const { expandResources } = require('../src/main/caldav.cjs');
const { parseICS, getValue } = require('../src/main/ics.cjs');
const edit = require('../src/main/ics-edit.cjs');

function taskRaw({ uid, summary = '测试任务', due = 'DUE;VALUE=DATE:20261217', percent = '', completed = '', extra = [] }) {
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Test//FnCal//ZH',
    'BEGIN:VTODO', `UID:${uid}`, 'DTSTAMP:20261217T010000Z',
    due, `SUMMARY:${summary}`,
  ];
  if (percent) lines.push(`PERCENT-COMPLETE:${percent}`);
  if (completed) lines.push(`COMPLETED:${completed}`);
  lines.push(...extra, 'END:VTODO', 'END:VCALENDAR', '');
  return lines.join('\r\n');
}

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

function escapeXml(value) {
  return String(value).replace(/[<>&"']/g, (ch) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[ch]));
}

// Mirrors the FnCal 0.9.38+ PUT handler for a standard recurring completion:
// the master is rebuilt as the next active occurrence under the same UID and a
// completed archive VTODO is added with a new UID in the same collection.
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
    `UID:server-archive-${index}@fncal`, dueLine, 'SUMMARY:每日打卡', 'STATUS:COMPLETED',
    `COMPLETED:${stamp}`, 'PERCENT-COMPLETE:100',
    'X-FNCAL-ARCHIVED-OCCURRENCE:1', `X-FNCAL-NEXT-OCCURRENCE-ID:${uid}`,
    'END:VTODO', 'END:VCALENDAR', '',
  ].join('\r\n');
  const activeRaw = incomingRaw
    .replace(/^DUE;VALUE=DATE:\d{8}/mi, `DUE;VALUE=DATE:${nextDateDigits(dueDigits)}`)
    .replace(/^STATUS:COMPLETED/mi, 'STATUS:NEEDS-ACTION')
    .replace(/^(?:COMPLETED|PERCENT-COMPLETE):[^\r\n]*\r?\n?/gmi, '');
  return { archiveRaw, activeRaw };
}

async function makeCalDav(t) {
  const store = new Map();
  const requests = [];
  let revision = 0;
  let failNextPuts = 0;
  let failNextDeletes = 0;
  let nextPutFailure = null;
  let nextDeleteFailure = null;
  let strictDeletes = false;
  let putGate = null;
  let autoArchive = false;
  const server = await listen((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', async () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const current = store.get(req.url);
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      if (req.method === 'REPORT') {
        const responses = [...store.entries()].filter(([url]) => url.startsWith(req.url)).map(([url, item]) => (
          `<D:response><D:href>${escapeXml(url)}</D:href><D:propstat><D:prop><D:getetag>${escapeXml(item.etag)}</D:getetag>`
          + `<C:calendar-data>${escapeXml(item.raw)}</C:calendar-data></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`
        )).join('');
        res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
        res.end(`<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">${responses}</D:multistatus>`);
        return;
      }
      if (req.method === 'GET') {
        if (!current) { res.writeHead(404); res.end(); return; }
        res.writeHead(200, { 'Content-Type': 'text/calendar; charset=utf-8', ETag: current.etag });
        res.end(current.raw);
        return;
      }
      if (req.method === 'PUT') {
        if (failNextPuts > 0) {
          failNextPuts -= 1;
          res.writeHead(503, { 'Content-Type': 'text/plain' });
          res.end('temporarily unavailable');
          return;
        }
        if (nextPutFailure) {
          const failure = nextPutFailure;
          nextPutFailure = null;
          res.writeHead(failure.status, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end(failure.body);
          return;
        }
        if (req.headers['if-none-match'] === '*' && current) {
          res.writeHead(412); res.end('precondition failed'); return;
        }
        if (req.headers['if-match'] && (!current || req.headers['if-match'] !== current.etag)) {
          res.writeHead(412); res.end('precondition failed'); return;
        }
        if (putGate) {
          const gate = putGate;
          putGate = null;
          gate.arrived();
          await gate.released;
          if (res.destroyed) return;
        }
        const etag = `"etag-${++revision}"`;
        const archivable = autoArchive && current && /^RRULE:/mi.test(current.raw)
          && /^STATUS:COMPLETED/mi.test(body) && !/^X-FNCAL-ARCHIVED-OCCURRENCE:/mi.test(current.raw);
        if (archivable) {
          const { archiveRaw, activeRaw } = serverCompleteRewrite(current.raw, body, revision);
          store.set(`/cal/tasks/server-archive-${revision}.ics`, { raw: archiveRaw, etag: `"archive-${revision}"` });
          store.set(req.url, { raw: activeRaw, etag });
        } else {
          store.set(req.url, { raw: body, etag });
        }
        res.writeHead(current ? 204 : 201, { ETag: etag });
        res.end();
        return;
      }
      if (req.method === 'DELETE') {
        if (failNextDeletes > 0) {
          failNextDeletes -= 1;
          res.writeHead(503, { 'Content-Type': 'text/plain' });
          res.end('temporarily unavailable');
          return;
        }
        if (nextDeleteFailure) {
          const failure = nextDeleteFailure;
          nextDeleteFailure = null;
          res.writeHead(failure.status, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end(failure.body);
          return;
        }
        if (strictDeletes) {
          if (!req.headers['if-match']) {
            res.writeHead(428, { 'Content-Type': 'text/plain' });
            res.end('If-Match required');
            return;
          }
          if (!current || req.headers['if-match'] !== current.etag) {
            res.writeHead(412, { 'Content-Type': 'text/plain' });
            res.end('precondition failed');
            return;
          }
        }
        if (!current) { res.writeHead(404); res.end(); return; }
        store.delete(req.url);
        res.writeHead(204); res.end();
        return;
      }
      res.writeHead(405); res.end();
    });
  });
  t.after(() => close(server));
  const base = `http://127.0.0.1:${server.address().port}/`;
  return {
    base, store, requests,
    failNextPuts(count) { failNextPuts = count; },
    failNextDeletes(count) { failNextDeletes = count; },
    failNextPutWith(status, body) { nextPutFailure = { status, body: String(body || '') }; },
    failNextDeleteWith(status, body) { nextDeleteFailure = { status, body: String(body || '') }; },
    setStrictDeletes(value) { strictDeletes = Boolean(value); },
    setAutoArchive(value) { autoArchive = Boolean(value); },
    holdNextPut() {
      let markArrived;
      let release;
      const arrived = new Promise((resolve) => { markArrived = resolve; });
      const released = new Promise((resolve) => { release = resolve; });
      putGate = { arrived: markArrived, released };
      return { arrived, release };
    },
    cfg: { serverUrl: base, username: 'alice', password: 'secret', allowInsecure: true },
  };
}

function changeFor(server, uid, raw, kind = 'create') {
  return {
    kind, url: `${server.base}cal/tasks/${uid}.ics`, href: `/cal/tasks/${uid}.ics`,
    calendarId: 'tasks', uid, raw,
  };
}

function runtimeFor() {
  return {
    calendars: [{ id: 'tasks', displayName: '任务', url: 'http://127.0.0.1/cal/tasks/' }],
    resources: [], items: [],
  };
}

test('new task is written to queue and calendar cache before background upload', async (t) => {
  const s = await makeCalDav(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fncal-outbox-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'outbox.json');
  const runtime = runtimeFor();
  const events = [];
  let cacheCalls = 0;
  const queue = createTaskOutbox({
    runtime, filePath: file, accountKey: 'account-a', clientConfig: () => s.cfg,
    persistCache: () => { cacheCalls += 1; return true; },
    onChange: (event) => { events.push(event); },
    retryBaseMs: 100, autoStart: false,
  });
  const uid = 'desktop-async-create@fncal-desktop';
  const raw = taskRaw({ uid, summary: '离线新增任务' });
  const result = await queue.enqueue(changeFor(s, uid, raw));
  assert.deepEqual(result, { queued: true });
  // The disk state and optimistic runtime are already complete before any
  // upload is started.
  assert.equal(queue.size, 1);
  assert.equal(cacheCalls, 1);
  assert.equal(fs.existsSync(file), true);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.entries.length, 1);
  assert.equal(saved.entries[0].rev, 1);
  assert.equal(runtime.resources.length, 1);
  assert.equal(runtime.resources[0].raw, raw);
  assert.equal(events.includes('queued'), true);
  await queue.flush();
  assert.equal(queue.size, 0);
  assert.equal(s.store.size, 1);
  assert.equal(s.store.get(`/cal/tasks/${uid}.ics`).raw, raw);
  assert.equal(runtime.resources[0].etag, '"etag-1"');
});

test('failed upload remains durable across restart and retries automatically without duplicates', async (t) => {
  const s = await makeCalDav(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fncal-outbox-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'outbox.json');
  const runtime = runtimeFor();
  const uid = 'desktop-retry-after-restart@fncal-desktop';
  const raw = taskRaw({ uid, summary: '断网重试任务' });

  // First process: service unavailable. The local record must not disappear.
  s.failNextPuts(1);
  const offline = createTaskOutbox({
    runtime, filePath: file, accountKey: 'account-a', clientConfig: () => s.cfg,
    persistCache: () => true, retryBaseMs: 60, retryMaxMs: 120,
  });
  await offline.enqueue(changeFor(s, uid, raw));
  assert.equal(await offline.flush(), false);
  assert.equal(offline.size, 1);
  assert.equal(offline.status().entries[0].attempts, 1);
  assert.match(offline.status().lastError, /503|服务|unavailable/i);
  assert.equal(s.store.size, 0);
  assert.ok(runtime.resources[0].raw.includes('断网重试任务'));
  offline.stop();

  // Simulated app restart: a fresh instance reads the pending entry and
  // uploads the same pre-generated UID after the service recovers.
  const restarted = createTaskOutbox({
    runtime, filePath: file, accountKey: 'account-a', clientConfig: () => s.cfg,
    persistCache: () => true, retryBaseMs: 60, retryMaxMs: 120,
  });
  restarted.load();
  assert.equal(restarted.size, 1);
  assert.equal(restarted.status().entries[0].uid, uid);
  restarted.resume();
  const deadline = Date.now() + 2000;
  while (restarted.size && Date.now() < deadline) await new Promise((r) => setTimeout(r, 30));
  restarted.stop();
  assert.equal(restarted.size, 0);
  assert.equal(s.store.size, 1);
  assert.equal(s.requests.filter((r) => r.method === 'PUT').length, 2);
  assert.equal(s.requests.filter((r) => r.method === 'PUT' && r.headers['if-none-match'] === '*').length, 2);

  const third = createTaskOutbox({ runtime, filePath: file, accountKey: 'account-a', clientConfig: () => s.cfg });
  third.load();
  assert.equal(third.size, 0);
});

test('a lost response is reconciled by GET and never creates the same task twice', async (t) => {
  const s = await makeCalDav(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fncal-outbox-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const runtime = runtimeFor();
  const uid = 'desktop-lost-response@fncal-desktop';
  const raw = taskRaw({ uid, summary: '响应丢失任务' });
  // Pretend the first request reached the server, but the response was lost.
  // The mock's first PUT succeeds and the retry hits If-None-Match: * -> 412.
  const originalHandle = s.store;
  const queue = createTaskOutbox({
    runtime, filePath: path.join(dir, 'outbox.json'), accountKey: 'account-a',
    clientConfig: () => s.cfg,
    persistCache: () => true, retryBaseMs: 50, retryMaxMs: 100, autoStart: false,
  });
  // Prime the server with the exact body, as if the earlier PUT landed.
  originalHandle.set(`/cal/tasks/${uid}.ics`, { raw, etag: '"etag-lost"' });
  await queue.enqueue(changeFor(s, uid, raw));
  assert.equal(await queue.flush(), true);
  assert.equal(queue.size, 0);
  assert.equal(s.store.size, 1);
  assert.equal(s.requests.filter((r) => r.method === 'PUT').length, 1);
  assert.equal(s.requests.filter((r) => r.method === 'GET').length, 1);
  assert.equal(runtime.resources[0].etag, '"etag-lost"');
  assert.equal(runtime.resources[0].raw, raw);
});

test('cache write failure cannot dequeue the only durable copy; next retry succeeds', async (t) => {
  const s = await makeCalDav(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fncal-outbox-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const runtime = runtimeFor();
  const uid = 'desktop-cache-failure@fncal-desktop';
  let cacheWrites = 0;
  const queue = createTaskOutbox({
    runtime, filePath: path.join(dir, 'outbox.json'), accountKey: 'account-a',
    clientConfig: () => s.cfg,
    // 1: enqueue; 2: server accepted but local cache write fails.
    persistCache: () => { cacheWrites += 1; return cacheWrites !== 2; },
    retryBaseMs: 60000, autoStart: false,
  });
  await queue.enqueue(changeFor(s, uid, taskRaw({ uid })));
  assert.equal(await queue.flush(), false);
  assert.equal(queue.size, 1);
  assert.equal(s.store.size, 1, 'server already has the first successful PUT');
  assert.equal(queue.status().entries[0].attempts, 1);
  const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'outbox.json'), 'utf8'));
  assert.equal(onDisk.entries.length, 1);
  // Retry: the server copy is identical, so GET reconciliation adopts it.
  // The retry first re-attempts the same conditional create (rejected with
  // 412), then reads and adopts the accepted copy. Only one resource exists.
  assert.equal(await queue.flush(), true);
  assert.equal(queue.size, 0);
  assert.equal(s.store.size, 1);
  assert.equal(s.requests.filter((r) => r.method === 'PUT').length, 2);
  assert.equal(s.requests.filter((r) => r.method === 'GET').length, 1);
});

test('rollback before any upload reverts locally; restore and completion follow cached flags', async (t) => {
  const s = await makeCalDav(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fncal-outbox-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const runtime = runtimeFor();
  const uid = 'desktop-existing@fncal-desktop';
  const baseRaw = taskRaw({ uid, summary: '已有任务', extra: ['SEQUENCE:1'] });
  const url = `${s.base}cal/tasks/${uid}.ics`;
  s.store.set(`/cal/tasks/${uid}.ics`, { raw: baseRaw, etag: '"seed-1"' });
  runtime.resources.push({
    calendarId: 'tasks', href: `/cal/tasks/${uid}.ics`, url, raw: baseRaw, etag: '"seed-1"', component: 'VTODO',
  });
  const queue = createTaskOutbox({
    runtime, filePath: path.join(dir, 'outbox.json'), accountKey: 'account-a', clientConfig: () => s.cfg,
    persistCache: () => true, retryBaseMs: 60000, autoStart: false,
  });
  const doneRaw = taskRaw({
    uid, summary: '已有任务', percent: '100', completed: '20261217T010203Z', extra: ['SEQUENCE:2'],
  });
  assert.equal((await queue.enqueue(changeFor(s, uid, doneRaw, 'complete'))).queued, true);
  // Clicking again before any network activity returns to the exact server
  // body (ignoring volatile timestamps), so there is no pointless upload.
  const reverted = await queue.enqueue(changeFor(s, uid, taskRaw({ uid, summary: '已有任务', extra: ['SEQUENCE:9'] }), 'complete'));
  assert.deepEqual(reverted, { queued: false, reverted: true });
  assert.equal(queue.size, 0);
  assert.equal(runtime.resources[0].etag, '"seed-1"');
  assert.equal(s.requests.filter((r) => r.method === 'PUT').length, 0);
});

test('task semantic comparison ignores volatile stamps and detects meaningful changes', () => {
  const uid = 'canonical@fncal-desktop';
  const a = taskRaw({ uid, summary: '比对', percent: '100', completed: '20261217T010000Z', extra: ['SEQUENCE:1', 'LAST-MODIFIED:20261217T010000Z'] });
  const b = taskRaw({ uid, summary: '比对', percent: '100', completed: '20261217T010000Z', extra: ['SEQUENCE:99', 'LAST-MODIFIED:20261217T020000Z'] });
  const c = taskRaw({ uid, summary: '比对', extra: ['SEQUENCE:1'] });
  assert.equal(_internal.taskRawEquivalent(a, b), true);
  assert.equal(_internal.taskRawEquivalent(a, c), false);
  assert.equal(_internal.taskRawEquivalent(a, 'not a calendar'), false);
});

function outboxFor(t, s, runtime, file, overrides = {}) {
  return createTaskOutbox({
    runtime, filePath: file, accountKey: 'account-a', clientConfig: () => s.cfg,
    persistCache: () => true, retryBaseMs: 60000, retryMaxMs: 60000, autoStart: false,
    ...overrides,
  });
}

function seedExistingTask(s, runtime, uid, summary) {
  const raw = taskRaw({ uid, summary, extra: ['SEQUENCE:1'] });
  const href = `/cal/tasks/${uid}.ics`;
  const url = `${s.base}cal/tasks/${uid}.ics`;
  s.store.set(href, { raw, etag: '"seed-1"' });
  runtime.resources.push({ calendarId: 'tasks', href, url, raw, etag: '"seed-1"', component: 'VTODO' });
  runtime.items.push({ id: `${uid}:20261217`, kind: 'task', uid, calendarId: 'tasks', href, url, summary, completed: false });
  return { raw, href, url };
}

test('deleting a task removes it locally and persists the queue before any DELETE request', async (t) => {
  const s = await makeCalDav(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fncal-outbox-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'outbox.json');
  const runtime = runtimeFor();
  const uid = 'desktop-delete-local@fncal-desktop';
  const seeded = seedExistingTask(s, runtime, uid, '本地立即删除');
  let cacheCalls = 0;
  const events = [];
  const queue = outboxFor(t, s, runtime, file, {
    persistCache: () => { cacheCalls += 1; return true; },
    onChange: (event) => events.push(event),
  });
  const result = await queue.enqueueDelete({
    kind: 'delete', url: seeded.url, href: seeded.href, calendarId: 'tasks', uid, raw: '',
  });
  assert.deepEqual(result, { queued: true, deleted: true });
  assert.equal(runtime.resources.length, 0, 'resource is gone before upload starts');
  assert.equal(runtime.items.length, 0, 'expanded task is gone before upload starts');
  assert.equal(s.requests.length, 0, 'enqueueDelete did not wait for or start network I/O');
  assert.equal(cacheCalls, 1);
  assert.equal(events.includes('queued'), true);
  const disk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(disk.entries.length, 1);
  assert.equal(disk.entries[0].kind, 'delete');
  assert.equal(disk.entries[0].uid, uid);
  assert.equal(disk.entries[0].raw, '');
  assert.equal(await queue.flush(), true);
  assert.equal(queue.size, 0);
  assert.equal(s.store.size, 0);
  assert.equal(s.requests.filter((r) => r.method === 'DELETE').length, 1);
});

test('offline delete survives restart and automatic retry without resurrecting the task', async (t) => {
  const s = await makeCalDav(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fncal-outbox-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'outbox.json');
  const runtime = runtimeFor();
  const uid = 'desktop-delete-offline@fncal-desktop';
  const seeded = seedExistingTask(s, runtime, uid, '断网删除任务');
  s.failNextDeletes(1);
  const offline = outboxFor(t, s, runtime, file);
  await offline.enqueueDelete({ kind: 'delete', url: seeded.url, href: seeded.href, calendarId: 'tasks', uid });
  assert.equal(await offline.flush(), false);
  assert.equal(offline.size, 1);
  assert.equal(offline.status().entries[0].kind, 'delete');
  assert.equal(offline.status().entries[0].attempts, 1);
  assert.match(offline.status().lastError, /503|服务|unavailable/i);
  assert.equal(runtime.resources.length, 0);
  assert.equal(s.store.has(seeded.href), true, 'server still has the record while the request fails');
  offline.stop();

  // Restart with a fresh instance and a stale full snapshot that still has
  // the task. The tombstone must be replayed over the snapshot, not treated
  // as an empty PUT that would recreate the resource.
  runtime.resources.push({ calendarId: 'tasks', href: seeded.href, url: seeded.url, raw: seeded.raw, etag: '"seed-1"', component: 'VTODO' });
  runtime.items.push({ id: `${uid}:20261217`, kind: 'task', uid, calendarId: 'tasks', href: seeded.href, url: seeded.url, summary: '断网删除任务', completed: false });
  const restarted = outboxFor(t, s, runtime, file, { retryBaseMs: 30, retryMaxMs: 60 });
  restarted.load();
  assert.equal(restarted.size, 1);
  assert.equal(restarted.status().entries[0].kind, 'delete');
  await restarted.reapplyOptimistic();
  assert.equal(runtime.resources.length, 0);
  assert.equal(runtime.items.length, 0);
  restarted.resume();
  const deadline = Date.now() + 2000;
  while (restarted.size && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
  restarted.stop();
  assert.equal(restarted.size, 0);
  assert.equal(s.store.size, 0);
  assert.equal(s.requests.filter((r) => r.method === 'DELETE').length, 2);
  assert.equal(s.requests.filter((r) => r.method === 'PUT').length, 0);

  const third = outboxFor(t, s, runtime, file);
  third.load();
  assert.equal(third.size, 0);
});

test('deleting an unsent new task cancels its creation with one tombstone and an idempotent 404', async (t) => {
  const s = await makeCalDav(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fncal-outbox-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const runtime = runtimeFor();
  const uid = 'desktop-create-then-delete@fncal-desktop';
  const queue = outboxFor(t, s, runtime, path.join(dir, 'outbox.json'));
  const change = changeFor(s, uid, taskRaw({ uid, summary: '新建后立即删除' }));
  await queue.enqueue(change);
  assert.equal(runtime.resources.length, 1);
  await queue.enqueueDelete({ ...change, kind: 'delete', raw: '' });
  assert.equal(runtime.resources.length, 0);
  assert.equal(queue.size, 1);
  assert.equal(queue.status().entries[0].kind, 'delete');
  assert.equal(await queue.flush(), true);
  assert.equal(queue.size, 0);
  assert.equal(s.store.size, 0);
  assert.equal(s.requests.filter((r) => r.method === 'PUT').length, 0);
  assert.equal(s.requests.filter((r) => r.method === 'DELETE').length, 1);
});

test('delete coalesces over a failed offline edit and leaves a durable tombstone', async (t) => {
  const s = await makeCalDav(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fncal-outbox-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'outbox.json');
  const runtime = runtimeFor();
  const uid = 'desktop-edit-then-delete@fncal-desktop';
  const seeded = seedExistingTask(s, runtime, uid, '编辑后断网删除');
  s.failNextPuts(1);
  const queue = outboxFor(t, s, runtime, file);
  const editedRaw = taskRaw({ uid, summary: '离线编辑后的版本', extra: ['SEQUENCE:2'] });
  await queue.enqueue(changeFor(s, uid, editedRaw, 'update'));
  assert.equal(await queue.flush(), false);
  assert.equal(queue.status().entries[0].attempts, 1);
  s.failNextDeletes(1);
  await queue.enqueueDelete({ kind: 'delete', url: seeded.url, href: seeded.href, calendarId: 'tasks', uid });
  assert.equal(runtime.resources.length, 0);
  assert.equal(queue.size, 1);
  assert.equal(queue.status().entries[0].kind, 'delete');
  const tombstone = JSON.parse(fs.readFileSync(file, 'utf8')).entries[0];
  assert.equal(tombstone.kind, 'delete');
  assert.equal(tombstone.raw, '');
  assert.equal(await queue.flush(), false);
  assert.equal(queue.status().entries[0].attempts, 1, 'the delete retry counter reset after coalescing');
  // Simulate another restart; only the DELETE retry may now run.
  const restarted = outboxFor(t, s, runtime, file);
  restarted.load();
  assert.equal(restarted.status().entries[0].kind, 'delete');
  assert.equal(await restarted.flush(), true);
  assert.equal(restarted.size, 0);
  assert.equal(s.store.has(seeded.href), false);
  assert.equal(s.requests.filter((r) => r.method === 'PUT').length, 1);
  assert.equal(s.requests.filter((r) => r.method === 'DELETE').length, 2);
});

test('delete queued while a PUT is in flight waits for that PUT, then deletes the same URL', async (t) => {
  const s = await makeCalDav(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fncal-outbox-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'outbox.json');
  const runtime = runtimeFor();
  const uid = 'desktop-delete-during-put@fncal-desktop';
  const seeded = seedExistingTask(s, runtime, uid, '在途更新');
  const queue = outboxFor(t, s, runtime, file);
  const editedRaw = taskRaw({ uid, summary: '正在上传的更新', extra: ['SEQUENCE:2'] });
  await queue.enqueue(changeFor(s, uid, editedRaw, 'update'));
  const gate = s.holdNextPut();
  t.after(() => gate.release());
  const flushing = queue.flush();
  await gate.arrived;
  assert.equal(s.requests.filter((r) => r.method === 'PUT').length, 1);
  // The user deletes while the conditional PUT is still waiting on the
  // server. Locally the task vanishes immediately and rev changes.
  await queue.enqueueDelete({ kind: 'delete', url: seeded.url, href: seeded.href, calendarId: 'tasks', uid });
  assert.equal(runtime.resources.length, 0);
  assert.equal(queue.status().entries[0].kind, 'delete');
  assert.equal(queue.status().entries[0].rev, 2);
  gate.release();
  assert.equal(await flushing, true);
  assert.equal(queue.size, 0);
  assert.equal(s.store.size, 0);
  assert.deepEqual(s.requests.map((r) => r.method), ['PUT', 'DELETE']);
  const deleted = s.requests.find((r) => r.method === 'DELETE');
  assert.equal(deleted.url, seeded.href, 'DELETE targets the same resource created/updated by the PUT');
});

test('a lost DELETE response is reconciled by an idempotent 404 on retry', async (t) => {
  const s = await makeCalDav(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fncal-outbox-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const runtime = runtimeFor();
  const uid = 'desktop-delete-lost-response@fncal-desktop';
  const seeded = seedExistingTask(s, runtime, uid, '删除响应丢失');
  const queue = outboxFor(t, s, runtime, path.join(dir, 'outbox.json'));
  await queue.enqueueDelete({ kind: 'delete', url: seeded.url, href: seeded.href, calendarId: 'tasks', uid });
  // The server removed the resource, but the client never saw the response.
  s.store.delete(seeded.href);
  assert.equal(await queue.flush(), true);
  assert.equal(queue.size, 0);
  assert.equal(s.requests.filter((r) => r.method === 'DELETE').length, 1);
  assert.equal(runtime.resources.length, 0);
});

test('delete stays queued when persisting the cache fails, and converges on the next attempt', async (t) => {
  const s = await makeCalDav(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fncal-outbox-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'outbox.json');
  const runtime = runtimeFor();
  const uid = 'desktop-delete-cache-failure@fncal-desktop';
  const seeded = seedExistingTask(s, runtime, uid, '缓存写入失败');
  let cacheWrites = 0;
  const queue = outboxFor(t, s, runtime, file, {
    // 1: enqueue; 2: server confirmed DELETE but cache write fails; 3: retry.
    persistCache: () => { cacheWrites += 1; return cacheWrites !== 2; },
  });
  await queue.enqueueDelete({ kind: 'delete', url: seeded.url, href: seeded.href, calendarId: 'tasks', uid });
  assert.equal(cacheWrites, 1);
  // Prime the pending queue as if enqueue's cache write had succeeded; the
  // next cache write is the flush write that now fails after the DELETE.
  cacheWrites = 1;
  assert.equal(await queue.flush(), false);
  assert.equal(queue.size, 1, 'the durable tombstones remains to cover the failed cache write');
  assert.equal(s.store.size, 0, 'server already accepted DELETE');
  const restarted = outboxFor(t, s, runtime, file);
  restarted.load();
  assert.equal(restarted.size, 1);
  assert.equal(await restarted.flush(), true);
  assert.equal(restarted.size, 0);
  // A repeated DELETE returns 404; it is treated as convergence.
  assert.deepEqual(s.requests.map((r) => r.method), ['DELETE', 'DELETE']);
});

// --- v0.5: drag-to-reschedule uses the same durable local-first queue for
// VTODO and VEVENT. These tests exercise real conditional PUT/GET traffic
// against the local CalDAV mock, including one-off, offline restart and a
// recurring exception.

function eventRaw({
  uid = 'event-drag@fncal-desktop', summary = '移动会议',
  start = '20261222T010000Z', end = '20261222T020000Z', extra = [],
} = {}) {
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Test//FnCal//ZH',
    'BEGIN:VEVENT', `UID:${uid}`, 'DTSTAMP:20261201T010203Z', 'LAST-MODIFIED:20261201T010203Z',
    `DTSTART:${start}`, `DTEND:${end}`, `SUMMARY:${summary}`, 'DESCRIPTION:原备注', 'LOCATION:会议室',
    'X-FNCAL-COLOR:#9355DC', 'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT15M', 'DESCRIPTION:提前提醒', 'END:VALARM',
    ...extra, 'END:VEVENT', 'END:VCALENDAR', '',
  ].join('\r\n');
}

function icsValue(raw, name, kind = 'event', index = 0) {
  const parsed = parseICS(raw);
  return getValue((kind === 'task' ? parsed.tasks : parsed.events)[index] || {}, name);
}

async function seedExistingEvent(s, runtime, uid, raw) {
  const href = `/cal/events/${uid}.ics`;
  const url = `${s.base}cal/events/${uid}.ics`;
  s.store.set(href, { raw, etag: '"seed-1"' });
  const calendar = { id: 'events', displayName: '日程', url: `${s.base}cal/events/`, components: ['VEVENT'], color: '#3171e0' };
  runtime.calendars.push(calendar);
  const resource = { calendarId: 'events', href, url, raw, etag: '"seed-1"', component: 'VEVENT' };
  runtime.resources.push(resource);
  runtime.range = { startMs: new Date(2026, 11, 1).getTime(), endMs: new Date(2027, 0, 15).getTime() };
  runtime.items = await expandResources([resource], [calendar], runtime.range);
  return { raw, href, url, calendar, resource };
}

function localDay(ms) {
  return edit.localDateKey(ms);
}

function localFirstContext(s, runtime, queue) {
  return {
    runtime,
    clientConfig: () => s.cfg,
    enqueueTask: (change) => queue.enqueue(change),
    enqueueTaskDelete: (change) => queue.enqueueDelete(change),
    async syncNow() { throw new Error('local-first mutation must not perform a synchronous full refresh'); },
  };
}

test('new event is created locally first, expanded immediately, then uploaded through the outbox', async (t) => {
  const s = await makeCalDav(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fncal-outbox-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'outbox.json');
  const runtime = runtimeFor();
  const calendar = { id: 'events', displayName: '日程', url: `${s.base}cal/events/`, components: ['VEVENT'], color: '#3171e0' };
  runtime.calendars.push(calendar);
  runtime.range = { startMs: new Date(2026, 11, 1).getTime(), endMs: new Date(2027, 0, 15).getTime() };
  const queue = outboxFor(t, s, runtime, file);
  const result = await applyMutation(localFirstContext(s, runtime, queue), {
    action: 'create', kind: 'event', calendarId: 'events', title: '本地新建日程',
    allDay: true, startDate: '2026-12-24', endDate: '2026-12-24',
  });
  assert.equal(result.ok, true);
  assert.equal(result.queued, true);
  assert.equal(result.message, '日程已新建，正在后台同步');
  assert.equal(s.requests.length, 0, 'create returns before any network I/O');
  assert.equal(queue.size, 1);
  assert.equal(queue.status().entries[0].component, 'VEVENT');
  assert.equal(queue.status().entries[0].kind, 'create');
  assert.equal(runtime.resources.length, 1);
  assert.equal(runtime.items.length, 1, 'new event is visible in the current range immediately');
  assert.equal(runtime.items[0].kind, 'event');
  assert.equal(runtime.items[0].title, '本地新建日程');
  assert.equal(runtime.items[0].startDate, '2026-12-24');
  const disk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(disk.entries[0].component, 'VEVENT');
  assert.match(disk.entries[0].raw, /BEGIN:VEVENT/);
  assert.equal(await queue.flush(), true);
  assert.equal(queue.size, 0);
  assert.deepEqual(s.requests.map((r) => r.method), ['PUT']);
  assert.equal(s.requests[0].headers['if-none-match'], '*');
  assert.equal(s.store.size, 1);
  assert.equal(runtime.items.length, 1);
  assert.equal(runtime.resources[0].etag, '"etag-1"');
});

test('deleting an event removes it locally first, keeps a tombstone offline and deletes the same URL', async (t) => {
  const s = await makeCalDav(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fncal-outbox-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'outbox.json');
  const runtime = runtimeFor();
  const uid = 'event-delete-local@fncal-desktop';
  const seeded = await seedExistingEvent(s, runtime, uid, eventRaw({ uid, summary: '本地立即删除日程' }));
  const queue = outboxFor(t, s, runtime, file);
  const result = await applyMutation(localFirstContext(s, runtime, queue), {
    action: 'delete', kind: 'event', itemId: runtime.items[0].id,
  });
  assert.equal(result.ok, true);
  assert.equal(result.queued, true);
  assert.equal(result.message, '日程已删除，正在后台同步');
  assert.equal(s.requests.length, 0, 'delete returns before any network I/O');
  assert.equal(queue.size, 1);
  assert.equal(queue.status().entries[0].component, 'VEVENT');
  assert.equal(queue.status().entries[0].kind, 'delete');
  assert.equal(runtime.resources.length, 0, 'event resource disappears locally immediately');
  assert.equal(runtime.items.length, 0, 'expanded events disappear locally immediately');
  const disk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(disk.entries[0].component, 'VEVENT');
  assert.equal(disk.entries[0].kind, 'delete');
  assert.equal(disk.entries[0].raw, '');
  assert.equal(await queue.flush(), true);
  assert.equal(queue.size, 0);
  assert.deepEqual(s.requests.map((r) => r.method), ['DELETE']);
  assert.equal(s.requests[0].url, seeded.href);
  assert.equal(s.requests[0].headers['if-match'], '"seed-1"');
  assert.equal(s.store.size, 0);
});

test('deleting one occurrence of a recurring event is queued locally as an EXDATE update', async (t) => {
  const s = await makeCalDav(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fncal-outbox-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const runtime = runtimeFor();
  const uid = 'event-weekly-delete@fncal-desktop';
  const raw = eventRaw({ uid, summary: '每周例会', extra: ['RRULE:FREQ=WEEKLY;BYDAY=TU'] });
  const seeded = await seedExistingEvent(s, runtime, uid, raw);
  const first = runtime.items.slice().sort((a, b) => a.startMs - b.startMs)[0];
  const beforeCount = runtime.items.length;
  const queue = outboxFor(t, s, runtime, path.join(dir, 'outbox.json'));
  const result = await applyMutation(localFirstContext(s, runtime, queue), {
    action: 'delete', kind: 'event', itemId: first.id,
  });
  assert.equal(result.queued, true);
  assert.equal(result.message, '本次日程已删除，正在后台同步');
  assert.equal(s.requests.length, 0);
  assert.equal(queue.size, 1);
  assert.equal(queue.status().entries[0].component, 'VEVENT');
  assert.equal(queue.status().entries[0].kind, 'update');
  assert.match(queue._internal.entries[0].raw, /EXDATE/);
  assert.equal(runtime.items.length, beforeCount - 1, 'only that occurrence disappears locally');
  assert.equal(await queue.flush(), true);
  assert.deepEqual(s.requests.map((r) => r.method), ['PUT']);
  assert.equal(s.requests[0].headers['if-match'], '"seed-1"');
  assert.match(s.store.get(seeded.href).raw, /EXDATE/);
  assert.equal(runtime.items.length, beforeCount - 1);
});

test('dragging a timed event paints locally first, then writes one conditional VEVENT update', async (t) => {
  const s = await makeCalDav(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fncal-outbox-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'outbox.json');
  const runtime = runtimeFor();
  const uid = 'event-drag-local@fncal-desktop';
  const seeded = await seedExistingEvent(s, runtime, uid, eventRaw({ uid, summary: '改名不丢属性' }));
  const original = runtime.items[0];
  const originalStart = new Date(original.startMs);
  const duration = original.endMs - original.startMs;
  const queue = outboxFor(t, s, runtime, file);
  const ctx = localFirstContext(s, runtime, queue);

  const result = await applyMutation(ctx, {
    action: 'reschedule', kind: 'event', itemId: original.id, targetDate: '2026-12-24',
  });
  assert.equal(result.ok, true);
  assert.equal(result.queued, true);
  assert.equal(result.message, '日程已改期，正在后台同步');
  assert.equal(s.requests.length, 0, 'drag returns before any network I/O');
  assert.equal(queue.size, 1);
  assert.equal(runtime.resources.length, 1);
  assert.equal(runtime.items.length, 1, 'local occurrence is not duplicated while moving');
  const moved = runtime.items[0];
  assert.equal(localDay(moved.startMs), '2026-12-24');
  assert.equal(new Date(moved.startMs).getHours(), originalStart.getHours(), 'move keeps local start time');
  assert.equal(new Date(moved.startMs).getMinutes(), originalStart.getMinutes());
  assert.equal(moved.endMs - moved.startMs, duration, 'move keeps event duration');
  assert.equal(s.store.get(seeded.href).raw, seeded.raw, 'server is untouched until the worker flushes');
  const disk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(disk.entries.length, 1);
  assert.equal(disk.entries[0].component, 'VEVENT');
  assert.equal(disk.entries[0].kind, 'update');
  assert.equal(disk.entries[0].uid, uid);
  assert.match(disk.entries[0].raw, /DTSTART:\d{8}T\d{6}Z/);

  assert.equal(await queue.flush(), true);
  assert.equal(queue.size, 0);
  assert.deepEqual(s.requests.map((r) => r.method), ['PUT']);
  const req = s.requests[0];
  assert.equal(req.headers['if-match'], '"seed-1"');
  assert.equal(req.headers['if-none-match'], undefined);
  assert.equal(icsValue(req.body, 'UID'), uid);
  assert.equal(icsValue(req.body, 'SUMMARY'), '改名不丢属性');
  assert.equal(icsValue(req.body, 'DESCRIPTION'), '原备注');
  assert.equal(icsValue(req.body, 'LOCATION'), '会议室');
  assert.equal(icsValue(req.body, 'X-FNCAL-COLOR'), '#9355DC');
  assert.match(req.body, /BEGIN:VALARM\r?\nACTION:DISPLAY/);
  const expectedStart = new Date(2026, 11, 24, originalStart.getHours(), originalStart.getMinutes(), originalStart.getSeconds()).getTime();
  assert.equal(icsValue(req.body, 'DTSTART'), edit.utcStamp(expectedStart));
  assert.equal(icsValue(req.body, 'DTEND'), edit.utcStamp(expectedStart + duration));
  assert.equal(s.store.get(seeded.href).raw, req.body);
  assert.equal(runtime.resources[0].etag, '"etag-1"');
  assert.equal(localDay(runtime.items[0].startMs), '2026-12-24');
});

test('offline event drag survives restart, reapplies over a stale snapshot and auto-retries once', async (t) => {
  const s = await makeCalDav(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fncal-outbox-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'outbox.json');
  const uid = 'event-drag-offline@fncal-desktop';
  const raw = eventRaw({ uid, summary: '断网拖拽日程' });
  const runtime = runtimeFor();
  const seeded = await seedExistingEvent(s, runtime, uid, raw);
  const queue = outboxFor(t, s, runtime, file, { retryBaseMs: 100, retryMaxMs: 100 });
  const result = await applyMutation(localFirstContext(s, runtime, queue), {
    action: 'reschedule', kind: 'event', itemId: runtime.items[0].id, targetDate: '2026-12-24',
  });
  assert.equal(result.queued, true);
  s.failNextPuts(1);
  assert.equal(await queue.flush(), false);
  assert.equal(queue.size, 1);
  assert.equal(queue.status().entries[0].component, 'VEVENT');
  assert.equal(queue.status().entries[0].attempts, 1);
  assert.equal(s.store.get(seeded.href).raw, raw, 'failed upload leaves the server copy unchanged');
  assert.equal(localDay(runtime.items[0].startMs), '2026-12-24', 'optimistic occurrence stays moved');
  queue.stop();

  // App restart: cache/outbox come from disk, a fresh full snapshot still has
  // the old server body. Tombstone/overlay logic must repaint the new slot.
  const restartedRuntime = runtimeFor();
  await seedExistingEvent(s, restartedRuntime, uid, raw);
  assert.equal(localDay(restartedRuntime.items[0].startMs), '2026-12-22', 'pre-restart server snapshot is stale');
  const restarted = outboxFor(t, s, restartedRuntime, file, { retryBaseMs: 100, retryMaxMs: 100 });
  restarted.load();
  assert.equal(restarted.size, 1);
  assert.equal(restarted.status().entries[0].component, 'VEVENT');
  await restarted.reapplyOptimistic();
  assert.equal(restartedRuntime.resources.length, 1);
  assert.equal(restartedRuntime.items.length, 1);
  assert.equal(localDay(restartedRuntime.items[0].startMs), '2026-12-24');
  restarted.resume();
  const deadline = Date.now() + 2500;
  while (restarted.size && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
  restarted.stop();
  assert.equal(restarted.size, 0);
  assert.deepEqual(s.requests.map((r) => r.method), ['PUT', 'PUT']);
  assert.ok(s.requests.every((r) => r.headers['if-match'] === '"seed-1"'), 'retry is an update of the same resource');
  assert.match(s.store.get(seeded.href).raw, new RegExp(edit.utcStamp(localFirstStartMs(restartedRuntime, uid))));
  assert.equal(s.store.size, 1, 'no second event resource was created');
  assert.equal(localDay(restartedRuntime.items[0].startMs), '2026-12-24');
  const third = outboxFor(t, s, restartedRuntime, file);
  third.load();
  assert.equal(third.size, 0);
});

function localFirstStartMs(runtime, uid) {
  return runtime.items.find((it) => it.uid === uid).startMs;
}

test('a lost event-update response reconciles by GET and never uploads the change twice', async (t) => {
  const s = await makeCalDav(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fncal-outbox-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'outbox.json');
  const runtime = runtimeFor();
  const uid = 'event-lost-response@fncal-desktop';
  const seeded = await seedExistingEvent(s, runtime, uid, eventRaw({ uid, summary: '响应丢失日程' }));
  const queue = outboxFor(t, s, runtime, file);
  await applyMutation(localFirstContext(s, runtime, queue), {
    action: 'reschedule', kind: 'event', itemId: runtime.items[0].id, targetDate: '2026-12-25',
  });
  const desired = queue._internal.entries[0].raw;
  // The previous PUT reached FnCal and was stored with a fresh ETag, but its
  // response was lost. A server-added timestamp must not defeat comparison.
  const serverCopy = desired.replace(/LAST-MODIFIED:[^\r\n]+/, 'LAST-MODIFIED:20990101T000000Z');
  s.store.set(seeded.href, { raw: serverCopy, etag: '"etag-lost"' });
  assert.equal(await queue.flush(), true);
  assert.equal(queue.size, 0);
  assert.deepEqual(s.requests.map((r) => r.method), ['PUT', 'GET'], 'no duplicate PUT after reconciliation');
  assert.equal(s.store.size, 1);
  assert.equal(runtime.resources[0].etag, '"etag-lost"');
  assert.equal(runtime.resources[0].raw, serverCopy);
  assert.equal(localDay(runtime.items[0].startMs), '2026-12-25');
});

test('dragging one occurrence of a weekly event keeps the RRULE master and writes one moved exception', async (t) => {
  const s = await makeCalDav(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fncal-outbox-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'outbox.json');
  const runtime = runtimeFor();
  const uid = 'event-weekly-drag@fncal-desktop';
  const raw = eventRaw({
    uid, summary: '每周例会', extra: ['RRULE:FREQ=WEEKLY;BYDAY=TU'],
  });
  await seedExistingEvent(s, runtime, uid, raw);
  assert.ok(runtime.items.length >= 4, 'fixture expands to multiple weekly occurrences');
  assert.equal(runtime.items.some((it) => localDay(it.startMs) === '2026-12-22'), true);
  const beforeCount = runtime.items.length;
  const first = runtime.items.slice().sort((a, b) => a.startMs - b.startMs)[0];
  assert.equal(first.recurringInstance, true);
  const queue = outboxFor(t, s, runtime, file);
  const result = await applyMutation(localFirstContext(s, runtime, queue), {
    action: 'reschedule', kind: 'event', itemId: first.id, targetDate: '2026-12-24',
  });
  assert.equal(result.queued, true);
  assert.equal(result.message, '本次日程已改期，正在后台同步');
  assert.equal(s.requests.length, 0);
  const desired = queue._internal.entries[0].raw;
  const parsed = parseICS(desired);
  assert.equal(parsed.events.length, 2, 'master plus exactly one RECURRENCE-ID override');
  assert.equal(getValue(parsed.events[0], 'RRULE'), 'FREQ=WEEKLY;BYDAY=TU', 'series rule is untouched');
  assert.equal(getValue(parsed.events[0], 'DTSTART'), '20261222T010000Z', 'series anchor is untouched');
  assert.equal(getValue(parsed.events[0], 'SUMMARY'), '每周例会');
  const override = parsed.events.find((ev) => getValue(ev, 'RECURRENCE-ID'));
  assert.equal(getValue(override, 'RECURRENCE-ID'), '20261222T010000Z');
  assert.equal(getValue(override, 'SUMMARY'), '每周例会');
  assert.notEqual(getValue(override, 'DTSTART'), '20261222T010000Z');
  // Immediate optimistic expansion uses runtime.range for recurring events.
  assert.equal(runtime.items.length, beforeCount, 'one occurrence moved, series length preserved locally');
  assert.equal(runtime.items.some((it) => localDay(it.startMs) === '2026-12-22'), false, 'old slot vacated locally');
  assert.equal(runtime.items.some((it) => localDay(it.startMs) === '2026-12-24'), true, 'new slot visible locally');
  assert.equal(await queue.flush(), true);
  assert.deepEqual(s.requests.map((r) => r.method), ['PUT']);
  assert.equal(s.requests[0].headers['if-match'], '"seed-1"');
  assert.equal(s.store.get(`/cal/events/${uid}.ics`).raw, desired);
  assert.equal(runtime.items.some((it) => localDay(it.startMs) === '2026-12-24'), true, 'moved occurrence stays after sync');
});

test('dragging a task updates its DUE locally first and uploads the same resource idempotently', async (t) => {
  const s = await makeCalDav(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fncal-outbox-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'outbox.json');
  const runtime = runtimeFor();
  const uid = 'drag-all-day-task@fncal-desktop';
  const raw = taskRaw({
    uid, summary: '拖动全天任务',
    extra: ['DESCRIPTION:任务备注', 'X-FNCAL-COLOR:#D73B3C', 'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT15M', 'END:VALARM'],
  });
  const href = `/cal/tasks/${uid}.ics`;
  const url = `${s.base}cal/tasks/${uid}.ics`;
  s.store.set(href, { raw, etag: '"seed-task"' });
  runtime.resources.push({ calendarId: 'tasks', href, url, raw, etag: '"seed-task"', component: 'VTODO' });
  runtime.items = await expandResources(runtime.resources, runtime.calendars, null);
  assert.equal(runtime.items[0].startDate, '2026-12-17');
  const queue = outboxFor(t, s, runtime, file);
  const result = await applyMutation(localFirstContext(s, runtime, queue), {
    action: 'reschedule', kind: 'task', itemId: runtime.items[0].id, targetDate: '2026-12-19',
  });
  assert.equal(result.ok, true);
  assert.equal(result.queued, true);
  assert.equal(result.message, '任务已改期，正在后台同步');
  assert.equal(s.requests.length, 0, 'task drag is also local-first');
  assert.equal(runtime.items.length, 1);
  assert.equal(runtime.items[0].startDate, '2026-12-19', 'optimistic task slot moved before network');
  const disk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(disk.entries[0].component, 'VTODO');
  assert.equal(disk.entries[0].kind, 'update');
  assert.equal(disk.entries[0].uid, uid);
  assert.equal(await queue.flush(), true);
  assert.equal(queue.size, 0);
  assert.deepEqual(s.requests.map((r) => r.method), ['PUT']);
  assert.equal(s.requests[0].headers['if-match'], '"seed-task"');
  assert.equal(icsValue(s.requests[0].body, 'DUE', 'task'), '20261219');
  assert.equal(icsValue(s.requests[0].body, 'SUMMARY', 'task'), '拖动全天任务');
  assert.equal(icsValue(s.requests[0].body, 'DESCRIPTION', 'task'), '任务备注');
  assert.equal(icsValue(s.requests[0].body, 'X-FNCAL-COLOR', 'task'), '#D73B3C');
  assert.match(s.requests[0].body, /BEGIN:VALARM/);
  assert.equal(runtime.items[0].startDate, '2026-12-19');
  assert.equal(s.store.size, 1, 'same task resource updated');
  const again = await applyMutation(localFirstContext(s, runtime, queue), {
    action: 'reschedule', kind: 'task', itemId: runtime.items[0].id, targetDate: '2026-12-19',
  });
  assert.equal(again.unchanged, true);
  assert.equal(again.queued, false);
  assert.equal(queue.size, 0, 'dropping onto the current day is a no-op');
});

test('dragging a timed task preserves its time of day across the optimistic move and server write', async (t) => {
  const s = await makeCalDav(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fncal-outbox-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'outbox.json');
  const runtime = runtimeFor();
  const uid = 'drag-timed-task@fncal-desktop';
  const originalMs = new Date(2026, 11, 17, 23, 30).getTime();
  const raw = taskRaw({
    uid, summary: '定时任务', due: `DUE:${edit.utcStamp(originalMs)}`,
    extra: ['BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT15M', 'END:VALARM'],
  });
  const href = `/cal/tasks/${uid}.ics`;
  const url = `${s.base}cal/tasks/${uid}.ics`;
  s.store.set(href, { raw, etag: '"seed-timed-task"' });
  runtime.resources.push({ calendarId: 'tasks', href, url, raw, etag: '"seed-timed-task"', component: 'VTODO' });
  runtime.items = await expandResources(runtime.resources, runtime.calendars, null);
  assert.equal(runtime.items[0].allDay, false);
  assert.equal(runtime.items[0].startMs, originalMs);
  const queue = outboxFor(t, s, runtime, file);
  const result = await applyMutation(localFirstContext(s, runtime, queue), {
    action: 'reschedule', kind: 'task', itemId: runtime.items[0].id, targetDate: '2026-12-19',
  });
  const targetMs = new Date(2026, 11, 19, 23, 30).getTime();
  assert.equal(result.queued, true);
  assert.equal(s.requests.length, 0);
  assert.equal(runtime.items[0].startMs, targetMs, 'optimistic move keeps 23:30 local time');
  assert.equal(runtime.items[0].allDay, false);
  assert.equal(await queue.flush(), true);
  assert.deepEqual(s.requests.map((r) => r.method), ['PUT']);
  assert.equal(s.requests[0].headers['if-match'], '"seed-timed-task"');
  assert.equal(icsValue(s.requests[0].body, 'DUE', 'task'), edit.utcStamp(targetMs));
  assert.match(s.requests[0].body, /BEGIN:VALARM/);
  assert.equal(runtime.items[0].startMs, targetMs, 'server round-trip renders the same timed slot');
  const again = await applyMutation(localFirstContext(s, runtime, queue), {
    action: 'reschedule', kind: 'task', itemId: runtime.items[0].id, targetDate: '2026-12-19',
  });
  assert.equal(again.unchanged, true);
  assert.equal(again.queued, false);
  assert.equal(queue.size, 0);
});

test('completing a recurring task in the outbox uploads a standard completion and queues no history copy', async (t) => {
  const s = await makeCalDav(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fncal-outbox-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'outbox.json');
  const runtime = runtimeFor();
  runtime.calendars[0].url = `${s.base}cal/tasks/`;
  const uid = 'repeat-history@fncal-desktop';
  const raw = taskRaw({
    uid, summary: '每日打卡', due: 'DUE;VALUE=DATE:20261217',
    extra: [
      'RRULE:FREQ=DAILY',
      `X-FNCAL-REPEAT-ANCHOR:${edit.utcStamp(new Date(2026, 11, 17).getTime())}`,
      'DESCRIPTION:重复任务备注', 'LOCATION:书桌', 'X-FNCAL-COLOR:#088657',
    ],
  });
  const href = `/cal/tasks/${uid}.ics`;
  const url = `${s.base}cal/tasks/${uid}.ics`;
  s.store.set(href, { raw, etag: '"seed-repeat"' });
  runtime.resources.push({ calendarId: 'tasks', href, url, raw, etag: '"seed-repeat"', component: 'VTODO' });
  runtime.items = await expandResources(runtime.resources, runtime.calendars, null);
  assert.equal(runtime.items.length, 1);
  assert.equal(runtime.items[0].startDate, '2026-12-17');
  const queue = outboxFor(t, s, runtime, file);

  const result = await applyMutation(localFirstContext(s, runtime, queue), {
    action: 'complete', kind: 'task', itemId: runtime.items[0].id,
  });
  assert.equal(result.ok, true);
  assert.equal(result.queued, true);
  assert.equal(result.message, '本次已完成，下次到期 2026-12-18');
  assert.equal(s.requests.length, 0, 'completion is local-first');
  assert.equal(queue.size, 1, 'only the master update is durable');
  assert.equal(runtime.resources.length, 1);
  assert.equal(runtime.items.length, 1, 'optimistic view has only the completed master; no client history entry');
  const masterItem = runtime.items[0];
  assert.equal(masterItem.uid, uid);
  assert.equal(masterItem.startDate, '2026-12-17');
  assert.equal(masterItem.completed, true);
  assert.equal('historyOf' in masterItem, false);
  const savedQueue = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal('historyOf' in savedQueue.entries[0], false, 'retired history fields are not persisted');
  assert.equal('historyCompletedAt' in savedQueue.entries[0], false);

  // A restart before upload replays the master entry over a stale server snapshot.
  const stale = runtimeFor();
  stale.resources.push({ calendarId: 'tasks', href, url, raw, etag: '"seed-repeat"', component: 'VTODO' });
  stale.items = await expandResources(stale.resources, stale.calendars, null);
  const restarted = outboxFor(t, s, stale, file);
  restarted.load();
  assert.equal(restarted.size, 1);
  await restarted.reapplyOptimistic();
  assert.equal(stale.items.length, 1);
  const replayed = stale.items.find((it) => it.uid === uid);
  assert.equal(replayed.startDate, '2026-12-17');
  assert.equal(replayed.completed, true);
  restarted.stop();

  assert.equal(await queue.flush(), true);
  assert.equal(queue.size, 0);
  assert.deepEqual(s.requests.map((r) => r.method), ['PUT']);
  assert.equal(s.requests[0].headers['if-match'], '"seed-repeat"');
  assert.equal(icsValue(s.requests[0].body, 'DUE', 'task'), '20261217');
  assert.equal(icsValue(s.requests[0].body, 'STATUS', 'task'), 'COMPLETED');
  assert.match(s.requests[0].body, /^COMPLETED:\d{8}T\d{6}Z$/mi);
  assert.doesNotMatch(s.requests[0].body, /X-FNCAL-HISTORY-OF/);
  assert.equal(s.store.size, 1);

  // A fresh full snapshot expands to the completed master (servers that do not
  // archive yet keep the same completed row on the original date).
  const fresh = runtimeFor();
  for (const [path, entry] of s.store) {
    const itemHref = path.startsWith('/') ? path : `/${path}`;
    fresh.resources.push({
      calendarId: 'tasks', href: itemHref, url: `${s.base.slice(0, -1)}${itemHref}`,
      raw: entry.raw, etag: entry.etag, component: 'VTODO',
    });
  }
  const freshItems = await expandResources(fresh.resources, fresh.calendars, null);
  assert.equal(freshItems.length, 1);
  assert.equal(freshItems[0].uid, uid);
  assert.equal(freshItems[0].startDate, '2026-12-17');
  assert.equal(freshItems[0].completed, true);
});

test('server-written archives are shown directly from the server snapshot without client merging', async (t) => {
  const s = await makeCalDav(t);
  s.setAutoArchive(true);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fncal-outbox-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'outbox.json');
  const runtime = runtimeFor();
  runtime.calendars[0].url = `${s.base}cal/tasks/`;
  const uid = 'repeat-server-archive@fncal-desktop';
  const raw = taskRaw({
    uid, summary: '每日打卡', due: 'DUE;VALUE=DATE:20261217',
    extra: ['RRULE:FREQ=DAILY', `X-FNCAL-REPEAT-ANCHOR:${edit.utcStamp(new Date(2026, 11, 17).getTime())}`],
  });
  const href = `/cal/tasks/${uid}.ics`;
  const url = `${s.base}cal/tasks/${uid}.ics`;
  s.store.set(href, { raw, etag: '"seed-repeat"' });
  runtime.resources.push({ calendarId: 'tasks', href, url, raw, etag: '"seed-repeat"', component: 'VTODO' });
  runtime.items = await expandResources(runtime.resources, runtime.calendars, null);
  const uploaded = [];
  const queue = outboxFor(t, s, runtime, file, { onUploaded: (entry) => uploaded.push(entry) });

  const result = await applyMutation(localFirstContext(s, runtime, queue), {
    action: 'complete', kind: 'task', itemId: runtime.items[0].id,
  });
  assert.equal(result.queued, true);
  assert.equal(queue.size, 1);
  assert.equal(runtime.items.length, 1, 'optimistic view has only the completed master');

  assert.equal(await queue.flush(), true);
  assert.equal(queue.size, 0);
  assert.deepEqual(s.requests.map((r) => r.method), ['PUT'], 'no archive lookup and no client history PUT');
  assert.equal(s.store.size, 2, 'server holds the advanced master and its own archive');
  const storedRaw = [...s.store.values()].map((entry) => entry.raw).join('\n');
  assert.doesNotMatch(storedRaw, /X-FNCAL-HISTORY-OF/);
  assert.match(storedRaw, /X-FNCAL-ARCHIVED-OCCURRENCE:1/);
  assert.equal(uploaded.length, 1, 'upload hook runs so the app can refresh the rewritten resources');
  assert.equal(uploaded[0].kind, 'complete');
  assert.match(uploaded[0].raw, /^RRULE:FREQ=DAILY/mi);

  // A regular server snapshot returns both tasks; the client renders them as-is.
  const fresh = runtimeFor();
  for (const [path, entry] of s.store) {
    const itemHref = path.startsWith('/') ? path : `/${path}`;
    fresh.resources.push({
      calendarId: 'tasks', href: itemHref, url: `${s.base.slice(0, -1)}${itemHref}`,
      raw: entry.raw, etag: entry.etag, component: 'VTODO',
    });
  }
  const freshItems = await expandResources(fresh.resources, fresh.calendars, null);
  assert.equal(freshItems.length, 2);
  const master = freshItems.find((it) => it.uid === uid);
  const archive = freshItems.find((it) => it.uid !== uid);
  assert.equal(master.startDate, '2026-12-18');
  assert.equal(master.completed, false);
  assert.equal(archive.startDate, '2026-12-17');
  assert.equal(archive.completed, true);
  assert.equal(archive.title, '每日打卡');
  assert.equal('historyOf' in archive, false);
});

test('legacy queued client history copies are dropped when the outbox loads', async (t) => {
  const s = await makeCalDav(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fncal-outbox-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'outbox.json');
  const runtime = runtimeFor();
  const legacyUid = 'legacy-history@fncal-desktop';
  const legacyRaw = taskRaw({ uid: legacyUid, summary: '旧版历史副本', due: 'DUE;VALUE=DATE:20261217', extra: ['STATUS:COMPLETED', 'X-FNCAL-HISTORY-OF:master-1'] });
  const legacyUrl = `${s.base}cal/tasks/${legacyUid}.ics`;
  runtime.resources.push({ calendarId: 'tasks', href: `/cal/tasks/${legacyUid}.ics`, url: legacyUrl, raw: legacyRaw, etag: '', component: 'VTODO' });
  runtime.items.push({ id: `tasks|${legacyUid}||0`, kind: 'task', uid: legacyUid, calendarId: 'tasks', completed: true, title: '旧版历史副本' });

  const masterUid = 'legacy-master@fncal-desktop';
  const masterRaw = taskRaw({ uid: masterUid, summary: '主任务', due: 'DUE;VALUE=DATE:20261218' });
  fs.writeFileSync(file, JSON.stringify({
    version: 1,
    accountKey: 'account-a',
    entries: [
      {
        id: 'legacy-history-entry', url: legacyUrl, href: `/cal/tasks/${legacyUid}.ics`,
        calendarId: 'tasks', uid: legacyUid, kind: 'create', isCreate: true,
        raw: legacyRaw, rev: 1, attempts: 0,
        historyOf: 'master-1', historyCompletedAt: 1797465600000,
      },
      {
        id: 'master-entry', url: `${s.base}cal/tasks/${masterUid}.ics`, href: `/cal/tasks/${masterUid}.ics`,
        calendarId: 'tasks', uid: masterUid, kind: 'update', isCreate: false,
        raw: masterRaw, rev: 1, attempts: 0,
      },
    ],
    updatedAt: 1,
  }), 'utf8');

  const queue = createTaskOutbox({
    runtime, filePath: file, accountKey: 'account-a', clientConfig: () => s.cfg,
    persistCache: () => true, autoStart: false,
  });
  queue.load();
  assert.equal(queue.size, 1, 'legacy client history entry is dropped');
  assert.equal(queue.status().entries[0].uid, masterUid);
  assert.equal(runtime.resources.some((r) => r.raw && r.raw.includes('X-FNCAL-HISTORY-OF')), false);
  assert.equal(runtime.resources.some((r) => r.calendarId === 'tasks' && r.raw && r.raw.includes(legacyUid)), false);
  assert.equal(runtime.items.some((it) => it.uid === legacyUid), false, 'optimistic local history copy is removed');
  const rewritten = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(rewritten.entries.length, 1);
  assert.equal(rewritten.entries[0].uid, masterUid);
  assert.equal('historyOf' in rewritten.entries[0], false);
  assert.equal('historyCompletedAt' in rewritten.entries[0], false);
  queue.stop();
});

test('outbox DELETE sends If-Match and reconciles a 412 by GET then retrying with the fresh ETag', async (t) => {
  const s = await makeCalDav(t);
  s.setStrictDeletes(true);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fncal-outbox-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const runtime = runtimeFor();
  const uid = 'desktop-delete-if-match@fncal-desktop';
  const seeded = seedExistingTask(s, runtime, uid, '条件删除任务');
  // The server copy changed after the client snapshot: the first conditional
  // DELETE must fail with 412 and the second must use the ETag read from GET.
  s.store.set(seeded.href, { raw: seeded.raw, etag: '"server-new"' });
  const queue = outboxFor(t, s, runtime, path.join(dir, 'outbox.json'));
  await queue.enqueueDelete({ kind: 'delete', url: seeded.url, href: seeded.href, calendarId: 'tasks', uid });
  assert.equal(await queue.flush(), true);
  assert.equal(queue.size, 0);
  assert.deepEqual(s.requests.map((r) => r.method), ['DELETE', 'GET', 'DELETE']);
  const deletes = s.requests.filter((r) => r.method === 'DELETE');
  assert.equal(deletes[0].headers['if-match'], '"seed-1"');
  assert.equal(deletes[1].headers['if-match'], '"server-new"');
  assert.equal(s.requests.find((r) => r.method === 'GET').url, seeded.href);
  assert.equal(s.store.has(seeded.href), false);
  queue.stop();
});

test('outbox 403 failures map to specific shared-calendar reasons, version guidance or server details', async (t) => {
  const s = await makeCalDav(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fncal-outbox-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // Shared read-write calendar: cannot create or delete.
  const sharedRuntime = runtimeFor();
  sharedRuntime.calendars = [{
    id: 'tasks', displayName: '团队任务', url: `${s.base}cal/tasks/`, components: ['VTODO'],
    shared: true, ownerName: '张三', privilegesKnown: true, privileges: ['read', 'write-content'],
  }];
  const sharedQueue = outboxFor(t, s, sharedRuntime, path.join(dir, 'shared.json'));
  const createUid = 'shared-create-denied@fncal-desktop';
  s.failNextPutWith(403, '<D:error xmlns:D="DAV:"><D:need-privileges/></D:error>');
  await sharedQueue.enqueue(changeFor(s, createUid, taskRaw({ uid: createUid, summary: '共享新建' })));
  assert.equal(await sharedQueue.flush(), false);
  assert.match(sharedQueue.status().lastError, /共享日历（发起人：张三）/);
  assert.match(sharedQueue.status().lastError, /读写成员不能新建事项/);
  assert.doesNotMatch(sharedQueue.status().lastError, /可能是只读日历/);
  sharedQueue._internal.entries.length = 0;
  sharedQueue.stop();

  const deleteRuntime = runtimeFor();
  deleteRuntime.calendars = sharedRuntime.calendars.map((cal) => ({ ...cal }));
  const deleteUid = 'shared-delete-denied@fncal-desktop';
  const seededDelete = seedExistingTask(s, deleteRuntime, deleteUid, '共享删除');
  const deleteQueue = outboxFor(t, s, deleteRuntime, path.join(dir, 'shared-delete.json'));
  await deleteQueue.enqueueDelete({ kind: 'delete', url: seededDelete.url, href: seededDelete.href, calendarId: 'tasks', uid: deleteUid });
  s.failNextDeleteWith(403, 'shared delete forbidden');
  assert.equal(await deleteQueue.flush(), false);
  assert.match(deleteQueue.status().lastError, /读写成员只能修改已有事项，不能删除事项/);
  deleteQueue.stop();

  // Personal writable calendar + old server version: a 403 create mentions
  // the FnCal version requirement and the server detail.
  const legacyRuntime = runtimeFor();
  legacyRuntime.serverVersion = '1.0.24';
  const legacyQueue = outboxFor(t, s, legacyRuntime, path.join(dir, 'legacy.json'));
  const legacyUid = 'legacy-create-denied@fncal-desktop';
  s.failNextPutWith(403, 'UID 后缀不受支持');
  await legacyQueue.enqueue(changeFor(s, legacyUid, taskRaw({ uid: legacyUid, summary: '旧版新建' })));
  assert.equal(await legacyQueue.flush(), false);
  const legacyError = legacyQueue.status().lastError;
  assert.match(legacyError, /1\.0\.24 版本过旧/);
  assert.match(legacyError, /1\.0\.27/);
  assert.match(legacyError, /UID 后缀不受支持/);
  legacyQueue.stop();

  // Updating an existing shared item: a 403 with a server reason is surfaced
  // verbatim instead of the old generic read-only guess.
  const updateRuntime = runtimeFor();
  updateRuntime.calendars = sharedRuntime.calendars.map((cal) => ({ ...cal }));
  const updateUid = 'shared-update-denied@fncal-desktop';
  const seededUpdate = seedExistingTask(s, updateRuntime, updateUid, '共享更新');
  const updateQueue = outboxFor(t, s, updateRuntime, path.join(dir, 'shared-update.json'));
  const updatedRaw = taskRaw({ uid: updateUid, summary: '共享改名', extra: ['SEQUENCE:2'] });
  await updateQueue.enqueue(changeFor(s, updateUid, updatedRaw, 'update'));
  s.failNextPutWith(403, '该共享日历不允许修改重复规则');
  assert.equal(await updateQueue.flush(), false);
  const updateError = updateQueue.status().lastError;
  assert.match(updateError, /HTTP 403/);
  assert.match(updateError, /该共享日历不允许修改重复规则/);
  assert.doesNotMatch(updateError, /可能是只读日历/);
  assert.equal(s.store.has(seededUpdate.href), true);
  updateQueue.stop();
});
