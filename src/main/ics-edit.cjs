'use strict';

// Small, purpose-built ICS mutations for FnCal. Existing resources are edited
// property-by-property so unknown FnCal fields, alarms and timezones survive.
// We only synthesize the fields this desktop client actually manages.

const { unfoldLines, splitContentLine, addDaysToKey, parseDateTimeValue } = require('./ics.cjs');
const recurrenceRules = require('../shared/recurrence.js');

const PRODID = '-//FnCal Desktop//FnCal Desktop 0.2//ZH';
const CRLF = '\r\n';

function escapeText(value) {
  return String(value == null ? '' : value)
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

function compactDate(key) {
  return String(key).replace(/-/g, '');
}

function utcStamp(ms) {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function localDateKey(ms) {
  const d = new Date(ms);
  return `${String(d.getFullYear()).padStart(4, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function parseDateKey(key) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key || ''));
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const date = new Date(y, mo - 1, d);
  if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return null;
  return { y, m: mo, d, ms: date.getTime() };
}

function diffDateKeys(fromKey, toKey) {
  const a = parseDateKey(fromKey), b = parseDateKey(toKey);
  if (!a || !b) return 0;
  return Math.round((Date.UTC(b.y, b.m - 1, b.d) - Date.UTC(a.y, a.m - 1, a.d)) / 86400000);
}

function parseLines(text) {
  return unfoldLines(text).split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => l.length > 0);
}

function joinLines(lines) {
  return lines.join(CRLF) + CRLF;
}

function lineName(line) {
  const up = String(line).toUpperCase();
  if (up.startsWith('BEGIN:') || up.startsWith('END:')) return up;
  const parsed = splitContentLine(line);
  return parsed ? parsed.name : '';
}

function findBlocks(lines, type) {
  const blocks = [];
  const wanted = String(type).toUpperCase();
  for (let i = 0; i < lines.length; i++) {
    const up = String(lines[i]).trim().toUpperCase();
    if (up !== `BEGIN:${wanted}`) continue;
    // A VEVENT/VTODO lives inside a VCALENDAR rather than at document depth 0.
    // Walk to the matching END of this exact component, allowing nested
    // VALARM blocks (and even unusual nested components) inside it.
    let depth = 1;
    for (let j = i + 1; j < lines.length; j++) {
      const inner = String(lines[j]).trim().toUpperCase();
      if (inner === `BEGIN:${wanted}`) depth++;
      else if (inner === `END:${wanted}`) {
        depth--;
        if (depth === 0) {
          blocks.push({ start: i, end: j });
          i = j;
          break;
        }
      }
    }
  }
  return blocks;
}

function hasProp(lines, block, name) {
  let depth = 0;
  for (let i = block.start + 1; i < block.end; i++) {
    const up = String(lines[i]).toUpperCase();
    if (up.startsWith('BEGIN:')) { depth++; continue; }
    if (up.startsWith('END:')) { depth--; continue; }
    if (depth === 0 && lineName(lines[i]) === name) return true;
  }
  return false;
}

function pickComponent(lines, type, mode) {
  const blocks = findBlocks(lines, type);
  if (!blocks.length) throw new Error(`未找到可编辑的 ${type} 事项，可能已被其它设备删除。`);
  if (mode === 'override') {
    const found = blocks.find((b) => hasProp(lines, b, 'RECURRENCE-ID'));
    if (!found) throw new Error('未找到该重复事项的单独修改记录，请刷新后重试。');
    return found;
  }
  if (mode === 'any') return blocks[0];
  return blocks.find((b) => !hasProp(lines, b, 'RECURRENCE-ID')) || blocks[0];
}

/**
 * Replace/remove direct properties of one VEVENT/VTODO block. New property
 * lines are inserted before nested components (VALARM) so alarms stay last.
 */
function mutateBlock(ics, type, mode, updates = {}, removes = []) {
  const lines = parseLines(ics);
  const block = pickComponent(lines, type, mode);
  const removeSet = new Set(removes.map((s) => String(s).toUpperCase()));
  const updateNames = new Set(Object.keys(updates).map((s) => String(s).toUpperCase()));
  const interior = [];
  let depth = 0;
  let inserted = false;
  const insertUpdates = () => {
    if (inserted) return;
    inserted = true;
    for (const name of Object.keys(updates)) {
      const value = updates[name];
      const arr = Array.isArray(value) ? value : [value];
      const prefix = `${name}:`;
      const prefixWithParams = `${name};`;
      for (const rawLine of arr) {
        if (!rawLine) continue;
        const line = String(rawLine);
        const upper = line.toUpperCase();
        // Call sites may pass either a complete content line
        // ("DTSTART;VALUE=DATE:...") or just the property value ("会议").
        interior.push(upper.startsWith(prefix.toUpperCase()) || upper.startsWith(prefixWithParams.toUpperCase())
          ? line
          : `${prefix}${line}`);
      }
    }
  };
  for (let i = block.start + 1; i < block.end; i++) {
    const line = lines[i];
    const up = String(line).toUpperCase();
    if (up.startsWith('BEGIN:')) {
      insertUpdates();
      depth++;
      interior.push(line);
      continue;
    }
    if (up.startsWith('END:')) {
      depth = Math.max(0, depth - 1);
      interior.push(line);
      continue;
    }
    if (depth === 0) {
      const name = lineName(line);
      if (removeSet.has(name) || updateNames.has(name)) continue;
    }
    interior.push(line);
  }
  insertUpdates();
  const next = [
    ...lines.slice(0, block.start + 1),
    ...interior,
    ...lines.slice(block.end),
  ];
  return joinLines(next);
}

function addProps(ics, type, mode, newLines) {
  const lines = parseLines(ics);
  const block = pickComponent(lines, type, mode);
  const interior = [];
  let depth = 0;
  let inserted = false;
  for (let i = block.start + 1; i < block.end; i++) {
    const line = lines[i];
    const up = String(line).toUpperCase();
    if (up.startsWith('BEGIN:')) {
      if (!inserted) { interior.push(...newLines.filter(Boolean)); inserted = true; }
      depth++;
      interior.push(line);
      continue;
    }
    if (up.startsWith('END:')) { depth = Math.max(0, depth - 1); interior.push(line); continue; }
    interior.push(line);
  }
  if (!inserted) interior.push(...newLines.filter(Boolean));
  return joinLines([...lines.slice(0, block.start + 1), ...interior, ...lines.slice(block.end)]);
}

function setMasterProps(ics, type, updates, removes = []) {
  return mutateBlock(ics, type, 'master', updates, removes);
}

function overrideBlockMatches(lines, block, ridMs, allDay) {
  let depth = 0;
  for (let i = block.start + 1; i < block.end; i++) {
    const line = lines[i];
    const up = String(line).toUpperCase();
    if (up.startsWith('BEGIN:')) { depth++; continue; }
    if (up.startsWith('END:')) { depth--; continue; }
    if (depth !== 0 || lineName(line) !== 'RECURRENCE-ID') continue;
    const parsed = splitContentLine(line);
    if (!parsed) continue;
    const params = allDay ? 'VALUE=DATE' : (line.slice(line.indexOf(';') + 1, line.indexOf(':')) || '');
    const dt = parseDateTimeValue(parsed.value, params);
    if (!dt) continue;
    if (allDay) return localDateKey(dt.ms) === localDateKey(ridMs);
    return Math.abs(dt.ms - ridMs) < 1000;
  }
  return false;
}

function removeOverride(ics, ridMs, allDay) {
  const lines = parseLines(ics);
  const blocks = findBlocks(lines, 'VEVENT');
  for (const block of blocks) {
    if (!overrideBlockMatches(lines, block, ridMs, allDay)) continue;
    return joinLines([...lines.slice(0, block.start), ...lines.slice(block.end + 1)]);
  }
  return ics;
}

function replaceOverride(ics, ridMs, allDay, overrideLines) {
  const without = removeOverride(ics, ridMs, allDay);
  const lines = parseLines(without);
  let endCal = -1;
  const calBlocks = findBlocks(lines, 'VCALENDAR');
  if (calBlocks.length) endCal = calBlocks[0].end;
  if (endCal < 0) throw new Error('事项文件缺少 VCALENDAR 结束标记。');
  lines.splice(endCal, 0, ...overrideLines);
  return joinLines(lines);
}

function addExdate(ics, ridMs, allDay) {
  const lines = parseLines(ics);
  const marker = allDay
    ? `EXDATE;VALUE=DATE:${compactDate(localDateKey(ridMs))}`
    : `EXDATE:${utcStamp(ridMs)}`;
  // A folded/original EXDATE may carry several comma-separated dates. Only
  // skip an exact standalone duplicate; adding another EXDATE line is valid.
  if (lines.some((l) => l.trim().toUpperCase() === marker.toUpperCase())) return ics;
  return addProps(ics, 'VEVENT', 'master', [marker]);
}

/**
 * Compute the DTSTART/DTEND lines for an edited occurrence. A recurring
 * override only moves the selected date; its original duration is retained.
 */
function movedEventLines(item, newStartDate) {
  const parsed = parseDateKey(newStartDate);
  if (!parsed) throw new Error('日期格式不正确，应为 YYYY-MM-DD。');
  if (item.allDay) {
    const days = Math.max(1, diffDateKeys(item.startDate, item.endDateExclusive) || 1);
    const newEndExclusive = addDaysToKey(newStartDate, days);
    return {
      startMs: parsed.ms,
      endMs: new Date(parsed.y, parsed.m - 1, parsed.d + days).getTime() - 1,
      lines: [
        `DTSTART;VALUE=DATE:${compactDate(newStartDate)}`,
        `DTEND;VALUE=DATE:${compactDate(newEndExclusive)}`,
      ],
    };
  }
  const oldStart = new Date(item.startMs);
  const newStart = new Date(parsed.y, parsed.m - 1, parsed.d,
    oldStart.getHours(), oldStart.getMinutes(), oldStart.getSeconds(), oldStart.getMilliseconds()).getTime();
  const newEnd = newStart + Math.max(0, item.endMs - item.startMs);
  return {
    startMs: newStart,
    endMs: newEnd,
    lines: [`DTSTART:${utcStamp(newStart)}`, `DTEND:${utcStamp(newEnd)}`],
  };
}

function overrideLines({ uid, ridMs, allDay, title, notes, location, manualColor, startLines, now }) {
  const lines = [
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${utcStamp(now)}`,
    `LAST-MODIFIED:${utcStamp(now)}`,
    ...startLines,
    `SUMMARY:${escapeText(title)}`,
  ];
  if (notes) lines.push(`DESCRIPTION:${escapeText(notes)}`);
  if (location) lines.push(`LOCATION:${escapeText(location)}`);
  if (allDay) lines.push(`RECURRENCE-ID;VALUE=DATE:${compactDate(localDateKey(ridMs))}`);
  else lines.push(`RECURRENCE-ID:${utcStamp(ridMs)}`);
  if (manualColor) lines.push(`X-FNCAL-COLOR:${manualColor}`);
  lines.push('STATUS:CONFIRMED', 'END:VEVENT');
  return lines;
}

function createEventIcs({ uid, title, notes, location, startDate, endDate, allDay = true, startMs, endMs, color, now }) {
  const start = parseDateKey(startDate);
  if (!start) throw new Error('开始日期不正确，应为 YYYY-MM-DD。');
  let startLine;
  let endLine;
  if (allDay) {
    const endExclusive = addDaysToKey(endDate || startDate, 1);
    startLine = `DTSTART;VALUE=DATE:${compactDate(startDate)}`;
    endLine = `DTEND;VALUE=DATE:${compactDate(endExclusive)}`;
  } else {
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      throw new Error('开始时间和结束时间无效，结束时间必须晚于开始时间。');
    }
    startLine = `DTSTART:${utcStamp(startMs)}`;
    endLine = `DTEND:${utcStamp(endMs)}`;
  }
  const stamp = utcStamp(now || Date.now());
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', `PRODID:${PRODID}`, 'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT', `UID:${uid}`, `DTSTAMP:${stamp}`, `CREATED:${stamp}`, `LAST-MODIFIED:${stamp}`,
    startLine,
    endLine,
    `SUMMARY:${escapeText(title)}`,
  ];
  if (notes) lines.push(`DESCRIPTION:${escapeText(notes)}`);
  if (location) lines.push(`LOCATION:${escapeText(location)}`);
  if (color) lines.push(`X-FNCAL-COLOR:${color}`);
  lines.push('STATUS:CONFIRMED', 'END:VEVENT', 'END:VCALENDAR');
  return joinLines(lines);
}

function createTaskIcs({
  uid, title, notes, dueDate, dueMs, allDay = true, recurrence = null, repeatAnchor, color, now,
}) {
  const due = parseDateKey(dueDate);
  if (!due) throw new Error('到期日期不正确，应为 YYYY-MM-DD。');
  const startMs = Number.isFinite(Number(dueMs)) ? Number(dueMs) : due.ms;
  if (!allDay && !Number.isFinite(Number(dueMs))) throw new Error('定时任务缺少有效的到期时间。');
  const rule = recurrence ? recurrenceRules.normalizeRecurrence(recurrence, startMs) : null;
  const ruleText = rule ? recurrenceRules.rruleText({ recurrence: rule, start: startMs, allDay }) : '';
  const stamp = utcStamp(now || Date.now());
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', `PRODID:${PRODID}`, 'CALSCALE:GREGORIAN',
    'BEGIN:VTODO', `UID:${uid}`, `DTSTAMP:${stamp}`, `CREATED:${stamp}`, `LAST-MODIFIED:${stamp}`,
    `SUMMARY:${escapeText(title)}`,
  ];
  if (notes) lines.push(`DESCRIPTION:${escapeText(notes)}`);
  lines.push(allDay ? `DUE;VALUE=DATE:${compactDate(dueDate)}` : `DUE:${utcStamp(startMs)}`, 'STATUS:NEEDS-ACTION');
  if (ruleText) {
    lines.push(`RRULE:${ruleText}`);
    const anchor = Number.isFinite(Number(repeatAnchor)) ? Number(repeatAnchor) : startMs;
    lines.push(`X-FNCAL-REPEAT-ANCHOR:${utcStamp(anchor)}`);
  }
  if (color) lines.push(`X-FNCAL-COLOR:${color}`);
  lines.push('END:VTODO', 'END:VCALENDAR');
  return joinLines(lines);
}

function taskDueLine(item, newDate) {
  const parsed = parseDateKey(newDate);
  if (!parsed) throw new Error('到期日期不正确，应为 YYYY-MM-DD。');
  if (item.allDay) {
    return { ms: parsed.ms, line: `DUE;VALUE=DATE:${compactDate(newDate)}` };
  }
  const old = new Date(item.startMs);
  const ms = new Date(parsed.y, parsed.m - 1, parsed.d, old.getHours(), old.getMinutes(), old.getSeconds(), old.getMilliseconds()).getTime();
  return { ms, line: `DUE:${utcStamp(ms)}` };
}

function getProperty(ics, type, name) {
  const lines = parseLines(ics);
  const block = pickComponent(lines, type, 'master');
  let depth = 0;
  for (let i = block.start + 1; i < block.end; i++) {
    const up = String(lines[i]).toUpperCase();
    if (up.startsWith('BEGIN:')) { depth++; continue; }
    if (up.startsWith('END:')) { depth--; continue; }
    if (depth !== 0) continue;
    const parsed = splitContentLine(lines[i]);
    if (parsed && parsed.name === name) return { value: parsed.value, params: lines[i].slice(lines[i].indexOf(';') + 1, lines[i].indexOf(':')) || '' };
  }
  return null;
}

module.exports = {
  CRLF,
  escapeText,
  compactDate,
  utcStamp,
  localDateKey,
  parseDateKey,
  diffDateKeys,
  parseLines,
  joinLines,
  setMasterProps,
  addProps,
  removeOverride,
  replaceOverride,
  addExdate,
  movedEventLines,
  overrideLines,
  createEventIcs,
  createTaskIcs,
  taskDueLine,
  getProperty,
};
