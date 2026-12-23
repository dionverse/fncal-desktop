(function initFnCalRecurrence(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.FnCalRecurrence = api;
})(typeof window !== 'undefined' ? window : null, function buildFnCalRecurrence() {
  'use strict';

  // 与 FnCal 服务端 app/lib/ical.mjs 的 rruleText 及网页端 recurrence.js 的
  // normalizeRecurrence 逐字段对齐。公历重复的字段集合与含义不自行扩展。
  const FREQS = ['daily', 'weekly', 'monthly', 'yearly'];
  const WEEKDAY_TOKENS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
  const WEEKDAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const ORDINALS = ['', '一', '二', '三', '四', '五'];
  const MONTHS = ['一月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月', '十一月', '十二月'];

  function pad2(value) { return String(value).padStart(2, '0'); }

  function utcDigits(ms) {
    const d = new Date(Number(ms));
    return `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}T${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}${pad2(d.getUTCSeconds())}Z`;
  }

  function utcDateDigits(ms) {
    const d = new Date(Number(ms));
    return `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}`;
  }

  function normalizeRecurrence(input, startMs) {
    if (!input || typeof input !== 'object') return null;
    if (!FREQS.includes(input.freq)) return null;
    const start = new Date(startMs);
    const freq = input.freq;
    let interval = Math.round(Number(input.interval));
    if (!Number.isFinite(interval) || interval < 1) interval = 1;
    interval = Math.min(interval, 999);

    let byWeekday = null;
    let wkst = null;
    if (freq === 'weekly') {
      const src = Array.isArray(input.byWeekday) ? input.byWeekday : [];
      const set = new Set(src.map((n) => Math.trunc(Number(n))).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6));
      if (set.size === 0) set.add(start.getDay());
      byWeekday = [...set].sort((a, b) => a - b);
      const w = Math.trunc(Number(input.wkst));
      wkst = Number.isInteger(w) && w >= 0 && w <= 6 ? w : 0;
    }

    let monthlyMode = null;
    let monthlyNth = null;
    if (freq === 'monthly') {
      monthlyMode = input.monthlyMode === 'weekday' ? 'weekday' : 'date';
      if (monthlyMode === 'weekday' && input.monthlyNth != null) {
        const n = Math.trunc(Number(input.monthlyNth));
        if (n === -1 || (n >= 1 && n <= 5)) monthlyNth = n;
      }
    }

    let count = null;
    if (input.count != null) {
      count = Math.round(Number(input.count));
      if (!Number.isFinite(count) || count < 1) count = 1;
      count = Math.min(count, 999);
    }
    let until = null;
    if (input.until != null) {
      const u = Math.round(Number(input.until));
      if (Number.isFinite(u)) until = u;
    }
    return { freq, interval, byWeekday, wkst, monthlyMode, monthlyNth, count, until };
  }

  // record: { recurrence, start, allDay, timezone?, rruleRaw? }
  // 与 FnCal 服务端完全相同的输出顺序与大小写。定时任务在非 UTC 时区会按
  // 服务端同款方式反向旋转 BYDAY，使 UTC DUE 的重复展开落在正确的本地日期。
  function rruleText(record) {
    if (!record) return '';
    if (record.rruleRaw) return String(record.rruleRaw).trim();
    const rule = record.recurrence;
    if (!rule || !rule.freq) return '';
    const freq = String(rule.freq).toLowerCase();
    const parts = [`FREQ=${freq.toUpperCase()}`];
    if (Number(rule.interval) > 1) parts.push(`INTERVAL=${Number(rule.interval)}`);
    if (freq === 'weekly') {
      let indexes = (Array.isArray(rule.byWeekday) ? rule.byWeekday : [])
        .map((n) => Math.trunc(Number(n)))
        .filter((n) => Number.isInteger(n) && n >= 0 && n <= 6);
      const startMs = Number.isFinite(Number(record.start)) ? Number(record.start) : NaN;
      if (indexes.length && Number.isFinite(startMs) && !record.allDay) {
        const digits = utcDigits(startMs);
        const digitDay = new Date(Date.UTC(
          Number(digits.slice(0, 4)), Number(digits.slice(4, 6)) - 1, Number(digits.slice(6, 8)),
        )).getUTCDay();
        const rot = (new Date(startMs).getDay() - digitDay + 7) % 7;
        if (rot) indexes = indexes.map((d) => (d - rot + 7) % 7);
      }
      const days = indexes.map((n) => WEEKDAY_TOKENS[n]).filter(Boolean);
      if (days.length) parts.push(`BYDAY=${days.join(',')}`);
    } else if (freq === 'monthly' && rule.monthlyMode === 'weekday') {
      const start = new Date(Number.isFinite(Number(record.start)) ? Number(record.start) : Date.now());
      const nth = rule.monthlyNth != null && Number.isFinite(Number(rule.monthlyNth))
        ? Number(rule.monthlyNth)
        : Math.ceil(start.getDate() / 7);
      parts.push(`BYDAY=${nth}${WEEKDAY_TOKENS[start.getDay()]}`);
    }
    if (rule.count != null && Number.isFinite(Number(rule.count))) {
      parts.push(`COUNT=${Math.trunc(Number(rule.count))}`);
    } else if (rule.until != null && Number.isFinite(Number(rule.until))) {
      parts.push(`UNTIL=${record.allDay ? utcDateDigits(Number(rule.until)) : utcDigits(Number(rule.until))}`);
    }
    return parts.join(';');
  }

  // 读取 ICS RRULE 为网页端相同的 recurrence 对象；无法表达的规则返回 null。
  function parseRrule(text, { startMs, allDay } = {}) {
    const raw = String(text || '').replace(/^RRULE:/i, '').trim();
    if (!raw) return null;
    const parts = {};
    for (const piece of raw.split(';')) {
      const at = piece.indexOf('=');
      if (at < 1) continue;
      parts[piece.slice(0, at).toUpperCase()] = piece.slice(at + 1);
    }
    const freq = String(parts.FREQ || '').toLowerCase();
    if (!FREQS.includes(freq)) return null;
    const rule = { freq, interval: 1 };
    if (parts.INTERVAL) {
      const n = Math.round(Number(parts.INTERVAL));
      if (Number.isFinite(n)) rule.interval = Math.min(Math.max(n, 1), 999);
    }
    if (parts.COUNT) {
      const n = Math.round(Number(parts.COUNT));
      if (Number.isFinite(n)) rule.count = Math.min(Math.max(n, 1), 999);
    }
    if (parts.UNTIL) {
      const compact = parts.UNTIL.replace(/[-:]/g, '');
      let ms = NaN;
      const date = /^(\d{4})(\d{2})(\d{2})$/.exec(compact);
      const dateTime = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(compact);
      if (date) {
        const end = new Date(Number(date[1]), Number(date[2]) - 1, Number(date[3]), 23, 59, 59, 999).getTime();
        ms = allDay ? end : Date.UTC(Number(date[1]), Number(date[2]) - 1, Number(date[3]));
      } else if (dateTime) {
        const [y, mo, d, h, mi, s] = dateTime.slice(1, 7).map(Number);
        if (allDay) {
          ms = new Date(y, mo - 1, d, 23, 59, 59, 999).getTime();
        } else if (dateTime[7] === 'Z') {
          ms = Date.UTC(y, mo - 1, d, h, mi, s);
        } else {
          // Floating UNTIL is local time, matching FnCal's parseIcsDate.
          ms = new Date(y, mo - 1, d, h, mi, s).getTime();
        }
      }
      if (Number.isFinite(ms)) rule.until = ms;
    }
    if (freq === 'weekly') {
      const days = String(parts.BYDAY || '').split(',').map((s) => WEEKDAY_TOKENS.indexOf(s.trim().toUpperCase())).filter((n) => n >= 0);
      const start = new Date(Number.isFinite(Number(startMs)) ? Number(startMs) : Date.now());
      rule.byWeekday = days.length ? [...new Set(days)].sort((a, b) => a - b) : [start.getDay()];
      rule.wkst = 0;
    } else if (freq === 'monthly') {
      const match = /^([+-]?\d)(SU|MO|TU|WE|TH|FR|SA)$/i.exec(String(parts.BYDAY || '').trim());
      const nth = match ? Number(match[1]) : NaN;
      if (match && (nth === -1 || (nth >= 1 && nth <= 5))) {
        rule.monthlyMode = 'weekday';
        rule.monthlyNth = nth;
      } else {
        rule.monthlyMode = 'date';
        rule.monthlyNth = null;
      }
    }
    return normalizeRecurrence(rule, startMs);
  }

  function nthWeekday(date) {
    return Math.ceil(date.getDate() / 7);
  }

  function buildPresetRule(key, startMs) {
    const start = new Date(startMs);
    const dow = start.getDay();
    const nth = nthWeekday(start);
    switch (key) {
      case 'daily': return { freq: 'daily', interval: 1 };
      case 'weekly': return { freq: 'weekly', interval: 1, byWeekday: [dow], wkst: 0 };
      case 'weekday': return { freq: 'weekly', interval: 1, byWeekday: [1, 2, 3, 4, 5], wkst: 0 };
      case 'monthly': {
        const rule = { freq: 'monthly', interval: 1, monthlyMode: 'weekday' };
        if (nth === 5) rule.monthlyNth = -1;
        return rule;
      }
      case 'yearly': return { freq: 'yearly', interval: 1 };
      default: return null;
    }
  }

  // 与网页端 recurrence.js 的 matchPreset 保持同样的判定：带次数、结束日期
  // 或非 1 间隔的规则均归为自定义，避免编辑时静默丢掉结束条件。
  function matchPreset(input, startMs) {
    const rule = normalizeRecurrence(input, startMs);
    if (!rule) return 'none';
    if (rule.count != null || rule.until != null || rule.interval !== 1) return 'custom';
    const start = new Date(Number.isFinite(Number(startMs)) ? Number(startMs) : Date.now());
    const interval = Number(rule.interval) || 1;
    const sameDays = (a, b) => Array.isArray(a) && a.length === b.length && a.every((v, i) => v === b[i]);
    if (rule.freq === 'daily') return 'daily';
    if (rule.freq === 'weekly') {
      if (sameDays(rule.byWeekday, [start.getDay()])) return 'weekly';
      if (sameDays(rule.byWeekday, [1, 2, 3, 4, 5])) return 'weekday';
      return 'custom';
    }
    if (rule.freq === 'monthly') {
      if (rule.monthlyMode !== 'weekday') return 'custom';
      const nth = rule.monthlyNth != null ? rule.monthlyNth : nthWeekday(start);
      const presetNth = nthWeekday(start) === 5 ? -1 : nthWeekday(start);
      const effective = rule.monthlyNth != null ? rule.monthlyNth : nth;
      return effective === presetNth ? 'monthly' : 'custom';
    }
    if (rule.freq === 'yearly') return 'yearly';
    return 'custom';
  }

  function describeRecurrence(rule, startMs) {
    if (!rule || !rule.freq) return '不重复';
    const start = new Date(Number.isFinite(Number(startMs)) ? Number(startMs) : Date.now());
    const interval = Number(rule.interval) > 1 ? Number(rule.interval) : 1;
    let body;
    if (rule.freq === 'daily') body = interval === 1 ? '每天' : `每 ${interval} 天`;
    else if (rule.freq === 'weekly') {
      const days = Array.isArray(rule.byWeekday) && rule.byWeekday.length ? rule.byWeekday : [start.getDay()];
      const names = days.map((d) => WEEKDAY_NAMES[d]).join('、');
      body = interval === 1 ? `每周 ${names}` : `每 ${interval} 周的 ${names}`;
    } else if (rule.freq === 'monthly') {
      const prefix = interval === 1 ? '每月' : `每 ${interval} 个月的`;
      if (rule.monthlyMode === 'weekday') {
        const nth = rule.monthlyNth != null ? rule.monthlyNth : nthWeekday(start);
        body = nth === -1 ? `${prefix}最后一个${WEEKDAY_NAMES[start.getDay()]}` : `${prefix}第${ORDINALS[nth] || nth}个${WEEKDAY_NAMES[start.getDay()]}`;
      } else {
        body = `${prefix}${start.getDate()}日`;
      }
    } else {
      body = interval === 1 ? `每年${MONTHS[start.getMonth()]}${start.getDate()}日` : `每 ${interval} 年的${start.getMonth() + 1}月${start.getDate()}日`;
    }
    if (rule.count != null) {
      body += `，共 ${rule.count} 次`;
    } else if (rule.until != null) {
      const u = new Date(Number(rule.until));
      body += `，到 ${u.getFullYear()}年${u.getMonth() + 1}月${u.getDate()}日结束`;
    }
    return body;
  }

  return {
    FREQS, WEEKDAY_TOKENS, WEEKDAY_NAMES, ORDINALS, MONTHS,
    normalizeRecurrence, rruleText, parseRrule, nthWeekday, buildPresetRule, matchPreset, describeRecurrence,
  };
});
