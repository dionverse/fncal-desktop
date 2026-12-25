'use strict';

// Write operations for the desktop widget. All user changes are serialized as
// iCalendar resources and sent to FnCal's normal CalDAV collection with
// optimistic concurrency (If-Match / If-None-Match). After a successful write
// the main process immediately re-synchronizes and pushes the new state to the
// renderer, so the UI never displays a local-only shadow copy.

const crypto = require('node:crypto');
const {
  CalDavError, putResource, deleteResource, loadVendor,
} = require('./caldav.cjs');
const {
  PALETTE, normalizeManualColor, parseICS, getValue, propOf, parseDateTimeValue,
} = require('./ics.cjs');
const edit = require('./ics-edit.cjs');
const recurrenceRules = require('../shared/recurrence.js');
const calendarHelpers = require('../shared/calendar-helpers.js');

const COLOR_VALUES = new Set(Object.values(PALETTE).map((v) => v.toUpperCase()));

function invalid(message) { return new CalDavError(message, 'VALIDATION'); }

function cleanLine(value, label, { required = false, max = 160 } = {}) {
  const text = String(value == null ? '' : value).replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  if (required && !text) throw invalid(`请填写${label}。`);
  if ([...text].length > max) throw invalid(`${label}不能超过 ${max} 个字符。`);
  return text;
}

function cleanNotes(value) {
  const text = String(value == null ? '' : value).replace(/\r\n?/g, '\n').trim();
  if ([...text].length > 4000) throw invalid('备注不能超过 4000 个字符。');
  return text;
}

function checkedColor(value, fallback = null) {
  if (value === undefined) return fallback;
  if (value === null || value === '') return null;
  const norm = normalizeManualColor(value);
  if (!norm || !COLOR_VALUES.has(String(norm).toUpperCase())) throw invalid('请选择有效的颜色。');
  return norm.toUpperCase();
}

function checkedDate(value, label) {
  const key = String(value || '').trim();
  if (!edit.parseDateKey(key)) throw invalid(`${label}格式不正确，应为 YYYY-MM-DD。`);
  if (Number(key.slice(0, 4)) < 1901 || Number(key.slice(0, 4)) > 2099) throw invalid(`${label}超出支持范围。`);
  return key;
}

function parseTime(value, label) {
  const m = /^(\d{2}):(\d{2})$/.exec(String(value || '').trim());
  if (!m) throw invalid(`${label}格式不正确，应为 HH:mm。`);
  const h = Number(m[1]), min = Number(m[2]);
  if (h > 23 || min > 59) throw invalid(`${label}不是有效的时间。`);
  return { h, min };
}

function localMs(dateKeyValue, time) {
  const d = edit.parseDateKey(dateKeyValue);
  return new Date(d.y, d.m - 1, d.d, time.h, time.min, 0, 0).getTime();
}

/**
 * Validate and normalize event input. For an existing item the all-day/timed
 * kind is retained: changing it would rewrite recurrence/DURATION semantics
 * that this focused desktop editor deliberately leaves untouched.
 */
function normalizeEventInput(input, existing) {
  const title = cleanLine(input.title, '标题', { required: true, max: 160 });
  const notes = cleanNotes(input.notes);
  const location = cleanLine(input.location, '地点', { max: 200 });
  const allDay = existing ? Boolean(existing.allDay) : input.allDay !== false;
  const startDate = checkedDate(input.startDate, '开始日期');
  const endDate = checkedDate(input.endDate || input.startDate, '结束日期');
  const color = checkedColor(input.color, existing ? existing.manualColor : null);
  const startD = edit.parseDateKey(startDate), endD = edit.parseDateKey(endDate);
  const inclusiveDays = Math.round((Date.UTC(endD.y, endD.m - 1, endD.d) - Date.UTC(startD.y, startD.m - 1, startD.d)) / 86400000) + 1;
  if (allDay) {
    if (inclusiveDays < 1) throw invalid('结束日期不能早于开始日期。');
    if (inclusiveDays > 366) throw invalid('单个日程不能超过 366 天。');
    return { title, notes, location, allDay, startDate, endDate, color };
  }
  const st = parseTime(input.startTime, '开始时间');
  const et = parseTime(input.endTime, '结束时间');
  const startMs = localMs(startDate, st);
  const endMs = localMs(endDate, et);
  if (endMs <= startMs) throw invalid('结束时间必须晚于开始时间。');
  if (endMs - startMs > 366 * 86400000) throw invalid('单个日程不能超过 366 天。');
  return { title, notes, location, allDay, startDate, endDate, startTime: input.startTime, endTime: input.endTime, startMs, endMs, color };
}

function normalizeTaskInput(input, existing = null) {
  const title = cleanLine(input.title, '标题', { required: true, max: 160 });
  const notes = cleanNotes(input.notes);
  const dueDate = checkedDate(input.dueDate, '到期日期');
  const color = checkedColor(input.color, existing ? existing.manualColor : null);
  const allDay = input.allDay === undefined ? (existing ? Boolean(existing.allDay) : true) : input.allDay !== false;
  const d = edit.parseDateKey(dueDate);
  let dueTime = null;
  let dueMs = d.ms;
  if (!allDay) {
    const time = parseTime(input.dueTime || input.startTime, '到期时间');
    dueTime = `${String(time.h).padStart(2, '0')}:${String(time.min).padStart(2, '0')}`;
    dueMs = localMs(dueDate, time);
  }

  let recurrence = null;
  let repeatAnchor = null;
  const preserveUnsupported = Boolean(existing && existing.hasUnsupportedRecurrence && input.preserveUnsupportedRecurrence);
  if (input.recurrence && !preserveUnsupported) {
    const raw = input.recurrence;
    if (typeof raw !== 'object' || !recurrenceRules.FREQS.includes(raw.freq)) invalid('请选择有效的重复类型。');
    if (raw.interval !== undefined) {
      const n = Number(raw.interval);
      if (!Number.isInteger(n) || n < 1 || n > 999) invalid('重复间隔必须是 1 到 999 之间的整数。');
    }
    if (raw.freq === 'weekly' && raw.byWeekday !== undefined && raw.byWeekday !== null) {
      if (!Array.isArray(raw.byWeekday) || !raw.byWeekday.length) invalid('请至少选择一个重复的星期。');
      if (raw.byWeekday.some((n) => !Number.isInteger(Number(n)) || Number(n) < 0 || Number(n) > 6)) invalid('重复星期参数无效。');
    }
    if (raw.freq === 'weekly' && raw.wkst !== undefined && raw.wkst !== null) {
      const w = Number(raw.wkst);
      if (!Number.isInteger(w) || w < 0 || w > 6) invalid('每周起始星期参数无效。');
    }
    if (raw.freq === 'monthly') {
      if (raw.monthlyMode !== undefined && raw.monthlyMode !== null && !['date', 'weekday'].includes(raw.monthlyMode)) {
        invalid('每月重复方式无效，请选择按日期或按星期重复。');
      }
      if (raw.monthlyNth !== undefined && raw.monthlyNth !== null) {
        const n = Number(raw.monthlyNth);
        if (!Number.isInteger(n) || (n !== -1 && (n < 1 || n > 5))) invalid('每月第几个星期的参数无效。');
        if (raw.monthlyMode === 'date') invalid('按日期每月重复时不能设置每月第几个星期。');
      }
    }
    if (raw.count !== undefined && raw.count !== null) {
      const n = Number(raw.count);
      if (!Number.isInteger(n) || n < 1 || n > 999) invalid('重复次数必须是 1 到 999 之间的整数。');
    }
    if (raw.until !== undefined && raw.until !== null) {
      if (!Number.isFinite(Number(raw.until))) invalid('重复结束日期无效。');
    }
    recurrence = recurrenceRules.normalizeRecurrence(raw, dueMs);
    if (!recurrence) invalid('请选择有效的重复类型。');
    if (recurrence.count != null && recurrence.until != null) invalid('重复结束方式只能选择按次数或按日期之一。');
    if (recurrence.until != null && recurrence.until < dueMs) invalid('重复结束日期不能早于到期日期。');
    if (recurrence.until != null && allDay) {
      const endOfDueDay = new Date(d.y, d.m - 1, d.d, 23, 59, 59, 999).getTime();
      if (recurrence.until < endOfDueDay) recurrence.until = endOfDueDay;
    }
    const anchor = input.repeatAnchor === undefined || input.repeatAnchor === null ? dueMs : Number(input.repeatAnchor);
    repeatAnchor = Number.isFinite(anchor) ? anchor : dueMs;
  }
  return {
    title,
    notes,
    dueDate,
    color,
    allDay,
    dueTime,
    dueMs,
    recurrence,
    repeatAnchor,
    preserveUnsupported,
  };
}

function taskDueProperty(p) {
  return p.allDay
    ? `DUE;VALUE=DATE:${edit.compactDate(p.dueDate)}`
    : `DUE:${edit.utcStamp(p.dueMs)}`;
}

function applyTaskProperties(raw, p, now) {
  const updates = {
    SUMMARY: edit.escapeText(p.title),
    DUE: taskDueProperty(p),
    'LAST-MODIFIED': edit.utcStamp(now),
    DTSTAMP: edit.utcStamp(now),
  };
  const removes = [];
  if (p.notes) updates.DESCRIPTION = edit.escapeText(p.notes); else removes.push('DESCRIPTION');
  if (p.color) updates['X-FNCAL-COLOR'] = p.color; else removes.push('X-FNCAL-COLOR');
  if (p.recurrence) {
    updates.RRULE = `RRULE:${recurrenceRules.rruleText({ recurrence: p.recurrence, start: p.dueMs, allDay: p.allDay })}`;
    updates['X-FNCAL-REPEAT-ANCHOR'] = edit.utcStamp(p.repeatAnchor == null ? p.dueMs : p.repeatAnchor);
    removes.push('RDATE', 'X-FNCAL-LUNAR-RULE');
  } else if (!p.preserveUnsupported) {
    removes.push('RRULE', 'X-FNCAL-REPEAT-ANCHOR', 'RDATE', 'X-FNCAL-LUNAR-RULE');
  }
  return { updates, removes };
}

function calendarForItem(runtime, item) {
  const calendars = Array.isArray(runtime && runtime.calendars) ? runtime.calendars : [];
  return calendars.find((c) => c && String(c.id) === String(item.calendarId)) || null;
}

function assertCalendarAction(runtime, item, action) {
  const cal = calendarForItem(runtime, item);
  if (!cal) return null;
  const reason = calendarHelpers.calendarRestriction(cal, action);
  if (reason) throw new CalDavError(reason, 'FORBIDDEN', 403);
  return cal;
}

function taskRecurrenceSignature(raw) {
  const parsed = parseICS(raw);
  const task = (parsed.tasks || [])[0];
  if (!task) return '';
  return JSON.stringify({
    rrule: getValue(task, 'RRULE').trim(),
    rdate: getValue(task, 'RDATE').trim(),
    lunar: getValue(task, 'X-FNCAL-LUNAR-RULE').trim(),
    anchor: getValue(task, 'X-FNCAL-REPEAT-ANCHOR').trim(),
  });
}

function findCalendar(runtime, calendarId, component) {
  const calendars = Array.isArray(runtime.calendars) ? runtime.calendars : [];
  const supportsComponent = (c) => !Array.isArray(c.components) || !c.components.length || c.components.includes(component);
  let cal;
  if (calendarId) {
    cal = calendars.find((c) => String(c.id) === String(calendarId));
    if (!cal) throw invalid('所选列表不存在，请刷新后重试。');
  } else {
    const candidates = calendars.filter(supportsComponent);
    cal = candidates.find((c) => calendarHelpers.calendarAccess(c).canCreate);
    if (!cal && candidates.length) {
      const reason = calendarHelpers.calendarRestriction(candidates[0], 'create');
      throw new CalDavError(reason || (component === 'VEVENT' ? '没有可用于新建日程的可写日历。' : '没有可用于新建任务的可写列表。'), 'FORBIDDEN', 403);
    }
  }
  if (!cal) throw invalid(component === 'VEVENT' ? '没有可用于新建日程的日历。' : '没有可用于新建任务的列表。');
  if (!supportsComponent(cal)) {
    throw invalid(component === 'VEVENT' ? '所选列表不支持日程。' : '所选列表不支持任务。');
  }
  const createReason = calendarHelpers.calendarRestriction(cal, 'create');
  if (createReason) throw new CalDavError(createReason, 'FORBIDDEN', 403);
  return cal;
}

function getResource(runtime, item) {
  const resource = (Array.isArray(runtime.resources) ? runtime.resources : [])
    .find((r) => r && r.calendarId === item.calendarId && (r.href === item.href || r.url === item.href));
  if (!resource || !resource.raw || !resource.url) {
    throw new CalDavError('本地还没有该事项的同步记录。请先刷新同步，再重试。', 'STALE');
  }
  return { ...resource, parsed: parseICS(resource.raw) };
}

function eventDateTimeLines(payload, now) {
  if (payload.allDay) {
    const endExclusive = require('./ics.cjs').addDaysToKey(payload.endDate, 1);
    return [
      `DTSTART;VALUE=DATE:${edit.compactDate(payload.startDate)}`,
      `DTEND;VALUE=DATE:${edit.compactDate(endExclusive)}`,
    ];
  }
  return [`DTSTART:${edit.utcStamp(payload.startMs)}`, `DTEND:${edit.utcStamp(payload.endMs)}`];
}

function propertySet(payload, now) {
  const updates = {
    SUMMARY: edit.escapeText(payload.title),
    'LAST-MODIFIED': edit.utcStamp(now),
    DTSTAMP: edit.utcStamp(now),
  };
  const removes = [];
  if (payload.notes) updates.DESCRIPTION = edit.escapeText(payload.notes); else removes.push('DESCRIPTION');
  if (payload.location) updates.LOCATION = edit.escapeText(payload.location); else removes.push('LOCATION');
  if (payload.color) updates['X-FNCAL-COLOR'] = payload.color; else removes.push('X-FNCAL-COLOR');
  return { updates, removes };
}

function taskIsRecurring(raw) {
  return Boolean(getValue(raw, 'RRULE') || getValue(raw, 'RDATE') || getValue(raw, 'X-FNCAL-LUNAR-RULE'));
}

async function nextDueFromRaw(raw) {
  const rrule = getValue(raw, 'RRULE').replace(/^RRULE:/i, '').trim();
  if (!rrule) {
    if (getValue(raw, 'RDATE') || getValue(raw, 'X-FNCAL-LUNAR-RULE')) {
      throw new CalDavError('农历或自定义日期重复的任务暂不支持在桌面端推进，请在 FnCal 网页端完成。', 'UNSUPPORTED');
    }
    return { recurring: false, nextMs: null, anchorMs: null };
  }
  const dueProp = propOf(raw, 'DUE') || propOf(raw, 'DTSTART');
  if (!dueProp) throw new CalDavError('该重复任务没有到期日期，无法计算下一次。', 'INVALID');
  const due = parseDateTimeValue(dueProp.value, dueProp.params);
  if (!due) throw new CalDavError('无法解析该任务的到期日期。', 'INVALID');
  let anchorMs = due.ms;
  const anchorRaw = getValue(raw, 'X-FNCAL-REPEAT-ANCHOR');
  if (anchorRaw) {
    const parsed = parseDateTimeValue(anchorRaw, '');
    if (parsed && Number.isFinite(parsed.ms)) anchorMs = parsed.ms;
  }
  // Expand with FnCal's own rule model (WKST=SU, local weekdays) on the engine
  // the server uses, so the desktop advances to the same occurrence as FnCal's
  // nextTaskDue. Parsing a synthetic VEVENT made the vendor ICS parser rotate
  // BYDAY a second time for timed tasks (UTC DTSTART digits vs. local day) and
  // assume WKST=MO for INTERVAL>=2.
  const recurrence = recurrenceRules.parseRrule(rrule, { startMs: anchorMs, allDay: due.allDay });
  if (!recurrence) throw new CalDavError('无法解析该任务的重复规则。', 'INVALID');
  const vendor = await loadVendor();
  const next = vendor.recurrence.occurrenceNear(
    { start: anchorMs, end: anchorMs, allDay: due.allDay, recurrence },
    due.ms + 1,
  );
  if (next && Number.isFinite(next.start) && next.start > due.ms) {
    return { recurring: true, nextMs: next.start, anchorMs, due };
  }
  return { recurring: true, nextMs: null, anchorMs, due };
}

function conflictMessage(err) {
  return new CalDavError('该事项已在其它设备修改或删除（版本冲突）。已为你刷新，请检查最新内容后再试。', 'CONFLICT', Number(err && err.status) || 412);
}

async function putOrDelete(ctx, action) {
  const cfg = ctx.clientConfig();
  try {
    if (action.method === 'PUT') {
      await putResource(cfg, { url: action.url, raw: action.raw, ifMatch: action.ifMatch, ifNoneMatch: action.ifNoneMatch });
    } else {
      await deleteResource(cfg, { url: action.url, ifMatch: action.ifMatch });
    }
  } catch (err) {
    if (err && err.status === 403) {
      const message = calendarHelpers.calendarWriteErrorMessage(action.calendar || null, action.permissionAction || 'edit', {
        serverDetail: err.serverDetail || '',
        serverVersion: ctx.runtime && ctx.runtime.serverVersion,
      });
      throw new CalDavError(message, 'FORBIDDEN', 403);
    }
    if (err && (err.status === 412 || err.status === 409)) {
      await ctx.syncNow();
      throw conflictMessage(err);
    }
    if (err && err.status === 404) {
      await ctx.syncNow();
      throw new CalDavError('该事项已在其它设备删除，已为你刷新列表。', 'NOT_FOUND', 404);
    }
    throw err;
  }
  return ctx.syncNow();
}

async function applyMutation(ctx, input) {
  if (!ctx || !ctx.clientConfig || typeof ctx.clientConfig !== 'function') throw new Error('mutations: missing context');
  if (!input || typeof input !== 'object') throw invalid('操作内容无效。');
  const action = String(input.action || '');
  const kind = input.kind === 'task' ? 'task' : input.kind === 'event' ? 'event' : '';
  if (!kind) throw invalid('事项类型无效。');
  const runtime = ctx.runtime;
  let item = null;
  if (action !== 'create') {
    item = (Array.isArray(runtime.items) ? runtime.items : []).find((it) => String(it.id) === String(input.itemId));
    if (!item) throw new CalDavError('未找到该事项，可能已被其它设备删除。请刷新后重试。', 'NOT_FOUND');
    if (item.kind !== kind) throw invalid('事项类型不匹配，请刷新后重试。');
  }
  const now = Date.now();

  if (action === 'create') {
    const cal = findCalendar(runtime, input.calendarId, kind === 'task' ? 'VTODO' : 'VEVENT');
    const uuid = crypto.randomUUID();
    const uid = `${uuid}${calendarHelpers.CLIENT_UID_SUFFIX}`;
    const base = cal.url.endsWith('/') ? cal.url : `${cal.url}/`;
    const url = new URL(`${uuid}.ics`, base).toString();
    let raw;
    if (kind === 'task') {
      const p = normalizeTaskInput(input, null);
      raw = edit.createTaskIcs({
        uid, title: p.title, notes: p.notes, dueDate: p.dueDate, dueMs: p.dueMs, allDay: p.allDay,
        recurrence: p.recurrence, repeatAnchor: p.repeatAnchor, color: p.color, now,
      });
      if (typeof ctx.enqueueTask !== 'function') {
        const state = await putOrDelete(ctx, { method: 'PUT', url, raw, ifNoneMatch: true, calendar: cal, permissionAction: 'create' });
        return { ok: true, state, message: '任务已新建' };
      }
      await ctx.enqueueTask({
        kind: 'create', url, href: new URL(url).pathname, calendarId: String(cal.id), uid, raw,
      });
      return { ok: true, queued: true, message: p.recurrence ? '重复任务已新建，正在后台同步' : '任务已新建，正在后台同步' };
    }
    const p = normalizeEventInput(input, null);
    raw = edit.createEventIcs({ uid, title: p.title, notes: p.notes, location: p.location, allDay: p.allDay, startDate: p.startDate, endDate: p.endDate, startMs: p.startMs, endMs: p.endMs, color: p.color, now });
    if (typeof ctx.enqueueTask !== 'function') {
      const state = await putOrDelete(ctx, { method: 'PUT', url, raw, ifNoneMatch: true, calendar: cal, permissionAction: 'create' });
      return { ok: true, state, message: '日程已新建' };
    }
    await ctx.enqueueTask({
      kind: 'create', component: 'VEVENT', url, href: new URL(url).pathname, calendarId: String(cal.id), uid, raw,
    });
    return { ok: true, queued: true, message: '日程已新建，正在后台同步' };
  }

  const resource = getResource(runtime, item);
  const rawParsed = resource.parsed;
  const itemCal = calendarForItem(runtime, item);

  if (action === 'update') {
    assertCalendarAction(runtime, item, 'edit');
    if (kind === 'event') {
      const p = normalizeEventInput(input, item);
      const props = propertySet(p, now);
      if (item.recurringInstance) {
        const lines = edit.overrideLines({
          uid: item.uid,
          ridMs: item.recurrenceIdMs,
          allDay: Boolean(item.allDay),
          title: p.title, notes: p.notes, location: p.location, manualColor: p.color,
          startLines: eventDateTimeLines(p, now),
          now,
        });
        // The helper rebuilds the complete override with its own LAST-MODIFIED;
        // the master (including its VALARMs and recurrence rule) is untouched.
        const modified = edit.replaceOverride(resource.raw, item.recurrenceIdMs, Boolean(item.allDay), lines);
        const state = await putOrDelete(ctx, { method: 'PUT', url: resource.url, raw: modified, ifMatch: resource.etag || undefined, calendar: itemCal, permissionAction: 'edit' });
        return { ok: true, state, message: '本次日程已修改' };
      }
      const startLines = eventDateTimeLines(p, now);
      const updates = { ...props.updates, DTSTART: startLines[0], DTEND: startLines[1] };
      const raw = edit.setMasterProps(resource.raw, 'VEVENT', updates, props.removes);
      const state = await putOrDelete(ctx, { method: 'PUT', url: resource.url, raw, ifMatch: resource.etag || undefined, calendar: itemCal, permissionAction: 'edit' });
      return { ok: true, state, message: '日程已修改' };
    }
    const p = normalizeTaskInput(input, item);
    const { updates, removes } = applyTaskProperties(resource.raw, p, now);
    const raw = edit.setMasterProps(resource.raw, 'VTODO', updates, removes);
    const access = itemCal ? calendarHelpers.calendarAccess(itemCal) : null;
    if (access && access.canChangeRecurrence === false && taskRecurrenceSignature(resource.raw) !== taskRecurrenceSignature(raw)) {
      const reason = calendarHelpers.calendarRestriction(itemCal, 'recurrence') || '当前日历不能修改重复规则。';
      throw new CalDavError(reason, 'FORBIDDEN', 403);
    }
    if (typeof ctx.enqueueTask !== 'function') {
      const state = await putOrDelete(ctx, { method: 'PUT', url: resource.url, raw, ifMatch: resource.etag || undefined, calendar: itemCal, permissionAction: 'edit' });
      return { ok: true, state, message: item.recurringInstance ? '重复任务已更新' : '任务已修改' };
    }
    await ctx.enqueueTask({
      kind: 'update', url: resource.url, href: resource.href, calendarId: String(item.calendarId), uid: item.uid, raw,
    });
    return { ok: true, queued: true, message: item.recurringInstance ? '重复任务已更新，正在后台同步' : '任务已修改，正在后台同步' };
  }

  if (action === 'reschedule') {
    assertCalendarAction(runtime, item, 'edit');
    // Calendar drag-and-drop changes only the date/time. It deliberately does
    // not run normalizeEventInput/normalizeTaskInput: a move must never rewrite
    // an unrelated title, notes, colour or recurrence rule. Both VTODO and
    // VEVENT use the same durable outbox, so the new slot is visible and
    // restart-safe before the conditional PUT reaches FnCal.
    const targetDate = checkedDate(input.targetDate || input.date, '目标日期');
    const stamp = edit.utcStamp(now);
    if (kind === 'task') {
      const parsedTask = (rawParsed.tasks || []).find((task) => getValue(task, 'UID') === item.uid) || null;
      if (!parsedTask) throw new CalDavError('无法读取该任务的内容，请刷新后重试。', 'INVALID');
      const moved = edit.taskDueLine(item, targetDate);
      const currentDate = item.startDate || (Number.isFinite(Number(item.startMs)) ? edit.localDateKey(Number(item.startMs)) : '');
      if (currentDate === targetDate && (item.allDay || Number(item.startMs) === moved.ms)) {
        return { ok: true, queued: false, unchanged: true, message: '任务已在该日期' };
      }
      const updates = { DUE: moved.line, DTSTAMP: stamp, 'LAST-MODIFIED': stamp };
      // Keep FnCal's original repeat anchor untouched. Moving one due slot must
      // not change the phase of the recurrence series.
      const raw = edit.setMasterProps(resource.raw, 'VTODO', updates, []);
      if (typeof ctx.enqueueTask !== 'function') {
        const state = await putOrDelete(ctx, { method: 'PUT', url: resource.url, raw, ifMatch: resource.etag || undefined, calendar: itemCal, permissionAction: 'edit' });
        return { ok: true, state, message: item.recurringInstance ? '本次重复任务已改期' : '任务日期已修改' };
      }
      await ctx.enqueueTask({
        kind: 'update', component: 'VTODO', url: resource.url, href: resource.href,
        calendarId: String(item.calendarId), uid: item.uid, raw,
      });
      return { ok: true, queued: true, message: item.recurringInstance ? '本次重复任务已改期，正在后台同步' : '任务已改期，正在后台同步' };
    }

    const currentEventDate = item.allDay
      ? item.startDate
      : (Number.isFinite(Number(item.startMs)) ? edit.localDateKey(Number(item.startMs)) : '');
    if (currentEventDate === targetDate) {
      return { ok: true, queued: false, unchanged: true, message: '日程已在该日期' };
    }
    const moved = edit.movedEventLines(item, targetDate);
    let raw;
    let message;
    if (item.recurringInstance) {
      const lines = edit.overrideLines({
        uid: item.uid,
        ridMs: item.recurrenceIdMs,
        allDay: Boolean(item.allDay),
        title: item.title || '',
        notes: item.notes || '',
        location: item.location || '',
        manualColor: item.manualColor || '',
        startLines: moved.lines,
        now,
      });
      raw = edit.replaceOverride(resource.raw, item.recurrenceIdMs, Boolean(item.allDay), lines);
      message = '本次日程已改期，正在后台同步';
    } else {
      raw = edit.setMasterProps(resource.raw, 'VEVENT', {
        DTSTART: moved.lines[0], DTEND: moved.lines[1], DTSTAMP: stamp, 'LAST-MODIFIED': stamp,
      }, []);
      message = '日程已改期，正在后台同步';
    }
    if (typeof ctx.enqueueTask !== 'function') {
      const state = await putOrDelete(ctx, { method: 'PUT', url: resource.url, raw, ifMatch: resource.etag || undefined, calendar: itemCal, permissionAction: 'edit' });
      return { ok: true, state, message: message.replace('，正在后台同步', '') };
    }
    await ctx.enqueueTask({
      kind: 'update', component: 'VEVENT', url: resource.url, href: resource.href,
      calendarId: String(item.calendarId), uid: item.uid, raw,
    });
    return { ok: true, queued: true, message };
  }

  if (action === 'complete') {
    if (kind !== 'task') throw invalid('只有任务可以标记为完成。');
    assertCalendarAction(runtime, item, 'edit');
    const parsedTask = (rawParsed.tasks || []).find((task) => getValue(task, 'UID') === item.uid) || null;
    if (!parsedTask) throw new CalDavError('无法读取该任务的内容，请刷新后重试。', 'INVALID');
    const access = itemCal ? calendarHelpers.calendarAccess(itemCal) : null;
    if (access && access.canChangeRecurrence === false
      && (taskIsRecurring(parsedTask) || /^X-FNCAL-ARCHIVED-OCCURRENCE:/mi.test(resource.raw))) {
      const reason = calendarHelpers.calendarRestriction(itemCal, 'completeRecurring') || '当前日历不能完成或恢复重复任务。';
      throw new CalDavError(reason, 'FORBIDDEN', 403);
    }
    const stamp = edit.utcStamp(now);
    let raw;
    let message = '任务已完成';
    if (item.completed) {
      raw = edit.setMasterProps(resource.raw, 'VTODO', {
        STATUS: 'NEEDS-ACTION', DTSTAMP: stamp, 'LAST-MODIFIED': stamp,
      }, ['COMPLETED', 'PERCENT-COMPLETE']);
      message = '任务已恢复为待办';
    } else {
      // Standard CalDAV completion: leave DUE/RRULE untouched and let FnCal
      // archive the finished occurrence and rebuild the next one under the
      // same UID. The client-side advance relied on the server recognising the
      // exact next timestamp, which never matches for all-day tasks because
      // DUE;VALUE=DATE parses as UTC midnight while the repeat anchor is local
      // midnight (e.g. 16:00Z), so the server stored the advance without an
      // archive.
      const base = { DTSTAMP: stamp, 'LAST-MODIFIED': stamp, 'X-FNCAL-LAST-COMPLETED': stamp };
      if (taskIsRecurring(parsedTask)) {
        const next = await nextDueFromRaw(parsedTask).catch(() => null);
        if (next && next.nextMs != null) message = `本次已完成，下次到期 ${edit.localDateKey(next.nextMs)}`;
        else if (next) message = '最后一次重复任务已完成';
      }
      raw = edit.setMasterProps(resource.raw, 'VTODO', {
        ...base, STATUS: 'COMPLETED', COMPLETED: stamp, 'PERCENT-COMPLETE': '100',
      }, []);
    }
    if (typeof ctx.enqueueTask !== 'function') {
      const state = await putOrDelete(ctx, { method: 'PUT', url: resource.url, raw, ifMatch: resource.etag || undefined, calendar: itemCal, permissionAction: 'edit' });
      return { ok: true, state, message };
    }
    await ctx.enqueueTask({
      kind: 'complete', url: resource.url, href: resource.href, calendarId: String(item.calendarId), uid: item.uid, raw,
    });
    return { ok: true, queued: true, message };
  }

  if (action === 'delete') {
    assertCalendarAction(runtime, item, 'delete');
    if (kind === 'event' && item.recurringInstance) {
      const raw = edit.removeOverride(edit.addExdate(resource.raw, item.recurrenceIdMs, Boolean(item.allDay)), item.recurrenceIdMs, Boolean(item.allDay));
      if (typeof ctx.enqueueTask === 'function') {
        await ctx.enqueueTask({
          kind: 'update', component: 'VEVENT', url: resource.url, href: resource.href,
          calendarId: String(item.calendarId), uid: item.uid, raw,
        });
        return { ok: true, queued: true, message: '本次日程已删除，正在后台同步' };
      }
      const state = await putOrDelete(ctx, { method: 'PUT', url: resource.url, raw, ifMatch: resource.etag || undefined, calendar: itemCal, permissionAction: 'delete' });
      return { ok: true, state, message: '本次日程已删除' };
    }
    if (typeof ctx.enqueueTaskDelete === 'function') {
      const component = kind === 'event' ? 'VEVENT' : 'VTODO';
      await ctx.enqueueTaskDelete({
        kind: 'delete', component, url: resource.url, href: resource.href || item.href,
        calendarId: String(item.calendarId), uid: item.uid, raw: '',
      });
      return { ok: true, queued: true, message: kind === 'event' ? '日程已删除，正在后台同步' : (item.recurringInstance ? '本次重复任务已删除，正在后台同步' : '任务已删除，正在后台同步') };
    }
    const state = await putOrDelete(ctx, { method: 'DELETE', url: resource.url, ifMatch: resource.etag || undefined, calendar: itemCal, permissionAction: 'delete' });
    return { ok: true, state, message: item.recurringInstance ? '本次重复任务已删除' : kind === 'event' ? '日程已删除' : '任务已删除' };
  }

  throw invalid('不支持的操作。');
}

module.exports = {
  applyMutation,
  _internal: {
    normalizeEventInput, normalizeTaskInput, checkedColor, getResource, taskIsRecurring, nextDueFromRaw, conflictMessage,
  },
};
