'use strict';

// Durable, coalescing write-behind queue for task and event resources.
//
// A click first changes runtime.resources/items and is flushed to both the
// outbox and the normal calendar cache. Network work happens afterwards.
// Existing resources use If-Match on the last server ETag; new resources use a
// pre-generated UUID with If-None-Match: *. A 412 after a lost response is
// resolved by GET + semantic comparison, so a retry never creates a duplicate.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const caldav = require('./caldav.cjs');
const { expandResources, putResource, getResource } = caldav;
const { parseICS } = require('./ics.cjs');
const calendarHelpers = require('../shared/calendar-helpers.js');

const IGNORED_PROPERTIES = new Set(['DTSTAMP', 'LAST-MODIFIED', 'CREATED', 'SEQUENCE', 'PRODID', 'X-FNCAL-LAST-COMPLETED']);

function canonicalComponent(raw, component) {
  if (!raw) return null;
  let parsed;
  try { parsed = parseICS(raw); } catch { return null; }
  const isEvent = String(component || 'VTODO').toUpperCase() === 'VEVENT';
  const components = isEvent ? (parsed.events || []) : (parsed.tasks || []);
  if (!components.length || (!isEvent && components.length !== 1)) return null;
  const blocks = [];
  // Compare direct properties semantically (name + sorted parameters + value)
  // instead of line order/folding. A recurring event may contain a master and
  // several RECURRENCE-ID overrides, so every VEVENT block is canonicalised.
  for (const comp of components) {
    const lines = [];
    for (const prop of comp.props || []) {
      const name = String(prop.name || '').toUpperCase();
      if (!name || IGNORED_PROPERTIES.has(name)) continue;
      const params = Object.keys(prop.params || {}).sort()
        .map((key) => `${key}=${String(prop.params[key]).toUpperCase()}`).join(';');
      lines.push(`${name};${params}:${prop.value}`);
    }
    lines.sort();
    blocks.push(lines.join('\n'));
  }
  blocks.sort();
  return blocks.join('\n--COMPONENT--\n');
}

function canonicalTask(raw) {
  return canonicalComponent(raw, 'VTODO');
}

function resourceRawEquivalent(rawA, rawB, component = 'VTODO') {
  const a = canonicalComponent(rawA, component);
  const b = canonicalComponent(rawB, component);
  return Boolean(a) && Boolean(b) && a === b;
}

function taskRawEquivalent(rawA, rawB) {
  return resourceRawEquivalent(rawA, rawB, 'VTODO');
}

function friendlyMessage(err) {
  if (err && err.message) return String(err.message);
  return String(err || '网络同步失败');
}

function rawHasUid(raw, uid) {
  if (!raw || !uid) return false;
  const escaped = String(uid).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^UID:${escaped}(?:\\s|$)`, 'mi').test(raw);
}

function entryKind(entry) {
  return entry && entry.component === 'VEVENT' ? 'event' : 'task';
}

function entryComponent(entry) {
  return entry && entry.component === 'VEVENT' ? 'VEVENT' : 'VTODO';
}

function createTaskOutbox(options = {}) {
  const runtime = options.runtime;
  const filePath = options.filePath;
  const accountKey = String(options.accountKey || '');
  const clientConfig = options.clientConfig;
  const persistCache = options.persistCache || (() => true);
  const onChange = options.onChange || (() => {});
  const onUploaded = typeof options.onUploaded === 'function' ? options.onUploaded : null;
  const retryBaseMs = Math.max(100, Number(options.retryBaseMs) || 2000);
  const retryMaxMs = Math.max(retryBaseMs, Number(options.retryMaxMs) || 60000);
  // Production always starts the worker immediately. Unit tests may disable
  // the initial timer so persistence and failure paths can be inspected
  // synchronously before calling flush() themselves.
  const autoStart = options.autoStart !== false;

  let entries = [];
  let flushing = null;
  let retryTimer = null;
  let stopped = false;
  let lastError = '';
  let lastSuccessAt = 0;
  let writeCounter = 0;
  let mutationCount = 0;

  function writeQueue() {
    if (!filePath) return;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${++writeCounter}.tmp`;
    const payload = { version: 1, accountKey, entries, updatedAt: Date.now() };
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
  }

  // Older builds queued a fallback completed-occurrence copy alongside the
  // master advance. The server owns occurrence archiving now, so drop those
  // legacy entries (and their optimistic local copy) instead of uploading a
  // duplicate, and never carry the retired history fields forward.
  function isLegacyHistoryEntry(entry) {
    if (!entry || typeof entry !== 'object') return false;
    if (entry.historyOf || entry.historyCompletedAt) return true;
    return typeof entry.raw === 'string' && /^X-FNCAL-HISTORY-OF:/mi.test(entry.raw);
  }

  function load() {
    entries = [];
    if (!filePath) return;
    try {
      const saved = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      const list = Array.isArray(saved) ? saved : (Array.isArray(saved && saved.entries) ? saved.entries : []);
      if (saved && saved.accountKey && saved.accountKey !== accountKey) return;
      const valid = list.filter((e) => e && e.url && (e.kind === 'delete' || e.raw) && e.uid && e.calendarId);
      const kept = [];
      let cleaned = false;
      for (const item of valid) {
        if (isLegacyHistoryEntry(item)) {
          removeLocal(item);
          cleaned = true;
          continue;
        }
        const entry = {
          ...item,
          component: item.component === 'VEVENT' ? 'VEVENT' : 'VTODO',
          kind: item.kind === 'delete' ? 'delete' : (item.kind || 'update'),
          raw: item.kind === 'delete' ? '' : item.raw,
          rev: Number(item.rev) || 1,
          attempts: Number(item.attempts) || 0,
          attempted: Boolean(item.attempted),
        };
        if ('historyOf' in entry) { delete entry.historyOf; cleaned = true; }
        if ('historyCompletedAt' in entry) { delete entry.historyCompletedAt; cleaned = true; }
        kept.push(entry);
      }
      entries = kept;
      if (cleaned) writeQueue();
    } catch { entries = []; }
  }

  function status() {
    return {
      pending: entries.length,
      syncing: Boolean(flushing),
      lastError,
      lastSuccessAt,
      entries: entries.map((e) => ({
        id: e.id, kind: e.kind || 'update', component: e.component || 'VTODO', url: e.url, uid: e.uid, calendarId: e.calendarId, isCreate: Boolean(e.isCreate),
        rev: e.rev || 1, attempts: e.attempts || 0, lastError: e.lastError || '', updatedAt: e.updatedAt || 0,
      })),
    };
  }

  function findResource(entry) {
    const component = entryComponent(entry);
    return runtime.resources.find((r) => r && r.url === entry.url)
      || runtime.resources.find((r) => r && String(r.calendarId) === String(entry.calendarId) && r.component === component && rawHasUid(r.raw, entry.uid));
  }

  async function refreshItems(entry) {
    const kind = entryKind(entry);
    const resource = findResource(entry);
    if (!resource) {
      runtime.items = runtime.items.filter((it) => !(it.kind === kind && String(it.calendarId) === String(entry.calendarId) && it.uid === entry.uid));
      return;
    }
    const calendar = (runtime.calendars || []).find((c) => String(c.id) === String(entry.calendarId));
    let fresh = [];
    if (calendar) {
      // Recurring VEVENTs must be expanded inside the visible window. The
      // renderer publishes that window through calendar:view (runtime.range);
      // outside the real app, tests may omit it and still expect a moved
      // one-off event to remain visible. Tasks ignore the range entirely.
      const fallbackRange = { startMs: Date.now() - 366 * 86400000, endMs: Date.now() + 366 * 86400000 };
      const range = runtime.range && Number.isFinite(runtime.range.startMs) && Number.isFinite(runtime.range.endMs)
        ? runtime.range : fallbackRange;
      try { fresh = await expandResources([resource], [calendar], range); } catch { fresh = []; }
    }
    runtime.items = (runtime.items || []).filter((it) => !(it.kind === kind && String(it.calendarId) === String(entry.calendarId) && it.uid === entry.uid));
    runtime.items.push(...fresh.filter((it) => it.kind === kind));
  }

  function ensureResource(entry) {
    const component = entry.component === 'VEVENT' ? 'VEVENT' : 'VTODO';
    let resource = findResource(entry);
    if (!resource) {
      runtime.resources = Array.isArray(runtime.resources) ? runtime.resources : [];
      resource = {
        href: entry.href || new URL(entry.url).pathname,
        url: entry.url,
        etag: '',
        raw: entry.raw,
        component,
        calendarId: entry.calendarId,
      };
      runtime.resources.push(resource);
    }
    resource.raw = entry.raw;
    resource.etag = entry.isCreate ? '' : (entry.baseEtag || '');
    return resource;
  }

  // A delete is a tombstone: the resource and all expanded occurrences
  // disappear locally, including when a pending delete is replayed over a
  // fresh full snapshot after an offline restart.
  function removeLocal(entry) {
    const component = entryComponent(entry);
    const kind = entryKind(entry);
    runtime.resources = (runtime.resources || []).filter((r) => r && !(
      r.url === entry.url
      || (r.component === component && String(r.calendarId) === String(entry.calendarId) && rawHasUid(r.raw, entry.uid))
    ));
    runtime.items = (runtime.items || []).filter((it) => !(
      it.kind === kind && String(it.calendarId) === String(entry.calendarId) && it.uid === entry.uid
    ));
  }

  function schedule(delayMs) {
    if (stopped) return;
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    retryTimer = setTimeout(() => {
      retryTimer = null;
      flush().catch(() => {});
    }, Math.max(0, delayMs));
    if (retryTimer.unref) retryTimer.unref();
  }

  function scheduleRetry() {
    if (!entries.length || stopped) return;
    const attempts = Math.max(1, ...entries.map((e) => Number(e.attempts) || 0));
    const delay = Math.min(retryMaxMs, retryBaseMs * (2 ** Math.min(attempts - 1, 6)));
    schedule(delay);
  }

  // Apply an optimistic resource mutation (VTODO or VEVENT) and persist BOTH
  // the queue and cache before returning to the renderer.
  async function enqueue(change) {
    if (!change || !change.url || !change.raw || !change.uid || !change.calendarId) throw new Error('事项待同步记录无效');
    const component = change.component === 'VEVENT' ? 'VEVENT' : 'VTODO';
    const currentResource = runtime.resources.find((r) => r && r.url === change.url);
    let entry = entries.find((e) => e.url === change.url);
    if (!entry) {
      entry = {
        id: crypto.randomUUID(),
        accountKey,
        url: change.url,
        href: change.href || (currentResource && currentResource.href) || new URL(change.url).pathname,
        calendarId: String(change.calendarId),
        uid: String(change.uid),
        component,
        kind: change.kind || 'update',
        isCreate: change.kind === 'create' || !currentResource,
        baseRaw: currentResource && currentResource.raw ? currentResource.raw : '',
        baseEtag: currentResource && currentResource.etag ? currentResource.etag : '',
        raw: change.raw,
        rev: 1,
        attempts: 0,
        lastError: '',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      entries.push(entry);
      mutationCount++;
    } else {
      entry.raw = change.raw;
      entry.component = component;
      entry.kind = change.kind || 'update';
      entry.rev = (Number(entry.rev) || 1) + 1;
      entry.updatedAt = Date.now();
      entry.attempts = 0;
      entry.lastError = '';
      if (change.href && !entry.href) entry.href = change.href;
      mutationCount++;
    }

    // Returning to the exact server state cancels a still-pending upload and
    // restores the original ETag, avoiding a pointless write.
    // Only a queue entry that has never touched the network can be cancelled
    // by returning to baseRaw. Once an upload was attempted, the server may
    // already hold it even though the response was lost; cancelling here would
    // leave the server at the opposite state. Such an undo is sent as a real
    // follow-up update (412 -> GET -> rebase in putWithReconciliation).
    if (!entry.isCreate && !entry.attempted && entry.baseRaw && resourceRawEquivalent(entry.baseRaw, entry.raw, component)) {
      entries = entries.filter((e) => e !== entry);
      if (currentResource) {
        currentResource.raw = entry.baseRaw;
        currentResource.etag = entry.baseEtag || '';
      }
      await refreshItems(entry);
      lastError = '';
      writeQueue();
      if (!persistCache()) throw new Error('无法写入本地日历缓存');
      onChange('reverted');
      return { queued: false, reverted: true };
    }

    ensureResource(entry);
    await refreshItems(entry);
    writeQueue();
    lastError = '';
    onChange('queued');
    // The durable queue is already on disk. Start the background worker even
    // if the calendar-cache write below fails: the queue must stay retryable
    // and the worker itself will not acknowledge anything until both writes
    // succeed.
    if (autoStart) schedule(0);
    if (!persistCache()) throw new Error('无法写入本地日历缓存');
    return { queued: true };
  }

  // Local-first deletion. It reuses the item's existing URL and queue entry,
  // so a PUT already in flight can settle before the DELETE runs; the entry is
  // not removed until the server confirms (or reports 404) and the updated
  // local cache has been persisted.
  async function enqueueDelete(change) {
    if (!change || !change.url || !change.uid || !change.calendarId) throw new Error('事项删除记录无效');
    const component = change.component === 'VEVENT' ? 'VEVENT' : 'VTODO';
    const currentResource = runtime.resources.find((r) => r && r.url === change.url)
      || runtime.resources.find((r) => r && r.component === component
        && String(r.calendarId) === String(change.calendarId) && rawHasUid(r.raw, change.uid));
    let entry = entries.find((e) => e.url === change.url)
      || entries.find((e) => String(e.calendarId) === String(change.calendarId) && e.uid === String(change.uid) && entryComponent(e) === component);
    if (!entry) {
      entry = {
        id: crypto.randomUUID(),
        accountKey,
        url: change.url,
        href: change.href || (currentResource && currentResource.href) || new URL(change.url).pathname,
        calendarId: String(change.calendarId),
        uid: String(change.uid),
        component,
        kind: 'delete',
        isCreate: false,
        baseRaw: currentResource && currentResource.raw ? currentResource.raw : '',
        baseEtag: currentResource && currentResource.etag ? currentResource.etag : '',
        raw: '',
        rev: 1,
        attempts: 0,
        attempted: false,
        lastError: '',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      entries.push(entry);
    } else {
      if (!entry.component) entry.component = component;
      entry.kind = 'delete';
      entry.raw = '';
      entry.isCreate = false;
      entry.rev = (Number(entry.rev) || 1) + 1;
      entry.updatedAt = Date.now();
      entry.attempts = 0;
      entry.lastError = '';
    }
    mutationCount++;
    // Remove locally before touching the network, then persist the queue
    // before the cache so a crash always leaves enough information to finish.
    removeLocal(entry);
    writeQueue();
    lastError = '';
    onChange('queued');
    if (autoStart) schedule(0);
    if (!persistCache()) throw new Error('无法写入本地日历缓存');
    return { queued: true, deleted: true };
  }

  async function deleteRemote(cfg, entry) {
    try {
      await caldav.deleteResource(cfg, { url: entry.url, ifMatch: entry.baseEtag || undefined });
      return { status: 204 };
    } catch (err) {
      // DELETE is idempotent: a resource already removed by an earlier
      // attempt (whose response was lost) is a successful convergence.
      const statusCode = Number(err && err.status);
      if (statusCode === 404) return { status: 404, reconciled: true };
      // Conditional DELETE conflict: reconcile against the server copy and
      // retry once with its current ETag (or converge on 404).
      if (statusCode === 412 || statusCode === 409) {
        const current = await getResource(cfg, entry.url);
        if (current.status === 404) return { status: 404, reconciled: true };
        if (current.status === 200) {
          entry.baseEtag = current.etag || '';
          try {
            const result = await caldav.deleteResource(cfg, { url: entry.url, ifMatch: current.etag || undefined });
            return { status: result.status, reconciled: true };
          } catch (retryErr) {
            if (Number(retryErr && retryErr.status) === 404) return { status: 404, reconciled: true };
            throw retryErr;
          }
        }
      }
      throw err;
    }
  }

  function outboxErrorMessage(err, entry) {
    const statusCode = Number(err && err.status);
    if (statusCode !== 403) return friendlyMessage(err);
    const calendars = Array.isArray(runtime.calendars) ? runtime.calendars : [];
    const cal = calendars.find((c) => c && String(c.id) === String(entry.calendarId)) || null;
    let action = 'edit';
    if (entry.kind === 'delete') action = 'delete';
    else if (entry.kind === 'create') action = 'create';
    else if (entry.kind === 'complete' && /^RRULE:/mi.test(entry.raw || '')) action = 'completeRecurring';
    return calendarHelpers.calendarWriteErrorMessage(cal, action, {
      serverDetail: err && err.serverDetail ? err.serverDetail : '',
      serverVersion: runtime.serverVersion || '',
    });
  }

  async function putWithReconciliation(cfg, entry, raw, rev) {
    const common = { url: entry.url, raw };
    const request = entry.isCreate
      ? { ...common, ifNoneMatch: true }
      : { ...common, ifMatch: entry.baseEtag || undefined };
    try {
      const result = await putResource(cfg, request);
      return { ...result, raw };
    } catch (err) {
      const statusCode = Number(err && err.status);
      if (![404, 409, 412].includes(statusCode)) throw err;
      const current = await getResource(cfg, entry.url);
      if (current.status === 404) {
        // A pending create may have reached the server after losing its
        // response in a reverse proxy. A 412 + GET 404 is a transient race;
        // surface it so the normal backoff retries the same UUID.
        if (statusCode === 412 || statusCode === 409) {
          if (entry.isCreate) throw err;
        }
        const result = await putResource(cfg, { ...common, ifNoneMatch: true });
        return { ...result, raw };
      }
      if (current.status !== 200) throw err;
      if (resourceRawEquivalent(current.raw, raw, entry.component || 'VTODO')) {
        // The previous PUT succeeded but its response was lost (or another
        // identical retry won the race). Adopt the server's copy and ETag.
        return { etag: current.etag, raw: current.raw, reconciled: true };
      }
      // Genuine conflict: rebase the local desired raw on the latest server
      // version and overwrite only this resource with its fresh ETag.
      const latest = entries.find((e) => e.id === entry.id);
      if (latest && Number(latest.rev) === rev) {
        latest.baseRaw = current.raw;
        latest.baseEtag = current.etag || '';
      }
      const result = await putResource(cfg, { ...common, ifMatch: current.etag || undefined });
      return { ...result, raw };
    }
  }

  async function flush() {
    if (stopped) return false;
    if (flushing) return flushing;
    if (!entries.length) { lastError = ''; onChange('idle'); return true; }
    flushing = (async () => {
      let failed = false;
      while (entries.length && !failed && !stopped) {
        let cfg;
        try { cfg = clientConfig(); } catch (err) { cfg = null; void err; }
        const entry = entries[0];
        if (!cfg) {
          entry.attempts = (Number(entry.attempts) || 0) + 1;
          entry.lastError = '尚未配置或无法读取 FnCal 连接，稍后自动重试';
          lastError = entry.lastError;
          writeQueue();
          onChange('failed');
          failed = true;
          break;
        }
        const rev = Number(entry.rev) || 1;
        const rawSnapshot = entry.raw;
        try {
          onChange('syncing');
          // Persist the fact that bytes may reach the server before sending.
          // A crash during the request then resumes through reconciliation
          // instead of treating the queue as safely cancellable.
          entry.attempted = true;
          writeQueue();
          const deleting = entry.kind === 'delete';
          const result = deleting
            ? await deleteRemote(cfg, entry)
            : await putWithReconciliation(cfg, entry, rawSnapshot, rev);
          const latest = entries.find((e) => e.id === entry.id);
          if (!latest) continue;
          if (deleting) {
            // A successful DELETE satisfies every queued revision of this
            // tombstone. Put/complete was already awaited before this branch.
            removeLocal(latest);
            lastSuccessAt = Date.now();
            lastError = '';
            if (!persistCache()) throw new Error('无法写入本地日历缓存');
            entries = entries.filter((e) => e.id !== entry.id);
            writeQueue();
            onChange('synced');
            continue;
          }
          // A local delete arrived while this PUT was in flight. Keep only
          // its fresh server metadata; the loop will DELETE this same URL.
          if (latest.kind === 'delete') {
            latest.isCreate = false;
            if (result.etag) latest.baseEtag = result.etag;
            writeQueue();
            continue;
          }
          latest.baseRaw = result.raw || rawSnapshot;
          if (result.etag) latest.baseEtag = result.etag;
          if (Number(latest.rev) !== rev) {
            // A newer click arrived while PUT was in flight. The newer raw
            // stays queued and is uploaded next, on top of this fresh ETag.
            // The first PUT already created the resource, so the follow-up
            // must be an If-Match update rather than another If-None-Match PUT.
            latest.isCreate = false;
            const pendingResource = findResource(latest);
            if (pendingResource) pendingResource.etag = result.etag || latest.baseEtag || '';
            writeQueue();
            continue;
          }
          const resource = findResource(latest);
          if (resource) {
            resource.raw = result.raw || rawSnapshot;
            resource.etag = result.etag || latest.baseEtag || '';
          }
          await refreshItems(latest);
          lastSuccessAt = Date.now();
          lastError = '';
          // Write the optimistic cache BEFORE removing the durable queue entry.
          // If the cache cannot be written, the entry must still exist so a
          // retry (or an app restart) cannot lose the only copy of the change.
          // A crash between these two writes only leaves a queue entry whose
          // desired body already equals the server copy; reconciliation then
          // adopts it with If-Match/GET and does not create another task.
          if (!persistCache()) throw new Error('无法写入本地日历缓存');
          entries = entries.filter((e) => e.id !== entry.id);
          writeQueue();
          onChange('synced');
          if (onUploaded) {
            try { onUploaded({ kind: latest.kind, component: latest.component || 'VTODO', raw: latest.raw || rawSnapshot }); } catch { /* refresh is best-effort */ }
          }
        } catch (err) {
          const latest = entries.find((e) => e.id === entry.id);
          const message = outboxErrorMessage(err, latest || entry);
          if (latest) {
            latest.attempts = (Number(latest.attempts) || 0) + 1;
            latest.lastError = message;
          }
          lastError = message;
          writeQueue();
          onChange('failed');
          failed = true;
        }
      }
      return !failed && !entries.length;
    })();
    try {
      return await flushing;
    } finally {
      flushing = null;
      onChange('idle');
      if (entries.length) scheduleRetry();
    }
  }

  // Reapply pending desired bodies on top of a full manual/server snapshot.
  // This keeps optimistic items visible and unsynced; it never changes the
  // queue itself.
  async function reapplyOptimistic() {
    for (const entry of entries) {
      if (entry.kind === 'delete') {
        removeLocal(entry);
        continue;
      }
      ensureResource(entry);
      await refreshItems(entry);
    }
  }

  function hasPendingForItem(itemId) {
    return entries.some((e) => e.itemId === itemId || (e.uid && String(itemId).includes(`|${e.uid}|`)));
  }

  function stop() {
    stopped = true;
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
  }

  function resume() {
    stopped = false;
    if (entries.length) schedule(0);
  }

  return {
    load, status, enqueue, enqueueDelete, flush, reapplyOptimistic, scheduleRetry, stop, resume, hasPendingForItem,
    get size() { return entries.length; },
    get mutationCount() { return mutationCount; },
    _internal: { canonicalComponent, canonicalTask, taskRawEquivalent, resourceRawEquivalent, get entries() { return entries; } },
  };
}

module.exports = { createTaskOutbox, _internal: { canonicalComponent, canonicalTask, taskRawEquivalent, resourceRawEquivalent } };
