'use strict';

// iCalendar parsing for the subset FnCal exposes through CalDAV: VEVENT + VTODO,
// including the expanded recurrence instances returned by REPORT <C:expand>.

const recurrenceRules = require('../shared/recurrence.js');

const PALETTE = Object.freeze({
  blue: '#3171e0',
  indigo: '#5b5ef4',
  violet: '#9355dc',
  pink: '#d52f85',
  red: '#d73b3c',
  orange: '#f59e0b',
  green: '#088657',
  teal: '#078477',
  graphite: '#6b7280',
});

const DEFAULT_CALENDAR_COLOR = '#3272d9';

function unescapeText(value) {
  return String(value || '').replace(/\\([nN,;\\])/g, (_, ch) => {
    if (ch === 'n' || ch === 'N') return '\n';
    return ch;
  });
}

function normalizeManualColor(raw) {
  if (raw === null || raw === undefined) return null;
  let value = String(raw).trim().replace(/^"|"$/g, '');
  if (!value) return null;
  const named = PALETTE[value.toLowerCase()];
  if (named) return named;
  if (/^#[0-9a-f]{6}$/i.test(value)) return value.toUpperCase();
  if (/^#[0-9a-f]{8}$/i.test(value)) return value.toUpperCase();
  if (/^#[0-9a-f]{3}$/i.test(value)) {
    return ('#' + value.slice(1).split('').map((c) => c + c).join('')).toUpperCase();
  }
  return null;
}

function normalizeCalendarColor(raw) {
  return normalizeManualColor(raw) || DEFAULT_CALENDAR_COLOR;
}

function unfoldLines(text) {
  const normalized = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  return normalized.replace(/\n[ \t]/g, '');
}

function splitContentLine(line) {
  // A content line is: NAME *(";" PARAM) ":" VALUE. Colons may appear inside
  // quoted parameter values, so find the first colon outside quotes.
  let quoted = false;
  let colon = -1;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') quoted = !quoted;
    else if (ch === ':' && !quoted) {
      colon = i;
      break;
    }
  }
  if (colon < 0) return null;
  const left = line.slice(0, colon);
  const value = line.slice(colon + 1);
  const parts = [];
  let current = '';
  quoted = false;
  for (const ch of left) {
    if (ch === '"') quoted = !quoted;
    if (ch === ';' && !quoted) {
      parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  parts.push(current);
  const name = (parts.shift() || '').trim().toUpperCase();
  const params = {};
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim().toUpperCase();
    let val = part.slice(eq + 1).trim();
    if (val.startsWith('"') && val.endsWith('"')) val = val.slice(1, -1);
    params[key] = val;
  }
  return { name, params, value };
}

function parseICS(text) {
  const lines = unfoldLines(text).split('\n');
  const events = [];
  const tasks = [];
  let current = null;
  let currentType = null;
  let currentDepth = 0;
  let depth = 0;
  for (const line of lines) {
    if (!line.trim()) continue;
    const parsed = splitContentLine(line);
    if (!parsed) continue;
    const { name, params, value } = parsed;
    if (name === 'BEGIN') {
      const comp = value.trim().toUpperCase();
      depth++;
      if (!current && (comp === 'VEVENT' || comp === 'VTODO')) {
        currentType = comp;
        current = { props: [] };
        currentDepth = depth;
      }
      continue;
    }
    if (name === 'END') {
      const comp = value.trim().toUpperCase();
      if (current && depth === currentDepth && comp === currentType) {
        (comp === 'VEVENT' ? events : tasks).push(current);
        current = null;
        currentType = null;
        currentDepth = 0;
      }
      depth = Math.max(0, depth - 1);
      continue;
    }
    // Only direct properties of VEVENT/VTODO are relevant; ignore VALARM and
    // any other nested components (while still tracking depth correctly).
    if (current && depth === currentDepth) current.props.push(parsed);
  }
  return { events, tasks };
}

function propOf(raw, name) {
  return raw.props.find((p) => p.name === name) || null;
}

function getValue(raw, name) {
  const p = propOf(raw, name);
  return p ? p.value : '';
}

function localPartsFromUTC(ms) {
  const d = new Date(ms);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()];
}

function tzOffsetMs(date, timeZone) {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = {};
  for (const p of dtf.formatToParts(date)) {
    if (p.type !== 'literal') parts[p.type] = Number(p.value);
  }
  const asUTC = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return asUTC - Math.floor(date.getTime() / 1000) * 1000;
}

function zonedTimeToUtcMs(y, mo, d, h, mi, s, timeZone) {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  try {
    let offset = tzOffsetMs(new Date(guess), timeZone);
    let ts = guess - offset;
    const offset2 = tzOffsetMs(new Date(ts), timeZone);
    if (offset2 !== offset) ts = guess - offset2;
    return ts;
  } catch {
    // Unknown TZID: interpret as local wall time rather than failing the whole sync.
    return new Date(y, mo - 1, d, h, mi, s).getTime();
  }
}

function parseDateTimeValue(value, params = {}) {
  const v = String(value || '').trim();
  if (!v) return null;
  const isDate = String(params.VALUE || '').toUpperCase() === 'DATE' || /^\d{8}$/.test(v);
  if (isDate) {
    const m = v.match(/^(\d{4})(\d{2})(\d{2})/);
    if (!m) return null;
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    return {
      allDay: true,
      dateKey: `${m[1]}-${m[2]}-${m[3]}`,
      ms: new Date(y, mo - 1, d).getTime(),
    };
  }
  const m = v.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z|[+-]\d{4})?$/);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const h = Number(m[4]), mi = Number(m[5]), s = Number(m[6] || 0);
  let ms;
  if (m[7] === 'Z') {
    ms = Date.UTC(y, mo - 1, d, h, mi, s);
  } else if (m[7] && /^[+-]\d{4}$/.test(m[7])) {
    const sign = m[7][0] === '+' ? 1 : -1;
    const oh = Number(m[7].slice(1, 3)), om = Number(m[7].slice(3, 5));
    ms = Date.UTC(y, mo - 1, d, h, mi, s) - sign * (oh * 60 + om) * 60000;
  } else if (params.TZID) {
    ms = zonedTimeToUtcMs(y, mo, d, h, mi, s, String(params.TZID).replace(/^"|"$/g, ''));
  } else {
    ms = new Date(y, mo - 1, d, h, mi, s).getTime();
  }
  const local = localPartsFromUTC(ms);
  const dateKey = `${local[0]}-${pad2(local[1])}-${pad2(local[2])}`;
  return { allDay: false, ms, dateKey };
}

function pad2(n) { return String(n).padStart(2, '0'); }

function addDaysToKey(key, days) {
  const [y, m, d] = key.split('-').map(Number);
  const dt = new Date(y, m - 1, d + days);
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
}

function parseDurationToMs(value) {
  const m = String(value || '').trim().match(/^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i);
  if (!m) return 0;
  const sign = m[1] === '-' ? -1 : 1;
  const weeks = Number(m[2] || 0), days = Number(m[3] || 0), hours = Number(m[4] || 0), mins = Number(m[5] || 0), secs = Number(m[6] || 0);
  return sign * (((weeks * 7 + days) * 24 + hours) * 60 + mins) * 60000 + sign * secs * 1000;
}

function isCompletedTask(raw) {
  const status = getValue(raw, 'STATUS').toUpperCase();
  if (status === 'COMPLETED') return true;
  if (propOf(raw, 'COMPLETED')) return true;
  const pct = getValue(raw, 'PERCENT-COMPLETE');
  return pct !== '' && Number(pct) >= 100;
}

function normalizeComponent(raw, { kind, calendar, href, index }) {
  const uid = getValue(raw, 'UID') || `${href || calendar.id}#${index}`;
  const summary = getValue(raw, 'SUMMARY');
  const title = unescapeText(summary).replace(/\r/g, '') || (kind === 'event' ? '（无标题日程）' : '（无标题任务）');
  const description = unescapeText(getValue(raw, 'DESCRIPTION'));
  const location = unescapeText(getValue(raw, 'LOCATION'));
  const categories = getValue(raw, 'CATEGORIES')
    .split(/(?<!\\),/)
    .map((s) => unescapeText(s).trim())
    .filter(Boolean);
  const manualColor = normalizeManualColor(getValue(raw, 'X-FNCAL-COLOR'));
  const color = manualColor || calendar.color || DEFAULT_CALENDAR_COLOR;
  const colorOverride = Boolean(manualColor);
  const recurrenceId = getValue(raw, 'RECURRENCE-ID');

  if (kind === 'event') {
    const startProp = propOf(raw, 'DTSTART');
    if (!startProp) return null;
    const start = parseDateTimeValue(startProp.value, startProp.params);
    if (!start) return null;
    const endProp = propOf(raw, 'DTEND');
    let end = endProp ? parseDateTimeValue(endProp.value, endProp.params) : null;
    let endMs;
    let endDateExclusive;
    let allDay = start.allDay;
    if (!end) {
      const duration = parseDurationToMs(getValue(raw, 'DURATION'));
      if (allDay) {
        // A date-only DTSTART without DTEND is one full day, regardless of DURATION.
        const days = Math.max(1, Math.round(duration / 86400000));
        endDateExclusive = addDaysToKey(start.dateKey, days || 1);
        endMs = new Date(...endDateExclusive.split('-').map((n, i) => i === 1 ? Number(n) - 1 : Number(n))).getTime();
      } else {
        endMs = start.ms + (duration || 3600000);
        allDay = false;
      }
    } else if (end.allDay || start.allDay) {
      allDay = true;
      const startKey = start.dateKey;
      let endKey = end.dateKey;
      if (endKey <= startKey) endKey = addDaysToKey(startKey, 1);
      endDateExclusive = endKey;
      endMs = new Date(Number(endKey.slice(0, 4)), Number(endKey.slice(5, 7)) - 1, Number(endKey.slice(8, 10))).getTime();
    } else {
      endMs = Math.max(start.ms, end.ms);
    }
    return {
      id: `${calendar.id}|${uid}|${recurrenceId || ''}|${start.ms}`,
      kind: 'event',
      uid,
      calendarId: calendar.id,
      title,
      allDay,
      startMs: start.ms,
      endMs,
      startDate: allDay ? start.dateKey : null,
      endDateExclusive: allDay ? endDateExclusive : null,
      startTimeKnown: !allDay,
      color,
      colorOverride,
      manualColor,
      location,
      notes: description,
      categories,
      completed: false,
      recurringInstance: Boolean(recurrenceId),
      href: href || '',
    };
  }

  // VTODO. FnCal stores all-day due dates as DUE;VALUE=DATE and optional times as UTC.
  const dueProp = propOf(raw, 'DUE') || propOf(raw, 'DTSTART');
  if (!dueProp) return null;
  const due = parseDateTimeValue(dueProp.value, dueProp.params);
  if (!due) return null;
  const completed = isCompletedTask(raw);
  let endMs;
  let endDateExclusive = null;
  if (due.allDay) {
    endMs = new Date(new Date(due.ms).getFullYear(), new Date(due.ms).getMonth(), new Date(due.ms).getDate() + 1).getTime();
    endDateExclusive = addDaysToKey(due.dateKey, 1);
  } else {
    endMs = due.ms;
  }
  const priorityRaw = getValue(raw, 'PRIORITY');
  const rruleRaw = getValue(raw, 'RRULE');
  const recurrence = rruleRaw ? recurrenceRules.parseRrule(rruleRaw, { startMs: due.ms, allDay: due.allDay }) : null;
  const anchorRaw = getValue(raw, 'X-FNCAL-REPEAT-ANCHOR');
  let repeatAnchor = null;
  if (anchorRaw) {
    const parsedAnchor = parseDateTimeValue(anchorRaw, '');
    if (parsedAnchor && Number.isFinite(parsedAnchor.ms)) repeatAnchor = parsedAnchor.ms;
  }
  if (recurrence && repeatAnchor == null) repeatAnchor = due.ms;
  const hasLunarOrRdate = Boolean(getValue(raw, 'RDATE') || getValue(raw, 'X-FNCAL-LUNAR-RULE'));
  return {
    id: `${calendar.id}|${uid}|${recurrenceId || ''}|${due.ms}`,
    kind: 'task',
    uid,
    calendarId: calendar.id,
    title,
    allDay: due.allDay,
    startMs: due.ms,
    endMs,
    startDate: due.dateKey,
    endDateExclusive,
    startTimeKnown: !due.allDay,
    color,
    colorOverride,
    manualColor,
    location,
    notes: description,
    categories,
    completed,
    priority: Number(priorityRaw) || 0,
    recurringInstance: Boolean(recurrenceId),
    recurrence,
    recurrenceRule: Boolean(recurrence || hasLunarOrRdate),
    hasUnsupportedRecurrence: hasLunarOrRdate && !recurrence,
    repeatAnchor,
    href: href || '',
  };
}

function extractComponents(icsText, calendar, href) {
  const { events, tasks } = parseICS(icsText);
  const out = [];
  events.forEach((raw, index) => {
    const item = normalizeComponent(raw, { kind: 'event', calendar, href, index });
    if (item) out.push(item);
  });
  tasks.forEach((raw, index) => {
    const item = normalizeComponent(raw, { kind: 'task', calendar, href, index: events.length + index });
    if (item) out.push(item);
  });
  return out;
}

module.exports = {
  PALETTE,
  DEFAULT_CALENDAR_COLOR,
  unfoldLines,
  splitContentLine,
  parseICS,
  normalizeManualColor,
  normalizeCalendarColor,
  parseDateTimeValue,
  parseDurationToMs,
  addDaysToKey,
  extractComponents,
  unescapeText,
  propOf,
  getValue,
};
