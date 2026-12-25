(() => {
  'use strict';

  const api = window.fncalAPI;
  const L = window.FnCalLunar;
  const R = window.FnCalRecurrence;
  const {
    itemSortKey, sortDayItems, isoWeekInfo, weekMondayInRow,
    calendarAccess, calendarOwnerName, calendarIdentityLabel, calendarOwnershipText,
    calendarRestriction, fncalVersionNotice, FNCAL_MIN_VERSION, FNCAL_RECOMMENDED_VERSION,
  } = window.FnCalCalendarHelpers;

  const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];
  const STEMS = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸'];
  const BRANCHES = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const ICONS = {
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 1.8"/>',
    pin: '<path d="M9 3.8h6l-.8 5 3.1 3.1v1.5H6.7v-1.5l3.1-3.1-.8-5Z"/><path d="M12 13.4v6.5"/>',
    location: '<path d="M12 21s6.5-5.2 6.5-10.4A6.5 6.5 0 0 0 5.5 10.6C5.5 15.8 12 21 12 21Z"/><circle cx="12" cy="10.5" r="2.2"/>',
    note: '<path d="M6 4.5h9l3 3v12H6v-15Z"/><path d="M9 11h6M9 14.5h6"/>',
    calendar: '<rect x="3.8" y="5.5" width="16.4" height="14.5" rx="3"/><path d="M8 3.5v3.5M16 3.5v3.5M3.8 10h16.4"/>',
    check: '<path d="m5 12.5 4.4 4.4L19 7.2" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>',
    more: '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
    external: '<path d="M13 5h6v6M19 5l-8 8"/><path d="M10 6H6.5A1.5 1.5 0 0 0 5 7.5v10A1.5 1.5 0 0 0 6.5 19h10a1.5 1.5 0 0 0 1.5-1.5V14"/>',
    refresh: '<path d="M19.4 9.2A8 8 0 1 0 20 14"/><path d="M19.7 4.7v4.8h-4.8"/>',
    alert: '<path d="M12 4 3.5 19h17L12 4Z"/><path d="M12 9.5v4.5M12 16.7v.2"/>',
    close: '<path d="m6 6 12 12M18 6 6 18"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    edit: '<path d="M5 19h3.5l9.4-9.4-3.5-3.5L5 15.5V19Z"/><path d="m12.7 7.8 3.5 3.5"/>',
    trash: '<path d="M5 7h14M10 7V4.5h4V7M7 7l.8 12h8.4L17 7M10 10.5v5M14 10.5v5"/>',
    chevron: '<path d="m9 6 6 6-6 6"/>',
    list: '<path d="M8 7h11M8 12h11M8 17h11"/><circle cx="4.2" cy="7" r="1"/><circle cx="4.2" cy="12" r="1"/><circle cx="4.2" cy="17" r="1"/>',
    day: '<rect x="4" y="5.5" width="16" height="14" rx="2.5"/><path d="M4 10h16M8 3.5v3.5M16 3.5v3.5"/>',
    users: '<circle cx="9" cy="8.5" r="3"/><path d="M3.8 19c.4-3.1 2.4-4.8 5.2-4.8s4.8 1.7 5.2 4.8"/><path d="M15.5 5.9a3 3 0 0 1 0 5.2M17.5 14.6c1.7.7 2.7 2.1 3 4.4"/>',
  };

  const els = {
    widget: document.getElementById('widget'),
    titlebar: document.getElementById('titlebar'),
    newBtn: document.getElementById('new-btn'),
    pinBtn: document.getElementById('pin-btn'),
    lockBtn: document.getElementById('lock-btn'),
    lockShortcut: document.getElementById('lock-shortcut'),
    refreshBtn: document.getElementById('refresh-btn'),
    hideBtn: document.getElementById('hide-btn'),
    monthTitle: document.getElementById('month-title'),
    monthLunar: document.getElementById('month-lunar'),
    todayBtn: document.getElementById('today-btn'),
    prevBtn: document.getElementById('prev-btn'),
    nextBtn: document.getElementById('next-btn'),
    moreBtn: document.getElementById('more-btn'),
    moreMenu: document.getElementById('more-menu'),
    banner: document.getElementById('banner'),
    bannerTitle: document.getElementById('banner-title'),
    bannerDetail: document.getElementById('banner-detail'),
    bannerRetry: document.getElementById('banner-retry'),
    bannerSettings: document.getElementById('banner-settings'),
    workspace: document.getElementById('workspace'),
    calendarPane: document.getElementById('calendar-pane'),
    agendaPane: document.getElementById('agenda-pane'),
    agendaPanel: document.getElementById('agenda-panel'),
    weekdayRow: document.getElementById('weekday-row'),
    gridWrap: document.getElementById('grid-wrap'),
    grid: document.getElementById('grid'),
    firstRun: document.getElementById('first-run'),
    welcomeConnect: document.getElementById('welcome-connect'),
    menuSettingsBtn: document.getElementById('menu-settings-btn'),
    syncStatus: document.getElementById('sync-status'),
    syncDot: document.getElementById('sync-dot'),
    syncText: document.getElementById('sync-text'),
    popoverRoot: document.getElementById('popover-root'),
    contextRoot: document.getElementById('context-root'),
    modalRoot: document.getElementById('modal-root'),
    toast: document.getElementById('toast'),
  };

  const app = {
    state: null,
    view: { year: new Date().getFullYear(), month: new Date().getMonth() },
    todayKey: '',
    focusKey: '',
    selectedKey: '',
    layout: '',
    quickAddDraft: '',
    itemsById: new Map(),
    buckets: new Map(),
    dayAnchors: new Map(),
    syncTimer: null,
    toastTimer: null,
    popoverTrigger: null,
    popoverDateKey: null,
    quickAddPending: false,
    modal: null,
    lastTodayKey: '',
    scrollAnim: null,
    scrollTarget: 0,
    scrollLastAt: 0,
    wheelPeak: 0,
    dragDepth: 0,
  };

  /* ------------------------------------------------------------------ */
  /* Small helpers                                                       */
  /* ------------------------------------------------------------------ */

  function pad2(n) { return String(n).padStart(2, '0'); }
  function dateKey(date) { return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`; }
  function parseDateKey(key) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key || ''));
    if (!m) return null;
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    const date = new Date(y, mo - 1, d);
    if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return null;
    return date;
  }
  function addDays(date, count) { return new Date(date.getFullYear(), date.getMonth(), date.getDate() + count); }
  function escapeSelectorValue(value) {
    const text = String(value);
    if (window.CSS && typeof window.CSS.escape === 'function') return window.CSS.escape(text);
    return text.replace(/["\\]/g, '\\$&');
  }
  function startOfDayMs(date) { return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime(); }
  function sameMonth(a, year, month) { return a.year === year && a.month === month; }
  function dirName(weekday) { return `星期${WEEKDAYS[weekday]}`; }
  function createEl(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }
  function createSvg(markup, className) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.7');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    if (className) svg.setAttribute('class', className);
    svg.innerHTML = markup;
    return svg;
  }
  function icon(name, className) { return createSvg(ICONS[name] || '', className); }
  function checkSvg(stroke = '#ffffff') {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 8 8');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', 'm1.5 4.2 1.8 1.8 3.2-3.6');
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', stroke);
    path.setAttribute('stroke-width', '1.4');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(path);
    return svg;
  }

  /* ------------------------------------------------------------------ */
  /* Color utilities                                                     */
  /* ------------------------------------------------------------------ */

  function isHex(value) { return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value); }
  function hexToRgb(hex) {
    const m = /^#([0-9a-fA-F]{2})([0-9a-fA-F]{2})([0-9a-fA-F]{2})$/.exec(hex);
    if (!m) return { r: 50, g: 114, b: 217 };
    return { r: parseInt(m[1], 16), g: parseInt(m[2], 16), b: parseInt(m[3], 16) };
  }
  function rgbToHex(r, g, b) {
    const c = (v) => pad2(Math.max(0, Math.min(255, Math.round(v))).toString(16));
    return `#${c(r)}${c(g)}${c(b)}`;
  }
  function mix(hexA, hexB, weightB) {
    const a = hexToRgb(hexA), b = hexToRgb(hexB);
    const w = Math.max(0, Math.min(1, weightB));
    return rgbToHex(a.r * (1 - w) + b.r * w, a.g * (1 - w) + b.g * w, a.b * (1 - w) + b.b * w);
  }
  function luminance(hex) {
    const { r, g, b } = hexToRgb(hex);
    const lin = (v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  }
  function contrastRatio(a, b) {
    const la = luminance(a), lb = luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  }
  function eventFill(base) {
    // Keep the colour that was written to CalDAV. Darkening light choices such
    // as orange made the widget disagree with FnCal after an edit.
    return isHex(base) ? base : '#3272d9';
  }
  // The reference calendar has four very recognisable pastel families. FnCal's
  // stored colours remain untouched; only their on-screen rendering is mapped
  // to the equivalent rail, paper and ink, so edits still round-trip exactly.
  const CALENDAR_PALETTES = {
    '#3171e0': { accent: '#4772fa', bg: '#cad6fe', fg: '#26335c' }, // blue
    '#d73b3c': { accent: '#e13e39', bg: '#f6c7c6', fg: '#542422' }, // red
    '#f59e0b': { accent: '#faa80c', bg: '#fee6b8', fg: '#5c4315' }, // amber
    '#8a94a6': { accent: '#949494', bg: '#e6e6e6', fg: '#191919' }, // grey
  };
  function hexToHsl(hex) {
    const { r, g, b } = hexToRgb(hex);
    const rr = r / 255, gg = g / 255, bb = b / 255;
    const max = Math.max(rr, gg, bb), min = Math.min(rr, gg, bb);
    const l = (max + min) / 2;
    if (max === min) return { h: 0, s: 0, l };
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h = max === rr ? (gg - bb) / d + (gg < bb ? 6 : 0)
      : max === gg ? (bb - rr) / d + 2 : (rr - gg) / d + 4;
    return { h: h / 6, s, l };
  }
  function hslToHex(h, s, l) {
    if (s === 0) return rgbToHex(l * 255, l * 255, l * 255);
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    const channel = (t) => {
      let x = t;
      if (x < 0) x += 1;
      if (x > 1) x -= 1;
      if (x < 1 / 6) return p + (q - p) * 6 * x;
      if (x < 1 / 2) return q;
      if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
      return p;
    };
    return rgbToHex(channel(h + 1 / 3) * 255, channel(h) * 255, channel(h - 1 / 3) * 255);
  }
  function taskPalette(base) {
    const accent = isHex(base) ? base : '#3272d9';
    const matched = CALENDAR_PALETTES[accent.toLowerCase()];
    if (matched) return { accent: matched.accent, bg: matched.bg, fg: matched.fg };
    // Soft TickTick-style calendar pills: one pastel family for both tasks
    // and events, with a saturated accent rail and dark ink for legibility.
    // Purple, magenta and custom CalDAV colours keep a slightly livelier tint
    // than a plain white mix so they sit naturally beside the matched families.
    let bg = mix(accent, '#ffffff', 0.74);
    const hsl = hexToHsl(accent);
    if (hsl.s > 0.18) {
      const pale = hexToHsl(bg);
      bg = hslToHex(pale.h, Math.min(1, pale.s * 1.15), pale.l);
    }
    let fg = mix(accent, '#172033', 0.68);
    if (contrastRatio(fg, bg) < 6.2) fg = mix(fg, '#172033', 0.24);
    return { accent, bg, fg };
  }

  /* ------------------------------------------------------------------ */
  /* Date / lunar helpers                                                */
  /* ------------------------------------------------------------------ */

  function festivalFor(date, lunar) {
    const m = date.getMonth() + 1, d = date.getDate();
    if (m === 1 && d === 1) return '元旦';
    if (m === 3 && d === 8) return '妇女节';
    if (m === 5 && d === 1) return '劳动节';
    if (m === 6 && d === 1) return '儿童节';
    if (m === 9 && d === 10) return '教师节';
    if (m === 10 && d === 1) return '国庆节';
    if (!lunar) return '';
    const nextLunar = L.solarToLunar(addDays(date, 1).getTime());
    if (nextLunar && nextLunar.month === 1 && nextLunar.day === 1) return '除夕';
    if (lunar.month === 1 && lunar.day === 1) return '春节';
    if (lunar.month === 1 && lunar.day === 15) return '元宵';
    if (lunar.month === 5 && lunar.day === 5) return '端午';
    if (lunar.month === 7 && lunar.day === 7) return '七夕';
    if (lunar.month === 8 && lunar.day === 15) return '中秋';
    if (lunar.month === 9 && lunar.day === 9) return '重阳';
    if (lunar.month === 12 && lunar.day === 8) return '腊八';
    return '';
  }

  function lunarCell(date) {
    const lunar = L.solarToLunar(date.getTime());
    if (!lunar) return { text: '', cls: '' };
    const festival = festivalFor(date, lunar);
    if (festival) return { text: festival, cls: 'lunar--festival' };
    if (lunar.day === 1) return { text: L.lunarMonthLabel(lunar.month, lunar.leap), cls: 'lunar--month' };
    return { text: L.lunarDayLabel(lunar.day), cls: '' };
  }

  function lunarFullText(date) {
    const lunar = L.solarToLunar(date.getTime());
    if (!lunar) return '';
    const base = `农历${L.lunarMonthLabel(lunar.month, lunar.leap)}${L.lunarDayLabel(lunar.day)}`;
    const festival = festivalFor(date, lunar);
    return festival ? `${base} · ${festival}` : base;
  }

  function ganzhiYear(lunarYear) {
    if (!Number.isFinite(lunarYear)) return '';
    const stem = STEMS[((lunarYear - 4) % 10 + 10) % 10];
    const branch = BRANCHES[((lunarYear - 4) % 12 + 12) % 12];
    return `${stem}${branch}年`;
  }

  function gridStartFor(view, weekStart) {
    const first = new Date(view.year, view.month, 1);
    const offset = (first.getDay() - weekStart + 7) % 7;
    return new Date(view.year, view.month, 1 - offset);
  }

  function viewWeekStart() {
    const state = app.state;
    const value = state && state.preferences && state.preferences.weekStart !== undefined
      ? Number(state.preferences.weekStart)
      : (state && state.config ? Number(state.config.weekStart) : 1);
    return value === 0 ? 0 : 1;
  }

  function calendarRowCount(view, weekStart) {
    const first = new Date(view.year, view.month, 1);
    const offset = (first.getDay() - weekStart + 7) % 7;
    const daysInMonth = new Date(view.year, view.month + 1, 0).getDate();
    return Math.ceil((offset + daysInMonth) / 7);
  }

  function getViewRange() {
    const start = gridStartFor(app.view, viewWeekStart());
    const end = addDays(start, calendarRowCount(app.view, viewWeekStart()) * 7);
    return { startMs: start.getTime(), endMs: end.getTime() };
  }

  function formatClock(ms) {
    const d = new Date(Number(ms));
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }
  function formatFullDateMs(ms) {
    const d = new Date(Number(ms));
    return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
  }
  function formatFullDate(date) { return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`; }
  function formatShortDateMs(ms) {
    const d = new Date(Number(ms));
    return `${d.getMonth() + 1}月${d.getDate()}日`;
  }
  function formatSyncTime(ms) {
    if (!ms) return '';
    const d = new Date(Number(ms));
    const now = new Date();
    const time = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()) return time;
    return `${d.getMonth() + 1}月${d.getDate()}日 ${time}`;
  }

  /* ------------------------------------------------------------------ */
  /* Item helpers                                                        */
  /* ------------------------------------------------------------------ */

  function calendarById(id) {
    if (!app.state || !Array.isArray(app.state.calendars)) return null;
    return app.state.calendars.find((c) => c.id === id) || null;
  }

  function itemColor(item) {
    if (isHex(item.color)) return item.color;
    const cal = calendarById(item.calendarId);
    return cal && isHex(cal.color) ? cal.color : '#3272d9';
  }

  function itemCalendarName(item) {
    const cal = calendarById(item.calendarId);
    return cal && cal.displayName ? cal.displayName : 'FnCal';
  }

  function itemCalendarLabel(item) {
    const cal = calendarById(item.calendarId);
    return cal ? calendarIdentityLabel(cal, app.state && app.state.calendars) : itemCalendarName(item);
  }

  function itemCalendarAccess(item) {
    return calendarAccess(calendarById(item.calendarId));
  }

  function itemActionRestriction(item, action) {
    if (!item) return '';
    const cal = calendarById(item.calendarId);
    if (!cal) return '';
    return calendarRestriction(cal, action);
  }

  function hasWritableCalendar() {
    const calendars = app.state && Array.isArray(app.state.calendars) ? app.state.calendars : [];
    return calendars.some((cal) => calendarAccess(cal).canCreate);
  }

  function itemKindLabel(item) { return item.kind === 'task' ? '任务' : '日程'; }

  function itemAppearsOnDay(item, dayStartMs, dayEndMs, dayKey) {
    if (!item) return false;
    if (item.kind === 'task') {
      if (item.allDay && item.startDate) return item.startDate === dayKey;
      const s = Number(item.startMs);
      return Number.isFinite(s) && s >= dayStartMs && s < dayEndMs;
    }
    if (item.allDay && item.startDate) {
      if (item.endDateExclusive) return item.startDate <= dayKey && dayKey < item.endDateExclusive;
      return item.startDate === dayKey;
    }
    const s = Number(item.startMs);
    if (!Number.isFinite(s)) return false;
    const rawEnd = Number(item.endMs);
    const e = Number.isFinite(rawEnd) && rawEnd > s ? rawEnd : s + 1;
    return s < dayEndMs && e > dayStartMs;
  }

  function buildBuckets(gridStart, dayCount = 42) {
    const buckets = new Map();
    const items = app.state && Array.isArray(app.state.items) ? app.state.items : [];
    const byId = new Map();
    for (const item of items) if (item && item.id) byId.set(String(item.id), item);
    const days = [];
    for (let i = 0; i < dayCount; i += 1) {
      const date = addDays(gridStart, i);
      const key = dateKey(date);
      const dayStartMs = startOfDayMs(date);
      const dayEndMs = addDays(date, 1).getTime();
      days.push({ date, key, dayStartMs, dayEndMs });
      buckets.set(key, []);
    }
    for (const day of days) {
      const bucket = [];
      for (const item of items) {
        if (itemAppearsOnDay(item, day.dayStartMs, day.dayEndMs, day.key)) bucket.push(item);
      }
      buckets.set(day.key, sortDayItems(bucket, day.dayStartMs));
    }
    return { buckets, byId, days };
  }

  function itemsForDate(date) {
    const items = app.state && Array.isArray(app.state.items) ? app.state.items : [];
    const dayStartMs = startOfDayMs(date);
    const dayEndMs = addDays(date, 1).getTime();
    const key = dateKey(date);
    const bucket = [];
    for (const item of items) {
      if (itemAppearsOnDay(item, dayStartMs, dayEndMs, key)) bucket.push(item);
    }
    return sortDayItems(bucket, dayStartMs);
  }

  function findItemById(id) {
    if (app.itemsById.has(id)) return app.itemsById.get(id);
    const items = app.state && Array.isArray(app.state.items) ? app.state.items : [];
    return items.find((it) => String(it.id) === String(id)) || null;
  }

  function itemTimeText(item) {
    if (!item) return '';
    const isTask = item.kind === 'task';
    if (isTask && item.allDay) {
      const d = item.startDate ? parseDateKey(item.startDate) : new Date(Number(item.startMs));
      return d ? `${isTask ? '日期' : '时间'}：${formatFullDate(d)} · 全天` : '全天';
    }
    if (!isTask && item.allDay) {
      const start = item.startDate ? parseDateKey(item.startDate) : new Date(Number(item.startMs));
      if (!start) return '全天';
      const endEx = item.endDateExclusive ? parseDateKey(item.endDateExclusive) : addDays(start, 1);
      const end = endEx ? addDays(endEx, -1) : start;
      if (dateKey(start) === dateKey(end)) return `时间：${formatFullDate(start)} · 全天`;
      return `时间：${formatFullDate(start)} – ${formatFullDate(end)} · 全天`;
    }
    const s = Number(item.startMs);
    const e = Number(item.endMs);
    if (!Number.isFinite(s)) return '';
    const sDate = new Date(s);
    if (isTask) return `截止：${formatFullDate(sDate)} ${formatClock(s)}`;
    if (!Number.isFinite(e) || e <= s) return `时间：${formatFullDate(sDate)} ${formatClock(s)}`;
    const eDate = new Date(e);
    if (dateKey(sDate) === dateKey(eDate)) return `时间：${formatFullDate(sDate)} ${formatClock(s)}–${formatClock(e)}`;
    return `时间：${formatFullDate(sDate)} ${formatClock(s)} – ${formatFullDate(eDate)} ${formatClock(e)}`;
  }

  function itemCompactSub(item) {
    const cal = itemCalendarLabel(item);
    const isTask = item.kind === 'task';
    let time = '';
    if (item.allDay) {
      time = '全天';
      if (!isTask && item.startDate && item.endDateExclusive && item.startDate !== item.endDateExclusive) {
        const start = parseDateKey(item.startDate), endEx = parseDateKey(item.endDateExclusive);
        if (start && endEx) {
          const days = Math.round((endEx.getTime() - start.getTime()) / 86400000);
          if (days > 1) time = `全天 · ${days} 天`;
        }
      }
    } else {
      const s = Number(item.startMs), e = Number(item.endMs);
      if (Number.isFinite(s)) {
        if (isTask) time = formatClock(s);
        else if (Number.isFinite(e) && e > s) time = `${formatClock(s)}–${formatClock(e)}`;
        else time = formatClock(s);
      }
    }
    if (isTask) return `${item.completed ? '已完成' : '待办'}${time ? ` · ${time}` : ''} · ${cal}`;
    return `${time ? `${time} · ` : ''}${cal}`;
  }

  function fncalDayLink(date) {
    if (!app.state || !app.state.configured || !app.state.config || !app.state.config.serverUrl) return null;
    const base = String(app.state.config.serverUrl).replace(/\/+$/, '');
    return `${base}/#fncal-view=day&fncal-date=${dateKey(date)}`;
  }

  function openExternalUrl(url) {
    if (!url || !api) return;
    api.openExternal(url).then((ok) => {
      if (!ok) showToast('无法在浏览器中打开这个地址');
    }).catch(() => showToast('无法在浏览器中打开这个地址'));
  }

  /* ------------------------------------------------------------------ */
  /* Toast                                                               */
  /* ------------------------------------------------------------------ */

  function showToast(message, duration = 2400) {
    if (!els.toast) return;
    if (app.toastTimer) clearTimeout(app.toastTimer);
    els.toast.textContent = message;
    els.toast.hidden = false;
    app.toastTimer = setTimeout(() => {
      els.toast.hidden = true;
      app.toastTimer = null;
    }, duration);
  }

  /* ------------------------------------------------------------------ */
  /* Rendering                                                           */
  /* ------------------------------------------------------------------ */

  function render() {
    if (!app.state) return;
    applyAppearance();
    applyLayout();
    renderChrome();
    renderWeekdays();
    renderBanner();
    renderFirstRun();
    renderSyncStatus();
    renderGrid();
    renderAgendaPanel();
    refreshDayPopover();
    if (app.modal && app.modal.open) refreshModalSavedState();
  }

  function applyLayout() {
    const width = document.documentElement.clientWidth || window.innerWidth || 0;
    const layout = width < 720 ? 'narrow' : 'wide';
    if (app.layout !== layout) {
      app.layout = layout;
      document.documentElement.dataset.layout = layout;
    }
    return layout;
  }

  function renderChrome() {
    const { year, month } = app.view;
    els.monthTitle.textContent = `${year}年${month + 1}月`;
    const mid = new Date(year, month, 15);
    const lunar = L.solarToLunar(mid.getTime());
    els.monthLunar.textContent = lunar ? `${ganzhiYear(lunar.year)} · ${L.lunarMonthLabel(lunar.month, lunar.leap)}` : '';

    const configured = Boolean(app.state.configured);
    const cfg = app.state.config;
    const pinned = Boolean(cfg && cfg.pinned);
    const writable = hasWritableCalendar();
    els.newBtn.disabled = !configured || !writable;
    els.newBtn.title = !configured ? '连接 FnCal 后可新建事项' : (!writable ? '所有日历均为只读或共享日历，无法新建事项' : '新建事项');
    els.pinBtn.disabled = !configured;
    els.pinBtn.classList.toggle('is-active', pinned);
    els.pinBtn.setAttribute('aria-pressed', String(pinned));
    els.pinBtn.title = !configured ? '连接 FnCal 后可置顶' : pinned ? '取消窗口置顶' : '窗口置顶';
    const locked = Boolean(app.state.locked);
    const lockShortcut = app.state.lockShortcut || 'Ctrl+Alt+L';
    document.documentElement.dataset.locked = locked ? 'true' : 'false';
    if (els.lockBtn) {
      els.lockBtn.classList.toggle('is-active', locked);
      els.lockBtn.setAttribute('aria-checked', String(locked));
      els.lockBtn.title = locked ? `解锁位置（${lockShortcut}）` : `锁定小部件位置，锁定后不能拖动或缩放（${lockShortcut}）`;
    }
    if (els.lockShortcut) els.lockShortcut.textContent = lockShortcut;
    if (els.moreBtn) {
      els.moreBtn.classList.toggle('is-locked', locked);
      els.moreBtn.title = locked ? `更多操作 · 位置已锁定（${lockShortcut} 解锁）` : '更多操作';
    }

    const syncing = app.state.sync && app.state.sync.status === 'syncing';
    els.refreshBtn.disabled = syncing;
    els.refreshBtn.classList.toggle('is-spinning', syncing);
    els.refreshBtn.title = syncing ? '正在同步…' : '手动刷新（F5）；每 5 分钟也会自动增量同步';
    els.refreshBtn.setAttribute('aria-label', syncing ? '正在同步' : '手动刷新');

    // The tray icon is owned by the native helper; hiding the only window is
    // only offered once that icon is really registered and reachable again.
    const trayReady = app.state.trayReady !== false;
    els.hideBtn.disabled = !trayReady;
    els.hideBtn.title = trayReady ? '隐藏到系统托盘，点击托盘图标即可恢复' : '系统托盘不可用，暂时无法隐藏窗口';
  }

  function renderWeekdays() {
    const ws = viewWeekStart();
    const fragment = document.createDocumentFragment();
    const corner = createEl('div', 'weekday week-corner', '周次');
    corner.title = 'ISO 8601 周次（周一为一周开始）';
    fragment.appendChild(corner);
    for (let i = 0; i < 7; i += 1) {
      const day = (ws + i) % 7;
      const node = createEl('div', 'weekday', `周${WEEKDAYS[day]}`);
      if (day === 0 || day === 6) node.classList.add('is-weekend');
      fragment.appendChild(node);
    }
    els.weekdayRow.replaceChildren(fragment);
  }

  function hasCachedData() {
    return Boolean(app.state && ((app.state.items && app.state.items.length > 0) || (app.state.calendars && app.state.calendars.length > 0)));
  }

  function renderBanner() {
    const sync = app.state.sync || {};
    const configured = Boolean(app.state.configured);
    if (!configured || sync.status !== 'error') {
      els.banner.hidden = true;
      return;
    }
    const cached = hasCachedData();
    els.banner.hidden = false;
    els.banner.classList.toggle('is-offline', cached);
    els.bannerTitle.textContent = cached ? '未能连接 FnCal，正在显示上次同步的内容' : '无法连接 FnCal';
    els.bannerDetail.textContent = sync.error || '请检查服务器地址、账号或网络。';
    els.bannerDetail.title = sync.error || '';
  }

  function renderFirstRun() {
    els.firstRun.hidden = Boolean(app.state.configured);
  }

  function renderSyncStatus() {
    const sync = app.state.sync || {};
    const status = sync.status || 'idle';
    const configured = Boolean(app.state.configured);
    const outbox = app.state.outbox || {};
    const pending = Math.max(0, Number(outbox.pending) || 0);
    const uploading = pending > 0 && Boolean(outbox.syncing);
    const lastOutboxSuccess = Number(outbox.lastSuccessAt) || 0;
    const outboxNewerThanRefresh = lastOutboxSuccess > 0 && lastOutboxSuccess > (Number(sync.lastSyncAt) || 0);
    let dotState = status;
    if (pending > 0) dotState = uploading ? 'syncing' : 'pending';
    else if (status === 'syncing') dotState = 'syncing';
    else if (status === 'error' && outboxNewerThanRefresh) dotState = 'ok';
    els.syncDot.className = `sync-dot is-${dotState}`;
    let text = '准备就绪';
    if (!configured) text = '尚未连接 FnCal';
    else if (uploading) text = `本地已保存，正在同步 ${pending} 项…`;
    else if (pending > 0) text = status === 'syncing' ? `正在同步… · 待上传 ${pending} 项` : `本地已保存 · 待同步 ${pending} 项`;
    else if (outboxNewerThanRefresh && status === 'error') text = `本地修改已同步 · ${formatSyncTime(lastOutboxSuccess)}`;
    else if (status === 'syncing') text = hasCachedData() ? '正在同步…' : '正在连接 FnCal…';
    else if (status === 'error') text = '同步失败 · 显示本地缓存';
    else if (status === 'ok') {
      // Background task uploads do not replace the cached full snapshot (and
      // must not trigger one). Still show that newer write-back as the latest
      // successful sync instead of leaving the timestamp at the last refresh.
      const latestAt = Math.max(Number(sync.lastSyncAt) || 0, lastOutboxSuccess);
      text = latestAt ? `已同步 · ${formatSyncTime(latestAt)}` : '已同步';
    }
    else if (sync.lastSyncAt) text = `缓存数据 · ${formatSyncTime(sync.lastSyncAt)}`;
    else if (configured) text = '等待同步';
    els.syncText.textContent = text;
    const detail = pending > 0 && outbox.lastError ? outbox.lastError : sync.error;
    els.syncStatus.title = detail ? `${text}：${detail}` : text;
  }

  function visibleChipCount(cellHeight, total) {
    // Keep these geometry values in sync with the compact v0.7 skin in
    // styles.css: 22px date header, 21px pills, 2px gaps, 16px more button.
    const padTop = 2, padBottom = 3, headH = 22, headGap = 4, chipH = 21, gap = 2, moreH = 16;
    const avail = cellHeight - padTop - padBottom - headH - headGap;
    const full = Math.max(0, Math.floor((avail + gap) / (chipH + gap)));
    if (total <= full) return total;
    const withMore = Math.floor((avail - moreH) / (chipH + gap));
    return Math.max(0, Math.min(total - 1, withMore));
  }

  function makeTaskChip(item, color) {
    const palette = taskPalette(color);
    const chip = createEl('button', 'chip chip--task');
    chip.type = 'button';
    chip.dataset.itemId = String(item.id || '');
    chip.style.setProperty('--accent', palette.accent);
    chip.style.setProperty('--task-bg', palette.bg);
    chip.style.setProperty('--task-fg', palette.fg);
    if (item.completed) chip.classList.add('chip--done');
    const box = createEl('span', `task-box${item.completed ? ' task-box--done' : ''}`);
    if (item.completed) {
      // Pastel calendar colors need a dark tick; saturated colors keep white.
      box.appendChild(checkSvg(contrastRatio(palette.accent, '#ffffff') >= 4.5 ? '#ffffff' : '#172033'));
    }
    const title = createEl('span', 'chip-title', item.title || '（无标题）');
    chip.append(box, title);
    const calLabel = itemCalendarLabel(item);
    chip.title = `${item.title || '（无标题）'} · ${calLabel} · ${item.completed ? '已完成' : '待办'}`;
    chip.setAttribute('aria-label', `${item.title || '无标题'}，任务，${item.completed ? '已完成' : '待办'}，${calLabel}`);
    return chip;
  }

  function makeEventChip(item, color) {
    const accent = eventFill(color);
    const palette = taskPalette(accent);
    const chip = createEl('button', 'chip chip--event');
    chip.type = 'button';
    chip.dataset.itemId = String(item.id || '');
    chip.style.setProperty('--accent', palette.accent);
    chip.style.setProperty('--chip-bg', palette.bg);
    chip.style.setProperty('--chip-fg', palette.fg);
    const mark = createEl('span', 'event-mark');
    const title = createEl('span', 'chip-title', item.title || '（无标题）');
    chip.append(mark, title);
    const calLabel = itemCalendarLabel(item);
    chip.title = `${item.title || '（无标题）'} · ${calLabel} · ${item.allDay ? '全天' : '日程'}`;
    chip.setAttribute('aria-label', `${item.title || '无标题'}，日程，${calLabel}`);
    return chip;
  }

  function captureRects(container, selector) {
    const map = new Map();
    if (!container) return map;
    for (const node of container.querySelectorAll(selector)) {
      const id = node.dataset.itemId;
      if (id) map.set(id, node.getBoundingClientRect());
    }
    return map;
  }

  // FLIP: invert the new layout back to each item's previous position, then
  // release it with an eased transform. Layout itself has already settled, so
  // the moved tasks/rows never block clicks and the animation stays on the
  // compositor.
  function animateLayoutShift(container, oldRects, selector) {
    if (!container || !oldRects || !oldRects.size || !container.animate) return;
    const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) return;
    for (const node of container.querySelectorAll(selector)) {
      const id = node.dataset.itemId;
      if (id) {
        const before = oldRects.get(id);
        if (!before) continue;
        const after = node.getBoundingClientRect();
        const dx = before.left - after.left;
        const dy = before.top - after.top;
        if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
        if (node.animate) {
          node.animate(
            [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0px, 0px)' }],
            { duration: Math.min(460, 260 + Math.sqrt(dx * dx + dy * dy) * 1.6), easing: 'cubic-bezier(0.2, 0.82, 0.2, 1)' },
          );
        }
      }
    }
  }

  function resolvedTheme(appearance) {
    const pref = appearance && appearance.theme;
    if (pref === 'light' || pref === 'dark') return pref;
    try {
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    } catch { return 'light'; }
  }

  function applyAppearance(appearanceOverride) {
    const appearance = appearanceOverride || (app.state && app.state.appearance) || { theme: 'system', opacity: 94, showWeek: true };
    const theme = resolvedTheme(appearance);
    const rawOpacity = Number(appearance.opacity);
    const opacity = Number.isFinite(rawOpacity) ? Math.max(70, Math.min(100, rawOpacity)) : 94;
    const root = document.documentElement;
    if (root.dataset.theme !== theme) root.dataset.theme = theme;
    root.dataset.themePreference = appearance.theme || 'system';
    // Week numbers are a preference, not a data change: toggling this only
    // switches the grid template and never reloads the calendar or network.
    root.dataset.showWeek = appearance.showWeek === false ? 'false' : 'true';
    // The persistent day pane is opt-in; hidden by default so the month grid
    // gets the full card width.
    root.dataset.showAgenda = appearance.showAgenda === true ? 'true' : 'false';
    root.style.setProperty('--ui-opacity', String(opacity / 100));
    root.style.setProperty('--ui-opacity-percent', `${opacity}%`);
    root.style.colorScheme = theme;
  }

  function clampGridScroll() {
    const wrap = els.gridWrap;
    if (!wrap) return;
    const max = Math.max(0, wrap.scrollHeight - wrap.clientHeight);
    if (!Number.isFinite(app.scrollTarget)) app.scrollTarget = wrap.scrollTop;
    app.scrollTarget = Math.max(0, Math.min(max, app.scrollTarget));
  }

  function stepGridScroll(now) {
    const wrap = els.gridWrap;
    const max = Math.max(0, wrap.scrollHeight - wrap.clientHeight);
    app.scrollTarget = Math.max(0, Math.min(max, app.scrollTarget));
    const dt = app.scrollFrameAt ? Math.min(40, Math.max(8, now - app.scrollFrameAt)) : 16.7;
    app.scrollFrameAt = now;
    const diff = app.scrollTarget - wrap.scrollTop;
    if (Math.abs(diff) <= 0.35) {
      wrap.scrollTop = app.scrollTarget;
      app.scrollAnim = null;
      app.scrollFrameAt = 0;
      return;
    }
    // Exponential easing gives trackpads and notched wheels the same silky
    // curve: no per-event jumping, no CSS scroll-behavior lag on wheel input.
    wrap.scrollTop += diff * (1 - Math.exp(-dt / 82));
    app.scrollAnim = requestAnimationFrame(stepGridScroll);
  }

  function handleGridWheel(event) {
    if (event.ctrlKey) return;
    // Wheel events from portalled popovers, dialogs or menus never reach here.
    // If an explicit inner scroller is added to the calendar later, leave its
    // own native scroll behaviour untouched.
    const innerScroller = event.target && event.target.closest
      ? event.target.closest('.agenda-list, .modal-scroll, .modal-scroll-body, textarea, select')
      : null;
    if (innerScroller && els.gridWrap.contains(innerScroller)) return;
    const wrap = els.gridWrap;
    const max = Math.max(0, wrap.scrollHeight - wrap.clientHeight);
    if (max <= 0) return;
    let dy = Number(event.deltaY) || 0;
    if (event.deltaMode === 1) dy *= 36;
    else if (event.deltaMode === 2) dy *= wrap.clientHeight;
    if (!dy) return;
    event.preventDefault();
    if (!app.scrollAnim) app.scrollTarget = wrap.scrollTop;
    const next = Math.max(0, Math.min(max, app.scrollTarget + dy * 0.92));
    if (Math.abs(next - app.scrollTarget) < 0.01) return;
    app.scrollTarget = next;
    if (!app.scrollAnim) {
      app.scrollFrameAt = 0;
      app.scrollAnim = requestAnimationFrame(stepGridScroll);
    }
  }

  function bindCalendarScroll() {
    if (app.scrollBound) return;
    app.scrollBound = true;
    els.gridWrap.addEventListener('wheel', handleGridWheel, { passive: false });
    els.gridWrap.addEventListener('scroll', () => {
      if (!app.scrollAnim) app.scrollTarget = els.gridWrap.scrollTop;
    }, { passive: true });
    window.addEventListener('resize', () => {
      if (app.scrollAnim) { cancelAnimationFrame(app.scrollAnim); app.scrollAnim = null; }
      app.scrollTarget = els.gridWrap.scrollTop;
      clampGridScroll();
    }, { passive: true });
  }

  function renderGrid() {
    if (!app.state) return;
    const ws = viewWeekStart();
    const gridStart = gridStartFor(app.view, ws);
    const rowCount = calendarRowCount(app.view, ws);
    const dayCount = rowCount * 7;
    els.grid.style.setProperty('--calendar-rows', String(rowCount));
    els.grid.style.setProperty('--calendar-min-height', `${rowCount * 62 + (rowCount - 1)}px`);
    const { buckets, byId, days } = buildBuckets(gridStart, dayCount);
    app.buckets = buckets;
    app.itemsById = byId;
    app.gridRows = rowCount;

    const today = new Date();
    const todayKey = dateKey(today);
    app.todayKey = todayKey;
    if (!app.selectedKey || !parseDateKey(app.selectedKey)) app.selectedKey = todayKey;
    const selectedKey = app.selectedKey;

    const gridHeight = els.grid.clientHeight || 560;
    const rowGap = Number.parseFloat(getComputedStyle(els.grid).rowGap) || 0;
    const cellHeight = (gridHeight - rowGap * (rowCount - 1)) / rowCount;

    const keys = days.map((d) => d.key);
    const firstOfMonthKey = dateKey(new Date(app.view.year, app.view.month, 1));
    const roving = app.focusKey && keys.includes(app.focusKey)
      ? app.focusKey
      : (keys.includes(todayKey) ? todayKey : firstOfMonthKey);
    app.focusKey = roving;

    const oldRects = captureRects(els.grid, '.chip[data-item-id]');
    const gridStartKey = dateKey(gridStart);
    const allowAnim = app.renderedGridStartKey === gridStartKey;
    const fragment = document.createDocumentFragment();
    app.dayAnchors = new Map();

    for (let dayIndex = 0; dayIndex < days.length; dayIndex += 1) {
      const day = days[dayIndex];
      let weekCell = null;
      if (dayIndex % 7 === 0) {
        const wk = isoWeekInfo(weekMondayInRow(day.date, ws));
        weekCell = createEl('span', 'week-num', `W${pad2(wk.week)}`);
        weekCell.setAttribute('role', 'rowheader');
        weekCell.dataset.week = String(wk.week);
        weekCell.dataset.weekYear = String(wk.weekYear);
        weekCell.title = `ISO 周次：${wk.weekYear} 年第 ${wk.week} 周（周一至周日）`;
        weekCell.setAttribute('aria-label', `第 ${wk.week} 周，ISO 周次`);
      }
      const { date, key, dayStartMs } = day;
      const items = buckets.get(key) || [];
      const outside = date.getMonth() !== app.view.month;
      const isToday = key === todayKey;
      const weekday = date.getDay();
      const weekend = weekday === 0 || weekday === 6;
      const lunar = lunarCell(date);

      const cell = createEl('div', 'day');
      cell.setAttribute('role', 'gridcell');
      cell.dataset.date = key;
      cell.setAttribute('aria-label', `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${dirName(weekday)}，${lunar.text || '农历'}，${items.length} 项`);
      if (outside) cell.classList.add('day--outside');
      if (isToday) cell.classList.add('day--today');
      if (weekend) cell.classList.add('day--weekend');
      if (key === selectedKey) {
        cell.classList.add('day--selected');
        cell.setAttribute('aria-selected', 'true');
      }
      if (key < todayKey) cell.classList.add('day--past');

      const head = createEl('div', 'day-head');
      const monthStart = date.getDate() === 1;
      const dateLabel = monthStart ? `${date.getMonth() + 1}月1日` : String(date.getDate());
      const dateBtn = createEl('button', `date-btn${monthStart ? ' date-btn--month-start' : ''}`, dateLabel);
      dateBtn.type = 'button';
      dateBtn.tabIndex = key === roving ? 0 : -1;
      dateBtn.dataset.date = key;
      dateBtn.title = `查看 ${date.getMonth() + 1}月${date.getDate()}日 的事项`;
      dateBtn.setAttribute('aria-label', `${date.getMonth() + 1}月${date.getDate()}日 ${dirName(weekday)}，${items.length} 项`);
      const lunarSpan = createEl('span', `lunar ${lunar.cls}`.trim(), lunar.text);
      lunarSpan.title = lunarFullText(date);
      head.append(dateBtn, lunarSpan);
      if (weekCell) head.appendChild(weekCell);

      const itemsBox = createEl('div', 'cell-items');
      const total = items.length;
      let dotCount = 0;
      const dots = createEl('div', 'cell-dots');
      if (total > 0) {
        dotCount = Math.min(4, total);
        for (let i = 0; i < dotCount; i += 1) {
          const dotItem = items[i];
          const dot = createEl('span', `cell-dot${dotItem.kind === 'task' && dotItem.completed ? ' is-done' : ''}`);
          dot.style.background = taskPalette(itemColor(dotItem)).accent;
          dots.appendChild(dot);
        }
      }
      const showCount = visibleChipCount(cellHeight, total);
      if (showCount === 0 && total > 0) {
        // Extremely short layout: keep the day usable via a compact "+N" button.
        itemsBox.appendChild(createEl('span', 'chip-sr-only'));
      }
      for (let i = 0; i < showCount; i += 1) {
        const item = items[i];
        const color = itemColor(item);
        const chip = item.kind === 'task' ? makeTaskChip(item, color) : makeEventChip(item, color);
        itemsBox.appendChild(chip);
      }
      const remaining = total - showCount;
      if (remaining > 0) {
        const more = createEl('button', 'more-btn', `+${remaining}`);
        more.type = 'button';
        more.dataset.moreDate = key;
        more.title = `还有 ${remaining} 项，点击查看当日全部`;
        more.setAttribute('aria-label', `还有 ${remaining} 项，查看 ${date.getMonth() + 1}月${date.getDate()}日 全部事项`);
        itemsBox.appendChild(more);
      }

      cell.append(head, itemsBox, dots);
      fragment.appendChild(cell);
    }

    els.grid.replaceChildren(fragment);
    app.renderedGridStartKey = gridStartKey;
    clampGridScroll();
    if (allowAnim) animateLayoutShift(els.grid, oldRects, '.chip[data-item-id]');
  }

  /* ------------------------------------------------------------------ */
  /* State updates and sync                                              */
  /* ------------------------------------------------------------------ */

  function applyState(next) {
    if (!next) return;
    // Never replace the chip under the pointer mid-gesture (a background
    // retry can finish while the user is still dragging). The freshest state
    // is applied as soon as the gesture is cancelled or completed.
    if (app.drag) { app.deferredState = next; return; }
    app.state = next;
    app.lastTodayKey = app.todayKey || dateKey(new Date());
    render();
    if (app.modal && app.modal.open) refreshModalSavedState();
    // A full snapshot can arrive just after a local month switch. If its
    // expanded `items` range no longer covers the visible month, expand the
    // already-cached resources locally (never a network sync).
    if (next.configured && !stateCoversCurrentView(next) && api && typeof api.viewRange === 'function') {
      refreshLocalView();
    }
  }

  function stateCoversCurrentView(state) {
    if (!state || !state.range) return false;
    const needed = getViewRange();
    return Number(state.range.startMs) <= needed.startMs && Number(state.range.endMs) >= needed.endMs;
  }

  async function refreshLocalView() {
    if (!app.state || !app.state.configured || !api || typeof api.viewRange !== 'function') return;
    app.viewRequestSeq = (app.viewRequestSeq || 0) + 1;
    const seq = app.viewRequestSeq;
    const wantedView = { ...app.view };
    try {
      // `calendar:view` is a local-only expansion of the startup CalDAV
      // snapshot. It performs no HTTP request and never changes sync status.
      const result = await api.viewRange(getViewRange());
      if (seq !== app.viewRequestSeq) return;
      if (app.view.year !== wantedView.year || app.view.month !== wantedView.month) return;
      if (result && result.ok && Array.isArray(result.items)) {
        app.state = { ...app.state, items: result.items, range: result.range };
        render();
      }
    } catch { /* keep the previous local render */ }
  }

  async function syncCurrentView(reason) {
    if (!api || !app.state || !app.state.configured) return;
    const range = getViewRange();
    try {
      const next = await api.syncNow(range);
      if (next) applyState(next);
    } catch (err) {
      showToast(`同步请求失败：${err && err.message ? err.message : err}`);
    }
  }

  async function boot() {
    if (!api) {
      showToast('缺少桌面运行环境');
      return;
    }
    bindEvents();
    try {
      const initial = await api.getState();
      applyState(initial);
    } catch (err) {
      showToast(`启动失败：${err && err.message ? err.message : err}`);
      return;
    }
    // Startup full sync is initiated once by the main process. The renderer
    // never schedules automatic syncs here; F5 and the refresh button are the
    // only paths that call syncCurrentView after launch.
    setInterval(minuteTick, 15000);
  }

  function minuteTick() {
    if (!app.state) return;
    const now = new Date();
    const key = dateKey(now);
    const previous = app.lastTodayKey || key;
    if (key === previous) return;
    const followToday = app.view.year === new Date(previous + 'T12:00:00').getFullYear()
      && app.view.month === new Date(previous + 'T12:00:00').getMonth();
    const followSelected = app.selectedKey === previous;
    app.lastTodayKey = key;
    app.todayKey = key;
    if (followSelected) app.selectedKey = key;
    if (followToday) {
      app.view = { year: now.getFullYear(), month: now.getMonth() };
      if (followSelected) app.focusKey = key;
      closeTransient();
      render();
      refreshLocalView();
    } else {
      render();
    }
  }

  /* ------------------------------------------------------------------ */
  /* View navigation                                                     */
  /* ------------------------------------------------------------------ */

  async function setViewToDate(date, { close = true } = {}) {
    if (!date) return;
    const key = dateKey(date);
    if (key !== app.selectedKey) app.quickAddDraft = '';
    if (close) closeTransient();
    app.view = { year: date.getFullYear(), month: date.getMonth() };
    app.focusKey = key;
    app.selectedKey = key;
    const seq = (app.viewRequestSeq || 0) + 1;
    app.viewRequestSeq = seq;
    if (app.state && app.state.configured && api && typeof api.viewRange === 'function') {
      // No network and no spinner: expand the local snapshot for the target
      // month, then paint once so external events never flash in afterwards.
      try {
        const result = await api.viewRange(getViewRange());
        if (seq !== app.viewRequestSeq) return;
        if (result && result.ok && Array.isArray(result.items)) {
          app.state = { ...app.state, items: result.items, range: result.range };
        }
      } catch { /* local paint still proceeds with cached items */ }
    } else if (seq !== app.viewRequestSeq) return;
    render();
  }

  function shiftMonth(delta) {
    const d = new Date(app.view.year, app.view.month + delta, 1);
    if (d.getFullYear() < 1901 || d.getFullYear() > 2099) return;
    setViewToDate(d);
  }

  function goToday() {
    const now = new Date();
    setViewToDate(now);
  }

  /* ------------------------------------------------------------------ */
  /* Popovers                                                            */
  /* ------------------------------------------------------------------ */

  function closePopover(restoreFocus = false) {
    const had = els.popoverRoot.childElementCount > 0;
    els.popoverRoot.replaceChildren();
    const trigger = app.popoverTrigger;
    const dayKey = app.popoverDateKey;
    app.popoverTrigger = null;
    app.popoverDateKey = null;
    if (!restoreFocus || !had) return;
    // Re-renders rebuild the grid, so the original trigger button is usually
    // detached by the time the popover closes; fall back to the same day's
    // cell in the live grid so keyboard focus stays on the calendar.
    let target = trigger && trigger.isConnected ? trigger : null;
    if (!target && dayKey && els.grid) {
      const cell = els.grid.querySelector(`.day[data-date="${dayKey}"]`);
      target = cell ? (cell.querySelector('.date-btn') || cell) : null;
    }
    if (target) {
      try { target.focus({ preventScroll: true }); } catch { /* ignore */ }
    }
  }

  function closeContext() { els.contextRoot.replaceChildren(); }

  function setMoreMenuOpen(open) {
    if (!els.moreMenu) return;
    const next = Boolean(open);
    els.moreMenu.hidden = !next;
    if (els.moreBtn) els.moreBtn.setAttribute('aria-expanded', String(next));
    document.documentElement.dataset.moreOpen = next ? 'true' : 'false';
  }

  function closeMoreMenu(restoreFocus = false) {
    if (!els.moreMenu || els.moreMenu.hidden) return;
    setMoreMenuOpen(false);
    if (els.moreBtn && restoreFocus) {
      try { els.moreBtn.focus({ preventScroll: true }); } catch { /* ignore */ }
    }
  }

  function closeTransient() {
    closeMoreMenu(false);
    closeContext();
    closePopover(false);
  }

  function positionFloating(node, anchorRect) {
    const rect = node.getBoundingClientRect();
    const margin = 8;
    let left = anchorRect ? anchorRect.left + anchorRect.width / 2 - rect.width / 2 : window.innerWidth / 2 - rect.width / 2;
    let top = anchorRect ? anchorRect.bottom + 7 : 68;
    left = Math.max(margin, Math.min(left, window.innerWidth - rect.width - margin));
    if (top + rect.height > window.innerHeight - margin) {
      top = anchorRect ? anchorRect.top - rect.height - 7 : window.innerHeight - rect.height - margin;
    }
    top = Math.max(margin, Math.min(top, window.innerHeight - rect.height - margin));
    node.style.left = `${Math.round(left)}px`;
    node.style.top = `${Math.round(top)}px`;
  }

  function showPopover(node, anchorRect, trigger) {
    closeContext();
    els.popoverRoot.replaceChildren(node);
    app.popoverTrigger = trigger || document.activeElement || null;
    node.setAttribute('tabindex', '-1');
    positionFloating(node, anchorRect);
    try { node.focus({ preventScroll: true }); } catch { /* ignore */ }
  }

  /* ------------------------------------------------------------------ */
  /* Selected day + persistent day-list pane                             */
  /* ------------------------------------------------------------------ */

  function selectedDate() {
    return parseDateKey(app.selectedKey) || new Date();
  }

  function taskCalendars() {
    const calendars = app.state && Array.isArray(app.state.calendars) ? app.state.calendars : [];
    return calendars.filter((cal) => !Array.isArray(cal.components)
      || cal.components.length === 0 || cal.components.includes('VTODO'));
  }

  function defaultTaskCalendar() {
    return taskCalendars().find((cal) => calendarAccess(cal).canCreate) || null;
  }

  function agendaVisible() {
    const appearance = app.state && app.state.appearance;
    return Boolean(appearance && appearance.showAgenda === true);
  }

  function dayPopoverNode() {
    return els.popoverRoot ? els.popoverRoot.querySelector('.popover--day') : null;
  }

  async function selectDate(date, { navigate = true, openDay = !agendaVisible() } = {}) {
    if (!date || Number.isNaN(date.getTime())) return;
    const key = dateKey(date);
    if (key !== app.selectedKey) app.quickAddDraft = '';
    app.selectedKey = key;
    app.focusKey = key;
    closeTransient();
    const sameView = date.getFullYear() === app.view.year && date.getMonth() === app.view.month;
    if (!sameView && navigate) {
      await setViewToDate(date);
      if (openDay && app.selectedKey === key) openDayPopover(date);
      return;
    }
    renderGrid();
    renderAgendaPanel();
    if (openDay) openDayPopover(date);
  }

  function makeAgendaItem(item, dayKey) {
    const color = itemColor(item);
    const palette = taskPalette(color);
    const isTask = item.kind === 'task';
    const row = createEl('div', `agenda-item ${isTask ? 'agenda-item--task' : 'agenda-item--event'}${item.completed ? ' is-done' : ''}`);
    row.setAttribute('role', 'button');
    row.tabIndex = 0;
    row.dataset.itemId = String(item.id || '');
    row.style.setProperty('--accent', palette.accent);
    row.setAttribute('aria-label', `${item.title || '无标题'}，${itemKindLabel(item)}${isTask ? (item.completed ? '，已完成' : '，待办') : ''}`);
    let lead;
    if (isTask) {
      const check = createEl('button', 'agenda-item-check');
      check.type = 'button';
      check.dataset.itemId = String(item.id || '');
      check.dataset.date = dayKey;
      const completeRestriction = itemActionRestriction(item, item.recurrenceRule ? 'completeRecurring' : 'edit');
      check.title = completeRestriction || (item.completed ? '恢复为未完成' : '标记为已完成');
      check.disabled = Boolean(completeRestriction);
      check.setAttribute('aria-label', completeRestriction || (item.completed ? `恢复任务“${item.title || '无标题'}”为未完成` : `完成任务“${item.title || '无标题'}”`));
      check.setAttribute('aria-pressed', String(Boolean(item.completed)));
      const ring = createEl('span', `agenda-ring${item.completed ? ' is-done' : ''}`);
      ring.style.borderColor = palette.accent;
      if (item.completed) {
        ring.style.backgroundColor = palette.accent;
        ring.appendChild(checkSvg(contrastRatio(palette.accent, '#ffffff') >= 4.5 ? '#ffffff' : '#172033'));
      }
      check.appendChild(ring);
      lead = check;
    } else {
      const dot = createEl('span', 'agenda-event-dot');
      dot.style.background = palette.accent;
      lead = dot;
    }
    const copy = createEl('span', 'agenda-item-copy');
    copy.append(
      createEl('span', 'agenda-item-title', item.title || '（无标题）'),
      createEl('span', 'agenda-item-sub', itemCompactSub(item)),
    );
    row.append(lead, copy);
    return row;
  }

  async function quickAddTask(date, form) {
    if (!form) return;
    const input = form.querySelector('.quick-add-input');
    const button = form.querySelector('.quick-add-btn');
    if (!input || !button || button.disabled || app.quickAddPending) return;
    const submitted = input.value;
    const title = submitted.replace(/\s+/g, ' ').trim();
    if (!title) { input.focus(); return; }
    if (!app.state || !app.state.configured) { openSettingsModal(); return; }
    const cal = defaultTaskCalendar();
    if (!cal) {
      showToast('没有可新建任务的任务列表：只读日历或共享日历不能新建任务');
      return;
    }
    const container = form.closest('.agenda-panel');
    const liveContainer = () => (container && container.isConnected ? container : null);
    const currentContainer = () => liveContainer() || (agendaVisible() ? els.agendaPanel : dayPopoverNode());
    app.quickAddPending = true;
    button.disabled = true;
    input.disabled = true;
    const result = await sendMutation({
      action: 'create', kind: 'task', title, notes: '', calendarId: String(cal.id),
      dueDate: dateKey(date), allDay: true, recurrence: null, color: null,
    });
    app.quickAddPending = false;
    const host = currentContainer();
    if (result && result.ok) {
      const typedSince = Boolean(app.quickAddDraft) && app.quickAddDraft !== submitted;
      if (!typedSince) app.quickAddDraft = '';
      showToast(result.message || '任务已新建', 1700);
      const next = host ? host.querySelector('.quick-add-input') : null;
      const nextButton = host ? host.querySelector('.quick-add-btn') : null;
      if (nextButton) nextButton.disabled = false;
      if (next) {
        next.disabled = false;
        if (!typedSince && (next.value === submitted || next.value === title)) next.value = '';
        try { next.focus({ preventScroll: true }); } catch { /* ignore */ }
      }
    } else {
      const nextInput = host ? host.querySelector('.quick-add-input') : null;
      const nextButton = host ? host.querySelector('.quick-add-btn') : null;
      if (nextInput) { nextInput.disabled = false; try { nextInput.focus({ preventScroll: true }); } catch { /* ignore */ } }
      if (nextButton) nextButton.disabled = false;
      showToast(result && result.error ? result.error : '新建任务失败');
    }
  }

  function renderAgendaPanel() {
    if (!els.agendaPanel || !app.state) return;
    if (!agendaVisible()) {
      if (els.agendaPanel.childElementCount) els.agendaPanel.replaceChildren();
      return;
    }
    renderAgendaInto(els.agendaPanel, selectedDate());
  }

  function openDayPopover(date) {
    if (!date || Number.isNaN(date.getTime()) || agendaVisible()) return;
    const key = dateKey(date);
    const anchorCell = els.grid ? els.grid.querySelector(`.day[data-date="${key}"]`) : null;
    if (!anchorCell) return;
    app.popoverDateKey = key;
    const anchorRect = anchorCell.getBoundingClientRect();
    let node = dayPopoverNode();
    if (node && node.dataset.date !== key) {
      closePopover(false);
      node = null;
    }
    const existing = Boolean(node);
    if (!node) {
      node = createEl('div', 'popover popover--day');
      node.setAttribute('role', 'dialog');
      node.setAttribute('aria-label', `${date.getMonth() + 1}月${date.getDate()}日 事项`);
      node.dataset.date = key;
    }
    const body = createEl('div', 'agenda-panel');
    node.replaceChildren(body);
    renderAgendaInto(body, date, { popover: true });
    if (existing) {
      positionFloating(node, anchorRect);
      if (!node.contains(document.activeElement)) {
        try { node.focus({ preventScroll: true }); } catch { /* ignore */ }
      }
      return;
    }
    showPopover(node, anchorRect, anchorCell.querySelector('.date-btn') || anchorCell);
  }

  function refreshDayPopover() {
    const node = dayPopoverNode();
    if (!node) return;
    if (agendaVisible()) { closePopover(false); return; }
    const date = parseDateKey(node.dataset.date);
    const body = node.querySelector('.agenda-panel');
    const anchorCell = date && els.grid ? els.grid.querySelector(`.day[data-date="${node.dataset.date}"]`) : null;
    if (!date || !body || !anchorCell) { closePopover(false); return; }
    renderAgendaInto(body, date, { popover: true });
    // Content growth/shrink and grid reflow (banner, list resize) move the
    // anchor or the panel height, so recompute below/above placement here.
    positionFloating(node, anchorCell.getBoundingClientRect());
  }

  function renderAgendaInto(container, date, { popover = false } = {}) {
    if (!container || !app.state) return;
    const key = dateKey(date);
    const items = itemsForDate(date);
    const todayKey = app.todayKey || dateKey(new Date());
    const isToday = key === todayKey;
    const configured = Boolean(app.state.configured);
    const oldRects = popover ? new Map() : captureRects(container, '.agenda-item[data-item-id]');
    const previousList = container.querySelector('.agenda-panel-list');
    const previousScroll = previousList ? previousList.scrollTop : 0;
    const activeEl = document.activeElement;
    const quickWasFocused = Boolean(activeEl && activeEl.classList
      && activeEl.classList.contains('quick-add-input') && container.contains(activeEl));
    const quickSelection = quickWasFocused && typeof activeEl.selectionStart === 'number'
      ? [activeEl.selectionStart, activeEl.selectionEnd] : null;
    const fragment = document.createDocumentFragment();

    const head = createEl('div', 'agenda-head');
    const copy = createEl('div', 'agenda-head-copy');
    const title = createEl('div', 'agenda-title');
    title.append(
      document.createTextNode(`${date.getMonth() + 1}月${date.getDate()}日`),
      createEl('span', 'agenda-weekday', dirName(date.getDay())),
    );
    if (isToday) title.appendChild(createEl('span', 'agenda-today-pill', '今天'));
    const lunar = lunarFullText(date);
    copy.append(title, createEl('div', 'agenda-sub', `${lunar ? `${lunar} · ` : ''}${items.length} 项`));
    const actions = createEl('div', 'agenda-head-actions');
    const anyWritable = hasWritableCalendar();
    const addBtn = createEl('button', 'agenda-add-btn');
    addBtn.type = 'button';
    addBtn.title = anyWritable ? '在这一天新建日程或任务' : '所有日历均为只读或共享日历，无法新建事项';
    addBtn.disabled = !anyWritable;
    addBtn.setAttribute('aria-label', '在这一天新建日程或任务');
    addBtn.appendChild(icon('plus'));
    addBtn.addEventListener('click', () => openEditorModal({ date }));
    actions.appendChild(addBtn);
    if (popover) {
      const closeBtn = createEl('button', 'agenda-add-btn agenda-close-btn');
      closeBtn.type = 'button';
      closeBtn.title = '关闭当日清单';
      closeBtn.setAttribute('aria-label', '关闭当日清单');
      closeBtn.appendChild(icon('close'));
      closeBtn.addEventListener('click', () => closePopover(true));
      actions.appendChild(closeBtn);
    }
    head.append(copy, actions);
    fragment.appendChild(head);

    if (configured) {
      const quickCal = defaultTaskCalendar();
      const form = createEl('form', 'quick-add');
      form.autocomplete = 'off';
      const input = createEl('input', 'quick-add-input');
      input.type = 'text';
      input.maxLength = 160;
      input.placeholder = quickCal ? '添加任务，回车保存' : '没有可新建任务的任务列表（只读/共享不可新建）';
      input.title = quickCal ? '' : '当前所有任务列表均为只读或共享日历，不能新建任务';
      input.value = app.quickAddDraft || '';
      input.disabled = Boolean(app.quickAddPending) || !quickCal;
      input.setAttribute('aria-label', `在 ${date.getMonth() + 1}月${date.getDate()}日 添加任务`);
      input.addEventListener('input', () => { app.quickAddDraft = input.value; });
      const submit = createEl('button', 'quick-add-btn', '添加');
      submit.type = 'submit';
      submit.disabled = Boolean(app.quickAddPending) || !quickCal;
      submit.title = input.title;
      form.append(input, submit);
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        quickAddTask(date, form);
      });
      fragment.appendChild(form);
    }

    const list = createEl('div', 'agenda-panel-list');
    if (items.length === 0) {
      const empty = createEl('div', 'agenda-empty');
      const emptySub = !configured
        ? '连接 FnCal 后显示日程与任务'
        : (anyWritable ? '在上方输入任务，或点击 + 新建日程' : '当前所有日历均为只读或共享日历，只能查看');
      empty.append(
        createEl('div', 'agenda-empty-title', '这一天没有安排'),
        createEl('div', 'agenda-empty-sub', emptySub),
      );
      list.appendChild(empty);
    } else {
      const openCount = items.filter((it) => !it.completed).length;
      const doneCount = items.length - openCount;
      let currentGroup = '';
      for (const item of items) {
        const group = item.completed ? 'done' : 'open';
        if (openCount > 0 && doneCount > 0 && group !== currentGroup) {
          currentGroup = group;
          list.appendChild(createEl('div', 'agenda-group-label', group === 'done' ? `已完成 · ${doneCount}` : `待办 · ${openCount}`));
        }
        list.appendChild(makeAgendaItem(item, key));
      }
    }
    fragment.appendChild(list);

    const foot = createEl('div', 'agenda-foot-links');
    const editLink = createEl('button', 'link-btn', '＋ 新建日程或任务');
    editLink.type = 'button';
    editLink.disabled = !anyWritable;
    editLink.title = anyWritable ? '在这一天新建日程或任务' : '所有日历均为只读或共享日历，无法新建事项';
    editLink.addEventListener('click', () => openEditorModal({ date }));
    foot.appendChild(editLink);
    const link = fncalDayLink(date);
    if (link) {
      const openBtn = createEl('button', 'link-btn', '在 FnCal 中打开');
      openBtn.type = 'button';
      openBtn.addEventListener('click', () => openExternalUrl(link));
      foot.appendChild(openBtn);
    }
    fragment.appendChild(foot);

    container.replaceChildren(fragment);
    if (quickWasFocused) {
      const nextInput = container.querySelector('.quick-add-input');
      if (nextInput) {
        try {
          nextInput.focus({ preventScroll: true });
          if (quickSelection && !nextInput.disabled) nextInput.setSelectionRange(quickSelection[0], quickSelection[1]);
        } catch { /* ignore */ }
      }
    }
    requestAnimationFrame(() => {
      const nextList = container.querySelector('.agenda-panel-list');
      if (nextList) nextList.scrollTop = previousScroll;
    });
    if (!popover && oldRects.size) animateLayoutShift(container, oldRects, '.agenda-item[data-item-id]');
  }

  async function toggleTaskComplete(itemId) {
    if (!itemId) return;
    const item = findItemById(itemId);
    if (item && item.kind !== 'task') return;
    if (item) {
      const restriction = itemActionRestriction(item, item.recurrenceRule ? 'completeRecurring' : 'edit');
      if (restriction) { showToast(restriction); return; }
    }
    // The completed row sinks below unfinished items through FLIP as soon as
    // the optimistic local state is applied by the main process.
    const result = await sendMutation({ action: 'complete', kind: 'task', itemId });
    if (result && result.ok) {
      const scope = agendaVisible() ? els.agendaPanel : dayPopoverNode();
      const target = scope ? scope.querySelector(`.agenda-item-check[data-item-id="${escapeSelectorValue(itemId)}"]`) : null;
      if (target) { try { target.focus({ preventScroll: true }); } catch { /* ignore */ } }
      showToast(result.message || '任务状态已更新', 1700);
    } else {
      showToast(result && result.error ? result.error : '更新任务失败');
    }
  }

  function metaRow(iconName, value) {
    const row = createEl('div', 'meta-row');
    row.append(icon(iconName), createEl('span', 'meta-value', value));
    return row;
  }

  function openItemPopover(itemId, anchorEl) {
    const item = findItemById(itemId);
    if (!item) return;
    const color = itemColor(item);
    const isTask = item.kind === 'task';
    const node = createEl('div', `popover popover--item${item.completed ? ' popover--done' : ''}`);
    node.setAttribute('role', 'dialog');
    node.setAttribute('aria-label', `${itemKindLabel(item)}详情`);

    const head = createEl('div', 'popover-head');
    const tag = createEl('span', 'popover-tag');
    tag.style.setProperty('--accent', isTask ? taskPalette(color).accent : eventFill(color));
    const calLabel = itemCalendarLabel(item);
    const kindLabel = itemKindLabel(item);
    const badgeParts = [calLabel, kindLabel];
    if (item.completed) badgeParts.push('已完成');
    tag.append(createEl('span', 'tag-dot'), createEl('span', '', badgeParts.join(' · ')));
    const closeBtn = createEl('button', 'icon-close');
    closeBtn.type = 'button';
    closeBtn.title = '关闭';
    closeBtn.setAttribute('aria-label', '关闭');
    closeBtn.appendChild(icon('close'));
    closeBtn.addEventListener('click', () => closePopover(true));
    head.append(tag, closeBtn);
    node.appendChild(head);

    node.appendChild(createEl('div', 'popover-title', item.title || '（无标题）'));

    const meta = createEl('div', 'popover-meta');
    const itemCal = calendarById(item.calendarId);
    const access = calendarAccess(itemCal);
    if (itemCal && (access.shared || access.permission === 'read-only')) {
      meta.appendChild(metaRow('users', calendarOwnershipText(itemCal)));
    }
    const timeText = itemTimeText(item);
    if (timeText) meta.appendChild(metaRow('clock', timeText));
    if (item.location) meta.appendChild(metaRow('location', String(item.location)));
    if (item.categories) {
      const categories = Array.isArray(item.categories) ? item.categories.join('、') : String(item.categories);
      if (categories) meta.appendChild(metaRow('list', `分类：${categories}`));
    }
    if (meta.childElementCount > 0) node.appendChild(meta);

    if (item.notes) node.appendChild(createEl('div', 'popover-notes', String(item.notes)));

    const canEditAction = !itemActionRestriction(item, 'edit');
    const canDeleteAction = !itemActionRestriction(item, 'delete');
    const completeRestriction = isTask ? itemActionRestriction(item, item.recurrenceRule ? 'completeRecurring' : 'edit') : '';
    const actions = createEl('div', 'item-actions');
    if (canEditAction) {
      const editBtn = createEl('button', 'action-btn');
      editBtn.type = 'button';
      editBtn.dataset.action = 'edit';
      editBtn.append(icon('edit'), createEl('span', '', '编辑'));
      editBtn.addEventListener('click', () => {
        closePopover(false);
        openEditorModal({ item });
      });
      actions.appendChild(editBtn);
    }
    if (isTask && canEditAction && !completeRestriction) {
      const doneBtn = createEl('button', 'action-btn');
      doneBtn.type = 'button';
      doneBtn.dataset.action = 'complete';
      doneBtn.append(icon('check'), createEl('span', '', item.completed ? '恢复待办' : '标记完成'));
      doneBtn.addEventListener('click', async () => {
        if (doneBtn.disabled) return;
        doneBtn.disabled = true;
        const result = await sendMutation({ action: 'complete', kind: 'task', itemId: item.id });
        if (result && result.ok) {
          closePopover(false);
          showToast(result.message || '任务状态已更新');
        } else {
          doneBtn.disabled = false;
          showToast(result && result.error ? result.error : '更新任务失败');
        }
      });
      actions.appendChild(doneBtn);
    }
    if (canDeleteAction) {
      const deleteBtn = createEl('button', 'action-btn action-btn--danger');
      deleteBtn.type = 'button';
      deleteBtn.dataset.action = 'delete';
      deleteBtn.append(icon('trash'), createEl('span', '', '删除'));
      deleteBtn.addEventListener('click', () => {
        closePopover(false);
        openDeleteModal(item);
      });
      actions.appendChild(deleteBtn);
    }
    if (actions.childElementCount > 0) node.appendChild(actions);

    const foot = createEl('div', 'popover-foot');
    let footNote = item.recurringInstance ? '重复事项 · 仅修改或删除本次' : '写入 FnCal CalDAV';
    if (itemCal && access.shared) {
      const owner = calendarOwnerName(itemCal) || '未知发起人';
      footNote = access.canEdit
        ? `共享日历 · 发起人：${owner} · 可修改已有事项，不能新建/删除/改重复规则`
        : `只读共享日历 · 发起人：${owner} · 仅可查看`;
    } else if (itemCal && !access.canEdit) {
      footNote = '只读日历 · 仅可查看';
    } else if (itemCal && !access.canDelete) {
      footNote = '仅可修改已有事项 · 不能删除';
    } else if (itemCal && !access.canChangeRecurrence && isTask && item.recurrenceRule) {
      footNote = '可修改已有事项 · 不能改重复规则';
    }
    foot.appendChild(createEl('span', 'readonly-note', footNote));
    let dateForLink = null;
    if (item.startDate) dateForLink = parseDateKey(item.startDate);
    if (!dateForLink && Number.isFinite(Number(item.startMs))) dateForLink = new Date(Number(item.startMs));
    if (isTask && !item.allDay && Number.isFinite(Number(item.startMs))) dateForLink = new Date(Number(item.startMs));
    if (dateForLink) {
      const link = fncalDayLink(dateForLink);
      if (link) {
        const openBtn = createEl('button', 'link-btn', '在 FnCal 中打开');
        openBtn.type = 'button';
        openBtn.addEventListener('click', () => openExternalUrl(link));
        foot.appendChild(openBtn);
      }
    }
    node.appendChild(foot);
    showPopover(node, anchorEl ? anchorEl.getBoundingClientRect() : null, anchorEl || document.activeElement);
  }

  function openContextMenu(date, x, y) {
    closeTransient();
    const key = dateKey(date);
    const items = itemsForDate(date);
    const node = createEl('div', 'context-menu');
    node.setAttribute('role', 'menu');
    node.setAttribute('aria-label', `${date.getMonth() + 1}月${date.getDate()}日 操作`);
    node.appendChild(createEl('div', 'ctx-label', `${date.getMonth() + 1}月${date.getDate()}日 · ${items.length} 项`));

    const addItem = createEl('button', 'ctx-item');
    addItem.type = 'button';
    addItem.setAttribute('role', 'menuitem');
    addItem.dataset.action = 'new';
    const anyWritable = hasWritableCalendar();
    addItem.disabled = !anyWritable;
    addItem.title = anyWritable ? '新建日程或任务' : '所有日历均为只读或共享日历，无法新建事项';
    addItem.append(icon('plus'), createEl('span', '', '新建日程或任务'));
    addItem.addEventListener('click', () => {
      closeContext();
      openEditorModal({ date });
    });
    node.appendChild(addItem);
    node.appendChild(createEl('div', 'ctx-sep'));

    const viewItem = createEl('button', 'ctx-item');
    viewItem.type = 'button';
    viewItem.setAttribute('role', 'menuitem');
    viewItem.append(icon('calendar'), createEl('span', '', '查看当日事项'));
    viewItem.addEventListener('click', () => {
      closeContext();
      selectDate(date);
    });
    node.appendChild(viewItem);

    const syncItem = createEl('button', 'ctx-item');
    syncItem.type = 'button';
    syncItem.setAttribute('role', 'menuitem');
    syncItem.append(icon('refresh'), createEl('span', '', '立即同步'));
    syncItem.addEventListener('click', () => {
      closeContext();
      if (!app.state || !app.state.configured) openSettingsModal();
      else syncCurrentView('context');
    });
    node.appendChild(syncItem);

    const link = fncalDayLink(date);
    if (link) {
      const sep = createEl('div', 'ctx-sep');
      node.appendChild(sep);
      const openFn = createEl('button', 'ctx-item');
      openFn.type = 'button';
      openFn.setAttribute('role', 'menuitem');
      openFn.append(icon('external'), createEl('span', '', '在 FnCal 中打开这一天'));
      openFn.addEventListener('click', () => { closeContext(); openExternalUrl(link); });
      node.appendChild(openFn);
    }

    els.contextRoot.replaceChildren(node);
    const rect = node.getBoundingClientRect();
    const margin = 8;
    let left = Math.max(margin, Math.min(x, window.innerWidth - rect.width - margin));
    let top = Math.max(margin, Math.min(y, window.innerHeight - rect.height - margin));
    node.style.left = `${Math.round(left)}px`;
    node.style.top = `${Math.round(top)}px`;
    try { node.querySelector('.ctx-item').focus({ preventScroll: true }); } catch { /* ignore */ }
  }

  /* ------------------------------------------------------------------ */
  /* Item editor / write-back                                            */
  /* ------------------------------------------------------------------ */

  const ITEM_COLORS = [
    ['#3171e0', '蓝色'], ['#5b5ef4', '靛蓝'], ['#9355dc', '紫色'],
    ['#d52f85', '粉色'], ['#d73b3c', '红色'], ['#f59e0b', '橙色'],
    ['#088657', '绿色'], ['#078477', '青色'], ['#6b7280', '石墨'],
  ];

  function hhmmFromMs(ms) {
    const d = new Date(Number(ms));
    if (!Number.isFinite(Number(ms)) || Number.isNaN(d.getTime())) return '';
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  async function sendMutation(payload) {
    if (!api || typeof api.mutate !== 'function') {
      return { ok: false, error: '当前版本不支持写回 FnCal。' };
    }
    let result;
    try {
      result = await api.mutate(payload);
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : `写入 FnCal 失败：${String(err)}` };
    }
    if (result && result.state) applyState(result.state);
    if (!result || typeof result !== 'object') return { ok: false, error: 'FnCal 没有返回操作结果，请稍后重试。' };
    return result;
  }

  function populateCalendarSelect(select, kind, preferredId, { forCreate = false } = {}) {
    const component = kind === 'task' ? 'VTODO' : 'VEVENT';
    const allCalendars = app.state.calendars || [];
    const calendars = allCalendars.filter((cal) => (!Array.isArray(cal.components)
      || cal.components.length === 0 || cal.components.includes(component))
      && (!forCreate || calendarAccess(cal).canCreate));
    select.replaceChildren();
    if (calendars.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = forCreate
        ? (kind === 'task' ? '没有可新建任务的可写列表' : '没有可新建日程的可写日历')
        : (kind === 'task' ? '没有可用的任务列表' : '没有可用的日历');
      select.appendChild(opt);
      return;
    }
    for (const cal of calendars) {
      const opt = document.createElement('option');
      opt.value = String(cal.id);
      opt.textContent = calendarIdentityLabel(cal, allCalendars);
      select.appendChild(opt);
    }
    if (preferredId && calendars.some((cal) => String(cal.id) === String(preferredId))) {
      select.value = String(preferredId);
    } else {
      select.selectedIndex = 0;
    }
  }

  function openEditorModal({ item = null, date = null } = {}) {
    if (!app.state || !app.state.configured) {
      openSettingsModal();
      return;
    }
    if (app.modal && app.modal.open) return;
    if (!item && !hasWritableCalendar()) {
      showToast('没有可新建事项的可写日历：只读日历或共享日历不能新建事项。');
      return;
    }
    if (item) {
      const restriction = itemActionRestriction(item, 'edit');
      if (restriction) {
        showToast(restriction);
        return;
      }
    }
    closeTransient();
    const creating = !item;
    const editingCal = item ? calendarById(item.calendarId) : null;
    const editingAccess = item ? calendarAccess(editingCal) : null;
    const recurrenceLocked = Boolean(!creating && item.kind === 'task'
      && editingAccess && !editingAccess.canChangeRecurrence);
    let selectedKind = item ? item.kind : 'event';
    const baseDate = date instanceof Date && !Number.isNaN(date.getTime())
      ? date
      : (app.focusKey && parseDateKey(app.focusKey)) || new Date();
    const defaultKey = dateKey(baseDate);

    let initialStartDate = defaultKey;
    let initialEndDate = defaultKey;
    let initialStartTime = '09:00';
    let initialEndTime = '10:00';
    let initialTaskAllDay = true;
    let initialTaskDueTime = '09:00';
    let initialTaskRule = null;
    let initialTaskUnsupported = false;
    const initialTaskHasRule = Boolean(item && item.kind === 'task' && (item.recurrence || item.rruleRaw));
    if (item) {
      if (item.kind === 'task') {
        initialStartDate = item.startDate || (Number.isFinite(Number(item.startMs)) ? dateKey(new Date(Number(item.startMs))) : defaultKey);
        initialEndDate = initialStartDate;
        initialTaskAllDay = item.allDay !== false;
        initialTaskDueTime = item.dueTime || (Number.isFinite(Number(item.startMs)) ? hhmmFromMs(item.startMs) : '09:00') || '09:00';
        initialTaskUnsupported = Boolean(item.hasUnsupportedRecurrence && !item.recurrence);
        if (item.recurrence && typeof item.recurrence === 'object') {
          initialTaskRule = { ...item.recurrence };
          if (Array.isArray(item.recurrence.byWeekday)) initialTaskRule.byWeekday = [...item.recurrence.byWeekday];
        } else if (item.rruleRaw) {
          const anchorMs = parseDateKey(initialStartDate) ? new Date(parseDateKey(initialStartDate).getFullYear(), parseDateKey(initialStartDate).getMonth(), parseDateKey(initialStartDate).getDate(), 9, 0, 0).getTime() : Date.now();
          initialTaskRule = R.parseRrule(item.rruleRaw, { startMs: anchorMs, allDay: initialTaskAllDay });
        }
      } else {
        initialStartDate = item.startDate || (Number.isFinite(Number(item.startMs)) ? dateKey(new Date(Number(item.startMs))) : defaultKey);
        if (item.allDay) {
          if (item.endDateExclusive) {
            const exclusive = parseDateKey(item.endDateExclusive);
            initialEndDate = exclusive ? dateKey(addDays(exclusive, -1)) : initialStartDate;
          } else if (Number.isFinite(Number(item.endMs))) {
            initialEndDate = dateKey(new Date(Number(item.endMs) - 1));
          } else {
            initialEndDate = initialStartDate;
          }
        } else if (Number.isFinite(Number(item.startMs)) && Number.isFinite(Number(item.endMs))) {
          initialStartDate = dateKey(new Date(Number(item.startMs)));
          initialEndDate = dateKey(new Date(Number(item.endMs)));
          initialStartTime = hhmmFromMs(item.startMs) || initialStartTime;
          initialEndTime = hhmmFromMs(item.endMs) || initialEndTime;
        }
      }
    }
    const initialAllDay = item && item.kind === 'event' ? Boolean(item.allDay) : true;
    const initialColor = item && isHex(item.manualColor) ? item.manualColor.toLowerCase() : '';
    const titleLabel = item ? `编辑${itemKindLabel(item)}` : '新建事项';
    let subLabel = item
      ? (item.recurringInstance ? '此修改只作用于当前这次重复事项，其它日期保持不变。' : (item.kind === 'task' ? '修改先保存在本地并立即生效，后台写入 FnCal；上传失败会自动重试。' : '修改后立即写回 FnCal，可在网页端和其它设备看到。'))
      : '新建后先保存在本地并立即显示，后台写入 FnCal；上传失败会自动重试。';
    if (item && editingCal && editingAccess && editingAccess.shared) {
      const owner = calendarOwnerName(editingCal) || '未知发起人';
      subLabel = editingAccess.canEdit
        ? `共享日历（发起人：${owner}，我的权限：${editingAccess.permissionLabel}）· 可修改已有事项；不能新建、删除或修改重复规则。`
        : `只读共享日历（发起人：${owner}，我的权限：${editingAccess.permissionLabel}）· 仅可查看。`;
    } else if (item && editingCal && editingAccess && editingAccess.permission === 'read-only') {
      subLabel = '只读日历 · 仅可查看。';
    }

    const colorOptions = ITEM_COLORS.map(([value, label]) => `<option value="${value}">${label}</option>`).join('');
    const backdrop = createEl('div', 'modal-backdrop');
    const modal = createEl('div', 'modal modal--item');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'item-modal-title');
    modal.innerHTML = `
      <div class="modal-head">
        <div>
          <h2 id="item-modal-title" class="modal-title">${titleLabel}</h2>
          <p class="modal-sub">${subLabel}</p>
        </div>
        <button type="button" class="icon-close" data-close-item aria-label="关闭事项编辑" title="关闭">
          <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m6 6 12 12M18 6 6 18"/></svg>
        </button>
      </div>
      <form class="settings-form" id="item-form" novalidate autocomplete="off">
        <div class="modal-body item-body">
          <div class="kind-switch-row" id="item-kind-row">
            <button type="button" class="kind-option" id="item-kind-event" data-kind="event">日程</button>
            <button type="button" class="kind-option" id="item-kind-task" data-kind="task">任务</button>
          </div>
          <div class="form-group">
            <label class="form-label" for="item-title">标题 <span class="form-label-note">必填，最多 160 字</span></label>
            <input class="field-input" id="item-title" name="title" type="text" maxlength="160" placeholder="例如：月度例会" aria-describedby="item-error">
          </div>
          <div class="field-row">
            <div class="form-group">
              <label class="form-label" for="item-calendar">所属列表</label>
              <select class="field-select" id="item-calendar" name="calendarId"></select>
            </div>
            <div class="form-group">
              <label class="form-label" for="item-color">颜色</label>
              <select class="field-select" id="item-color" name="color">
                <option value="">跟随列表默认色</option>${colorOptions}
              </select>
            </div>
          </div>
          <div id="item-event-fields">
            <label class="check-row item-check">
              <input type="checkbox" id="item-all-day">
              <span class="check-copy">
                <span class="check-title">全天日程</span>
                <span class="check-hint" id="item-all-day-hint">关闭后可设置开始和结束时间。</span>
              </span>
            </label>
            <div class="field-row">
              <div class="form-group">
                <label class="form-label" for="item-start-date">开始日期</label>
                <input class="field-input" id="item-start-date" name="startDate" type="date" min="1901-01-01" max="2099-12-31">
              </div>
              <div class="form-group">
                <label class="form-label" for="item-end-date">结束日期</label>
                <input class="field-input" id="item-end-date" name="endDate" type="date" min="1901-01-01" max="2099-12-31">
              </div>
            </div>
            <div class="field-row" id="item-time-row">
              <div class="form-group">
                <label class="form-label" for="item-start-time">开始时间</label>
                <input class="field-input" id="item-start-time" name="startTime" type="time">
              </div>
              <div class="form-group">
                <label class="form-label" for="item-end-time">结束时间</label>
                <input class="field-input" id="item-end-time" name="endTime" type="time">
              </div>
            </div>
            <div class="form-group">
              <label class="form-label" for="item-location">地点 <span class="form-label-note">最多 200 字</span></label>
              <input class="field-input" id="item-location" name="location" type="text" maxlength="200" placeholder="可选">
            </div>
          </div>
          <div id="item-task-fields" hidden>
            <label class="check-row item-check">
              <input type="checkbox" id="item-task-all-day">
              <span class="check-copy">
                <span class="check-title">全天任务</span>
                <span class="check-hint">关闭后可设置具体的到期时间和时分重复规则。</span>
              </span>
            </label>
            <div class="field-row">
              <div class="form-group">
                <label class="form-label" for="item-due-date">到期日期</label>
                <input class="field-input" id="item-due-date" name="dueDate" type="date" min="1901-01-01" max="2099-12-31">
              </div>
              <div class="form-group" id="item-task-time-group">
                <label class="form-label" for="item-due-time">到期时间 <span class="form-label-note">24 小时制</span></label>
                <input class="field-input" id="item-due-time" name="dueTime" type="time">
              </div>
            </div>
            <div class="form-group repeat-group">
              <label class="form-label" for="item-repeat">重复 <span class="form-label-note">与 FnCal 网页端相同的公历重复规则</span></label>
              <select class="field-select" id="item-repeat" name="repeat"></select>
              <div class="repeat-unsupported" id="item-repeat-unsupported" hidden>此任务含桌面端暂不支持的重复规则；不修改重复设置时会原样保留。</div>
              <div class="repeat-summary" id="item-repeat-summary"></div>
            </div>
            <div class="repeat-custom" id="item-repeat-custom" hidden>
              <div class="form-group">
                <span class="form-label">重复间隔</span>
                <div class="repeat-inline">
                  <span>每</span>
                  <input class="field-input repeat-number" id="item-repeat-interval" type="number" min="1" max="999" step="1" inputmode="numeric" aria-label="重复间隔，1 到 999 的整数">
                  <select class="field-select repeat-unit" id="item-repeat-unit" aria-label="重复间隔单位">
                    <option value="day">天</option>
                    <option value="week">周</option>
                    <option value="month">个月</option>
                    <option value="year">年</option>
                  </select>
                </div>
              </div>
              <div class="form-group" id="item-repeat-weekdays-group" hidden>
                <span class="form-label">重复星期 <span class="form-label-note">可多选，至少保留一天</span></span>
                <div class="repeat-weekdays" id="item-repeat-weekdays" role="group" aria-label="选择每周重复的星期"></div>
              </div>
              <div class="form-group" id="item-repeat-monthly-group" hidden>
                <label class="form-label" for="item-repeat-monthly">每月重复方式</label>
                <select class="field-select" id="item-repeat-monthly"></select>
              </div>
              <div class="form-group">
                <label class="form-label" for="item-repeat-end">结束方式</label>
                <select class="field-select" id="item-repeat-end">
                  <option value="never">不限，一直重复</option>
                  <option value="after">按次数结束</option>
                  <option value="on">按日期结束</option>
                </select>
              </div>
              <div class="field-row repeat-end-detail" id="item-repeat-end-after" hidden>
                <div class="form-group">
                  <label class="form-label" for="item-repeat-count">重复次数</label>
                  <input class="field-input" id="item-repeat-count" type="number" min="1" max="999" step="1" inputmode="numeric" value="13">
                </div>
              </div>
              <div class="field-row repeat-end-detail" id="item-repeat-end-on" hidden>
                <div class="form-group">
                  <label class="form-label" for="item-repeat-until">结束日期</label>
                  <input class="field-input" id="item-repeat-until" type="date" min="1901-01-01" max="2099-12-31">
                </div>
              </div>
            </div>
          </div>
          <div class="form-group">
            <label class="form-label" for="item-notes">备注 <span class="form-label-note">最多 4000 字</span></label>
            <textarea class="field-input field-textarea" id="item-notes" name="notes" rows="3" maxlength="4000" placeholder="可选"></textarea>
          </div>
          <div class="modal-error" id="item-error" role="alert"></div>
        </div>
        <div class="modal-foot">
          <div class="foot-left"><span class="version-tag">写入 FnCal CalDAV</span></div>
          <div class="foot-actions">
            <button type="button" class="btn btn-secondary" data-close-item>取消</button>
            <button type="submit" class="btn btn-primary" id="item-save">
              <span class="btn-spinner"></span><span class="btn-label">${creating ? '创建事项' : '保存修改'}</span>
            </button>
          </div>
        </div>
      </form>`;
    backdrop.appendChild(modal);
    els.modalRoot.replaceChildren(backdrop);

    const q = (sel) => modal.querySelector(sel);
    const form = q('#item-form');
    const titleInput = q('#item-title');
    const calSelect = q('#item-calendar');
    const colorSelect = q('#item-color');
    const notesInput = q('#item-notes');
    const locationInput = q('#item-location');
    const allDayInput = q('#item-all-day');
    const startDateInput = q('#item-start-date');
    const endDateInput = q('#item-end-date');
    const startTimeInput = q('#item-start-time');
    const endTimeInput = q('#item-end-time');
    const dueDateInput = q('#item-due-date');
    const dueTimeInput = q('#item-due-time');
    const taskAllDayInput = q('#item-task-all-day');
    const taskTimeGroup = q('#item-task-time-group');
    const repeatSelect = q('#item-repeat');
    const repeatUnsupported = q('#item-repeat-unsupported');
    const repeatSummary = q('#item-repeat-summary');
    const repeatCustom = q('#item-repeat-custom');
    const repeatIntervalInput = q('#item-repeat-interval');
    const repeatUnitSelect = q('#item-repeat-unit');
    const repeatWeekdaysGroup = q('#item-repeat-weekdays-group');
    const repeatWeekdays = q('#item-repeat-weekdays');
    const repeatMonthlyGroup = q('#item-repeat-monthly-group');
    const repeatMonthlySelect = q('#item-repeat-monthly');
    const repeatEndSelect = q('#item-repeat-end');
    const repeatEndAfter = q('#item-repeat-end-after');
    const repeatEndOn = q('#item-repeat-end-on');
    const repeatCountInput = q('#item-repeat-count');
    const repeatUntilInput = q('#item-repeat-until');
    const eventFields = q('#item-event-fields');
    const taskFields = q('#item-task-fields');
    const timeRow = q('#item-time-row');
    const kindRow = q('#item-kind-row');
    const kindEventBtn = q('#item-kind-event');
    const kindTaskBtn = q('#item-kind-task');
    const errorEl = q('#item-error');
    const saveBtn = q('#item-save');
    const saveLabel = saveBtn.querySelector('.btn-label');

    titleInput.value = item ? String(item.title || '') : '';
    notesInput.value = item && item.notes ? String(item.notes) : '';
    locationInput.value = item && item.location ? String(item.location) : '';
    colorSelect.value = initialColor;
    allDayInput.checked = initialAllDay;
    startDateInput.value = initialStartDate;
    endDateInput.value = initialEndDate;
    startTimeInput.value = initialStartTime;
    endTimeInput.value = initialEndTime;
    dueDateInput.value = initialStartDate;
    dueTimeInput.value = initialTaskDueTime;
    taskAllDayInput.checked = initialTaskAllDay;

    const setError = (message) => {
      if (message) {
        errorEl.textContent = message;
        errorEl.classList.add('is-visible');
      } else {
        errorEl.textContent = '';
        errorEl.classList.remove('is-visible');
      }
    };
    const clearFieldError = (input) => { input.classList.remove('has-error'); setError(''); };
    const fail = (message, input) => {
      setError(message);
      if (input) {
        input.classList.add('has-error');
        try { input.focus({ preventScroll: false }); } catch { /* ignore */ }
      }
      return null;
    };
    const updateAllDayVisibility = () => {
      timeRow.hidden = allDayInput.checked;
    };
    /* FnCal task scheduling. The public desktop rule builder is shared with the
     * main process (rruleText / normalizeRecurrence) and preserves the server's
     * field meanings: daily/weekly/monthly/yearly, interval 1..999, weekly
     * weekdays, monthly date or weekday mode and count/until exclusivity. */
    let repeatKey = 'none';
    let presetRule = null;
    let customInitialNth = null;
    const customWeekdays = new Set();
    let customMonthlyMode = 'date';
    let customEndMode = 'never';
    let customUnit = 'week';
    let customLoadedFor = '';

    const taskStartContext = ({ forValidation = false } = {}) => {
      const key = dueDateInput.value.trim();
      const d = parseDateKey(key);
      if (!d) return { ok: false, field: dueDateInput, message: '请填写正确的到期日期，格式为 YYYY-MM-DD。' };
      if (key.slice(0, 4) < '1901' || key.slice(0, 4) > '2099') {
        return { ok: false, field: dueDateInput, message: '到期日期超出支持范围（1901–2099 年）。' };
      }
      let h = 0, m = 0, dueTime = '';
      if (!taskAllDayInput.checked) {
        const match = /^(\d{2}):(\d{2})$/.exec(dueTimeInput.value.trim());
        if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) {
          return { ok: false, field: dueTimeInput, message: '请填写正确的到期时间，格式为 HH:mm。' };
        }
        h = Number(match[1]);
        m = Number(match[2]);
        dueTime = `${pad2(h)}:${pad2(m)}`;
      }
      const startMs = new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m, 0, 0).getTime();
      return { ok: true, key, date: d, startMs, dueTime, allDay: taskAllDayInput.checked };
    };

    const cloneRule = (rule) => {
      if (!rule || typeof rule !== 'object') return null;
      const copy = { ...rule };
      if (Array.isArray(rule.byWeekday)) copy.byWeekday = [...rule.byWeekday];
      return copy;
    };

    const presetKeyForRule = (rule, startMs) => {
      if (!rule) return 'none';
      const normalized = R.normalizeRecurrence(rule, startMs);
      if (!normalized) return 'none';
      if (normalized.count != null || normalized.until != null || normalized.interval !== 1) return 'custom';
      return R.matchPreset(normalized, startMs);
    };

    const buildRepeatOptions = (start) => {
      const dow = start.getDay();
      const nth = Math.ceil(start.getDate() / 7);
      const weekday = R.WEEKDAY_NAMES[dow];
      const monthlyLabel = nth === 5 ? `每月最后一个${weekday}` : `每月第${R.ORDINALS[nth]}个${weekday}`;
      return [
        ['none', '不重复'],
        ['daily', '每天'],
        ['weekly', `每${weekday}`],
        ['weekday', '每个工作日（周一至周五）'],
        ['monthly', monthlyLabel],
        ['yearly', `每年${start.getMonth() + 1}月${start.getDate()}日`],
        ['custom', '自定义…'],
      ];
    };

    const currentRule = () => {
      if (repeatKey === 'none') return null;
      if (repeatKey === 'custom') {
        const built = buildCustomRule({ silent: true });
        return built.ok ? built.rule : null;
      }
      return cloneRule(presetRule);
    };

    const updateRepeatSummary = () => {
      const ctx = taskStartContext();
      if (!ctx.ok) {
        repeatSummary.textContent = '请先填写有效的到期日期和时间，再设置重复。';
        return;
      }
      if (initialTaskUnsupported && repeatKey === 'none') {
        repeatSummary.textContent = '保留 FnCal 中原有的特殊重复规则。';
        return;
      }
      if (repeatKey === 'custom') {
        const built = buildCustomRule({ silent: true });
        repeatSummary.textContent = built.ok ? `重复规则：${R.describeRecurrence(built.rule, ctx.startMs)}` : '请完善下方的自定义重复设置。';
        return;
      }
      const rule = repeatKey === 'none' ? null : presetRule;
      repeatSummary.textContent = rule ? `重复规则：${R.describeRecurrence(rule, ctx.startMs)}` : '';
    };

    const renderCustomWeekdays = () => {
      repeatWeekdays.replaceChildren();
      for (const i of [0, 1, 2, 3, 4, 5, 6]) {
        const b = createEl('button', `repeat-day${customWeekdays.has(i) ? ' is-active' : ''}`, R.WEEKDAY_NAMES[i].replace(/^周/, ''));
        b.type = 'button';
        b.dataset.day = String(i);
        b.title = R.WEEKDAY_NAMES[i];
        b.setAttribute('aria-label', R.WEEKDAY_NAMES[i]);
        b.setAttribute('aria-pressed', String(customWeekdays.has(i)));
        b.addEventListener('click', () => {
          if (customWeekdays.has(i)) {
            if (customWeekdays.size <= 1) return;
            customWeekdays.delete(i);
          } else {
            customWeekdays.add(i);
          }
          renderCustomWeekdays();
          updateRepeatSummary();
          setError('');
        });
        repeatWeekdays.appendChild(b);
      }
    };

    const renderCustomMonthly = (start) => {
      const dow = start.getDay();
      const weekday = R.WEEKDAY_NAMES[dow];
      const nth = customInitialNth || Math.ceil(start.getDate() / 7);
      const startIsLast = start.getDate() + 7 > new Date(start.getFullYear(), start.getMonth() + 1, 0).getDate();
      const previous = customMonthlyMode;
      repeatMonthlySelect.replaceChildren();
      const addOption = (value, label) => {
        const opt = document.createElement('option');
        opt.value = value;
        opt.textContent = label;
        repeatMonthlySelect.appendChild(opt);
      };
      addOption('date', `每月 ${start.getDate()} 日`);
      addOption('weekday', nth === 5 ? `每月最后一个${weekday}` : `每月第${R.ORDINALS[nth] || nth}个${weekday}`);
      if (startIsLast || previous === 'weekday-last') addOption('weekday-last', `每月最后一个${weekday}`);
      if (![...repeatMonthlySelect.options].some((o) => o.value === previous)) customMonthlyMode = 'date';
      else customMonthlyMode = previous;
      repeatMonthlySelect.value = customMonthlyMode;
    };

    const syncRepeatCustomPanels = () => {
      const custom = repeatKey === 'custom';
      repeatCustom.hidden = !custom;
      const unit = repeatUnitSelect.value;
      customUnit = unit;
      repeatWeekdaysGroup.hidden = !custom || unit !== 'week';
      repeatMonthlyGroup.hidden = !custom || unit !== 'month';
      repeatEndAfter.hidden = !custom || repeatEndSelect.value !== 'after';
      repeatEndOn.hidden = !custom || repeatEndSelect.value !== 'on';
    };

    const loadCustomControls = (rule, startMs) => {
      const start = new Date(startMs);
      const norm = rule ? R.normalizeRecurrence(rule, startMs) : null;
      const unitByFreq = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' };
      const unit = norm ? unitByFreq[norm.freq] : 'week';
      repeatIntervalInput.value = String(norm && norm.interval ? norm.interval : 1);
      repeatUnitSelect.value = unit;
      customWeekdays.clear();
      const days = norm && Array.isArray(norm.byWeekday) && norm.byWeekday.length ? norm.byWeekday : [start.getDay()];
      for (const d of days) if (d >= 0 && d <= 6) customWeekdays.add(d);
      if (customWeekdays.size === 0) customWeekdays.add(start.getDay());
      customInitialNth = norm && norm.freq === 'monthly' && norm.monthlyMode === 'weekday'
        && Number.isInteger(norm.monthlyNth) && norm.monthlyNth >= 1 && norm.monthlyNth <= 5
        ? norm.monthlyNth : null;
      customMonthlyMode = norm && norm.freq === 'monthly'
        ? (norm.monthlyMode === 'weekday' ? (norm.monthlyNth === -1 ? 'weekday-last' : 'weekday') : 'date')
        : 'date';
      renderCustomMonthly(start);
      renderCustomWeekdays();
      if (norm && norm.count != null) {
        repeatEndSelect.value = 'after';
        repeatCountInput.value = String(norm.count);
        repeatUntilInput.value = '';
      } else if (norm && norm.until != null) {
        repeatEndSelect.value = 'on';
        repeatUntilInput.value = dateKey(new Date(norm.until));
        repeatCountInput.value = '13';
      } else {
        repeatEndSelect.value = 'never';
        repeatCountInput.value = '13';
        repeatUntilInput.value = dateKey(addDays(start, 91));
      }
      customLoadedFor = `${startMs}:${JSON.stringify(norm || null)}`;
      syncRepeatCustomPanels();
    };

    const buildCustomRule = ({ silent = false } = {}) => {
      const ctx = taskStartContext();
      const startMs = ctx.ok ? ctx.startMs : Date.now();
      const interval = Number(repeatIntervalInput.value);
      if (!Number.isInteger(interval) || interval < 1 || interval > 999) {
        return { ok: false, field: repeatIntervalInput, message: '重复间隔必须是 1 到 999 之间的整数。' };
      }
      const freqByUnit = { day: 'daily', week: 'weekly', month: 'monthly', year: 'yearly' };
      const freq = freqByUnit[repeatUnitSelect.value];
      if (!freq) return { ok: false, field: repeatUnitSelect, message: '请选择有效的重复间隔单位。' };
      const rule = { freq, interval };
      if (freq === 'weekly') {
        const days = [...customWeekdays].filter((n) => Number.isInteger(n) && n >= 0 && n <= 6).sort((a, b) => a - b);
        if (days.length === 0) return { ok: false, field: repeatWeekdays, message: '请至少选择一个重复的星期。' };
        rule.byWeekday = days;
        rule.wkst = 0;
      }
      if (freq === 'monthly') {
        if (repeatMonthlySelect.value === 'weekday-last') {
          rule.monthlyMode = 'weekday';
          rule.monthlyNth = -1;
        } else if (repeatMonthlySelect.value === 'weekday') {
          rule.monthlyMode = 'weekday';
          if (customInitialNth != null) rule.monthlyNth = customInitialNth;
        } else {
          rule.monthlyMode = 'date';
        }
      }
      const endMode = repeatEndSelect.value;
      if (endMode === 'after') {
        const count = Number(repeatCountInput.value);
        if (!Number.isInteger(count) || count < 1 || count > 999) {
          return { ok: false, field: repeatCountInput, message: '重复次数必须是 1 到 999 之间的整数。' };
        }
        rule.count = count;
      } else if (endMode === 'on') {
        const untilKey = repeatUntilInput.value.trim();
        const untilDate = parseDateKey(untilKey);
        if (!untilDate) return { ok: false, field: repeatUntilInput, message: '请填写正确的重复结束日期，格式为 YYYY-MM-DD。' };
        if (untilKey.slice(0, 4) < '1901' || untilKey.slice(0, 4) > '2099') {
          return { ok: false, field: repeatUntilInput, message: '重复结束日期超出支持范围（1901–2099 年）。' };
        }
        if (ctx.ok) {
          const dueDateOnly = new Date(ctx.date.getFullYear(), ctx.date.getMonth(), ctx.date.getDate()).getTime();
          const untilDateOnly = new Date(untilDate.getFullYear(), untilDate.getMonth(), untilDate.getDate()).getTime();
          if (untilDateOnly < dueDateOnly) {
            return { ok: false, field: repeatUntilInput, message: '重复结束日期不能早于到期日期。' };
          }
        }
        rule.until = new Date(untilDate.getFullYear(), untilDate.getMonth(), untilDate.getDate(), 23, 59, 59, 999).getTime();
      }
      const normalized = R.normalizeRecurrence(rule, startMs);
      if (!normalized) return { ok: false, field: repeatUnitSelect, message: '请选择有效的重复类型。' };
      if (!silent) { /* validation errors are surfaced by the submit handler */ }
      return { ok: true, rule: normalized };
    };
    const applyRecurrenceLock = () => {
      if (!recurrenceLocked) return;
      repeatSelect.disabled = true;
      repeatCustom.querySelectorAll('input, select, button').forEach((el) => { el.disabled = true; });
    };
    const syncRepeatPanels = () => {
      const unsupported = Boolean(initialTaskUnsupported && !creating);
      repeatSelect.disabled = unsupported;
      repeatUnsupported.hidden = !unsupported;
      if (recurrenceLocked) {
        repeatSelect.disabled = true;
        repeatUnsupported.hidden = false;
        repeatUnsupported.textContent = (initialTaskRule || unsupported)
          ? '共享日历不能修改重复规则；保存时会保留原有的重复设置。'
          : '共享日历不能设置或修改重复规则。';
      }
      syncRepeatCustomPanels();
      applyRecurrenceLock();
      updateRepeatSummary();
    };

    const refreshRepeatPresets = ({ rebuildPreset = false } = {}) => {
      const ctx = taskStartContext();
      const fallbackDate = parseDateKey(dueDateInput.value) || new Date();
      const start = ctx.ok ? ctx.date : fallbackDate;
      const options = buildRepeatOptions(start);
      repeatSelect.replaceChildren();
      for (const [value, label] of options) {
        const opt = document.createElement('option');
        opt.value = value;
        opt.textContent = label;
        repeatSelect.appendChild(opt);
      }
      repeatSelect.value = repeatKey;
      if (!ctx.ok) {
        repeatSelect.disabled = true;
        updateRepeatSummary();
        return;
      }
      if (!initialTaskUnsupported || creating || repeatKey !== 'none') repeatSelect.disabled = false;
      if (rebuildPreset && repeatKey !== 'none' && repeatKey !== 'custom') {
        presetRule = R.buildPresetRule(repeatKey, ctx.startMs);
      }
      if (repeatKey === 'custom') {
        renderCustomMonthly(start);
        syncRepeatPanels();
      } else {
        syncRepeatPanels();
      }
    };

    const initialRepeatCtx = taskStartContext();
    if (initialTaskRule && initialRepeatCtx.ok && !initialTaskUnsupported) {
      repeatKey = presetKeyForRule(initialTaskRule, initialRepeatCtx.startMs);
      if (repeatKey === 'custom') {
        loadCustomControls(initialTaskRule, initialRepeatCtx.startMs);
      } else if (repeatKey !== 'none') {
        presetRule = R.buildPresetRule(repeatKey, initialRepeatCtx.startMs);
      }
    }
    if (!initialTaskUnsupported) {
      if (initialTaskRule && initialRepeatCtx.ok) {
        // custom controls are loaded below, after their listeners are attached
      } else {
        presetRule = null;
      }
    }
    refreshRepeatPresets();
    // When editing a custom series, load the existing rule into the inline builder.
    if (initialTaskRule && initialRepeatCtx.ok && repeatKey === 'custom' && customLoadedFor === '') {
      loadCustomControls(initialTaskRule, initialRepeatCtx.startMs);
    }
    repeatSelect.addEventListener('change', () => {
      const ctx = taskStartContext();
      if (!ctx.ok) {
        repeatSelect.value = repeatKey;
        setError('请先填写有效的到期日期和时间，再设置重复。');
        return;
      }
      repeatKey = repeatSelect.value;
      if (repeatKey === 'none' || initialTaskUnsupported) {
        presetRule = null;
      } else if (repeatKey === 'custom') {
        const seed = presetRule;
        loadCustomControls(seed, ctx.startMs);
      } else {
        presetRule = R.buildPresetRule(repeatKey, ctx.startMs);
      }
      syncRepeatPanels();
      setError('');
    });
    repeatUnitSelect.addEventListener('change', () => { syncRepeatCustomPanels(); updateRepeatSummary(); setError(''); });
    repeatMonthlySelect.addEventListener('change', () => { customMonthlyMode = repeatMonthlySelect.value; updateRepeatSummary(); setError(''); });
    repeatEndSelect.addEventListener('change', () => { syncRepeatCustomPanels(); updateRepeatSummary(); setError(''); });
    for (const control of [repeatIntervalInput, repeatCountInput, repeatUntilInput, repeatMonthlySelect]) {
      control.addEventListener('input', () => { updateRepeatSummary(); setError(''); });
      control.addEventListener('change', () => { updateRepeatSummary(); setError(''); });
    }
    const syncTaskFields = () => {
      taskTimeGroup.hidden = taskAllDayInput.checked;
      dueTimeInput.disabled = taskAllDayInput.checked;
      refreshRepeatPresets({ rebuildPreset: true });
    };
    taskAllDayInput.addEventListener('change', () => { syncTaskFields(); setError(''); });
    dueDateInput.addEventListener('change', () => {
      const ctx = taskStartContext();
      if (!taskAllDayInput.checked && repeatKey === 'custom' && customLoadedFor) {
        // Keep the chosen weekdays; only date-derived labels and defaults follow the due date.
        customLoadedFor = '';
      }
      if (ctx.ok && !taskAllDayInput.checked) {
        // If the user has not typed an end date yet, follow web default of 13 weeks.
        if (repeatKey === 'custom' && repeatEndSelect.value === 'on' && !repeatUntilInput.value) {
          repeatUntilInput.value = dateKey(addDays(ctx.date, 91));
        }
      }
      syncTaskFields();
    });
    dueTimeInput.addEventListener('change', () => { refreshRepeatPresets({ rebuildPreset: true }); });
    dueTimeInput.addEventListener('input', () => { refreshRepeatPresets({ rebuildPreset: true }); });
    // Initial visibility and rule text for the task pane.
    syncTaskFields();
    if (initialTaskRule && initialRepeatCtx.ok && !initialTaskUnsupported) {
      const initialKey = presetKeyForRule(initialTaskRule, initialRepeatCtx.startMs);
      if (initialKey === 'custom' && customLoadedFor === '') loadCustomControls(initialTaskRule, initialRepeatCtx.startMs);
      syncRepeatPanels();
    }
    const applyKind = (kind, preferredCalendar) => {
      selectedKind = kind;
      kindEventBtn.classList.toggle('is-active', kind === 'event');
      kindTaskBtn.classList.toggle('is-active', kind === 'task');
      kindEventBtn.setAttribute('aria-pressed', String(kind === 'event'));
      kindTaskBtn.setAttribute('aria-pressed', String(kind === 'task'));
      eventFields.hidden = kind !== 'event';
      taskFields.hidden = kind !== 'task';
      populateCalendarSelect(calSelect, kind, preferredCalendar || (creating ? null : (item && item.calendarId)), { forCreate: creating });
      updateAllDayVisibility();
    };
    applyKind(selectedKind, creating ? null : item.calendarId);
    if (!creating) {
      kindRow.hidden = true;
      calSelect.disabled = true;
      if (item.kind === 'event') {
        allDayInput.disabled = true;
        q('#item-all-day-hint').textContent = '编辑时保留原有全天/定时类型；时间或日期可直接修改。';
      } else {
        allDayInput.disabled = true;
        q('#item-all-day-hint').textContent = '';
      }
    }
    if (item && item.kind === 'task') {
      eventFields.hidden = true;
      taskFields.hidden = false;
    }

    kindEventBtn.addEventListener('click', () => { if (creating) applyKind('event'); });
    kindTaskBtn.addEventListener('click', () => { if (creating) applyKind('task'); });
    allDayInput.addEventListener('change', () => { updateAllDayVisibility(); setError(''); });
    form.addEventListener('input', (event) => {
      if (event.target && event.target.classList) event.target.classList.remove('has-error');
      setError('');
    });

    const initialFocus = item ? titleInput : titleInput;
    els.modalRoot.scrollTop = 0;
    app.modal = { open: true, busy: false, testBusy: false, root: backdrop, opener: document.activeElement, kind: 'item', close: null };

    const setBusy = (busy) => {
      if (!app.modal) return;
      app.modal.busy = busy;
      modal.querySelectorAll('input, select, textarea, button').forEach((el) => {
        el.disabled = busy;
      });
      if (!creating) { calSelect.disabled = true; if (item.kind === 'event') allDayInput.disabled = true; }
      if (item && item.kind === 'task' && !busy) {
        taskAllDayInput.disabled = false;
        dueTimeInput.disabled = taskAllDayInput.checked;
        repeatSelect.disabled = Boolean(initialTaskUnsupported || recurrenceLocked);
      }
      if (recurrenceLocked && !busy) applyRecurrenceLock();
      if (!item || item.kind !== 'task') taskAllDayInput.disabled = false;
      saveBtn.classList.toggle('is-busy', busy);
      saveLabel.textContent = busy ? '正在写入…' : (creating ? '创建事项' : '保存修改');
    };
    const closeModal = () => {
      if (!app.modal || app.modal.busy) return;
      const opener = app.modal.opener;
      app.modal = null;
      els.modalRoot.replaceChildren();
      if (opener && opener.isConnected) {
        try { opener.focus({ preventScroll: true }); } catch { /* ignore */ }
      }
    };
    app.modal.close = closeModal;
    modal.querySelectorAll('[data-close-item]').forEach((btn) => btn.addEventListener('click', closeModal));
    backdrop.addEventListener('mousedown', (event) => { if (event.target === backdrop) closeModal(); });
    modal.addEventListener('keydown', (event) => {
      if (event.key !== 'Tab') return;
      const focusables = [...modal.querySelectorAll('button, input, select, textarea')]
        .filter((el) => !el.disabled && !el.hidden && el.closest('[hidden]') === null && el.offsetParent !== null);
      if (focusables.length === 0) return;
      const first = focusables[0], last = focusables[focusables.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    });

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!app.modal || app.modal.busy) return;
      setError('');
      modal.querySelectorAll('.has-error').forEach((el) => el.classList.remove('has-error'));
      const title = titleInput.value.replace(/\s+/g, ' ').trim();
      if (!title) { fail('请填写标题。', titleInput); return; }
      if ([...title].length > 160) { fail('标题不能超过 160 个字符。', titleInput); return; }
      const notes = notesInput.value.replace(/\r\n?/g, '\n').trim();
      if ([...notes].length > 4000) { fail('备注不能超过 4000 个字符。', notesInput); return; }
      const color = colorSelect.value || null;
      const payload = { action: creating ? 'create' : 'update', kind: selectedKind, title, notes };
      if (creating) {
        if (!calSelect.value) { fail(selectedKind === 'task' ? '没有可新建任务的可写列表：只读日历或共享日历不能新建任务。' : '没有可新建日程的可写日历：只读日历或共享日历不能新建日程。', calSelect); return; }
        payload.calendarId = calSelect.value;
      } else {
        payload.itemId = item.id;
      }
      if (color || creating) payload.color = color;
      if (selectedKind === 'event') {
        const location = locationInput.value.replace(/\s+/g, ' ').trim();
        if ([...location].length > 200) { fail('地点不能超过 200 个字符。', locationInput); return; }
        const sd = startDateInput.value.trim();
        const ed = endDateInput.value.trim();
        const sDate = parseDateKey(sd), eDate = parseDateKey(ed);
        if (!sDate) { fail('请填写正确的开始日期，格式为 YYYY-MM-DD。', startDateInput); return; }
        if (!eDate) { fail('请填写正确的结束日期，格式为 YYYY-MM-DD。', endDateInput); return; }
        if (sd.slice(0, 4) < '1901' || sd.slice(0, 4) > '2099' || ed.slice(0, 4) < '1901' || ed.slice(0, 4) > '2099') {
          fail('日期超出支持范围（1901–2099 年）。', startDateInput); return;
        }
        payload.allDay = allDayInput.checked;
        payload.startDate = sd;
        payload.endDate = ed;
        payload.location = location;
        if (allDayInput.checked) {
          const days = Math.round((Date.UTC(eDate.getFullYear(), eDate.getMonth(), eDate.getDate()) - Date.UTC(sDate.getFullYear(), sDate.getMonth(), sDate.getDate())) / 86400000) + 1;
          if (days < 1) { fail('结束日期不能早于开始日期。', endDateInput); return; }
          if (days > 366) { fail('单个日程不能超过 366 天。', endDateInput); return; }
        } else {
          const st = startTimeInput.value.trim(), et = endTimeInput.value.trim();
          const stMatch = /^(\d{2}):(\d{2})$/.exec(st);
          const etMatch = /^(\d{2}):(\d{2})$/.exec(et);
          if (!stMatch || Number(stMatch[1]) > 23 || Number(stMatch[2]) > 59) { fail('请填写正确的开始时间，格式为 HH:mm。', startTimeInput); return; }
          if (!etMatch || Number(etMatch[1]) > 23 || Number(etMatch[2]) > 59) { fail('请填写正确的结束时间，格式为 HH:mm。', endTimeInput); return; }
          const startMs = new Date(sDate.getFullYear(), sDate.getMonth(), sDate.getDate(), Number(stMatch[1]), Number(stMatch[2]), 0, 0).getTime();
          const endMs = new Date(eDate.getFullYear(), eDate.getMonth(), eDate.getDate(), Number(etMatch[1]), Number(etMatch[2]), 0, 0).getTime();
          if (endMs <= startMs) { fail('结束时间必须晚于开始时间。', endTimeInput); return; }
          if (endMs - startMs > 366 * 86400000) { fail('单个日程不能超过 366 天。', endDateInput); return; }
          payload.startTime = st;
          payload.endTime = et;
        }
      } else {
        const ctx = taskStartContext({ forValidation: true });
        if (!ctx.ok) { fail(ctx.message, ctx.field); return; }
        payload.dueDate = ctx.key;
        payload.allDay = ctx.allDay;
        if (!ctx.allDay) payload.dueTime = ctx.dueTime;
        const keepUnsupported = Boolean(initialTaskUnsupported && !creating);
        if (recurrenceLocked) {
          if (initialTaskUnsupported || (!item.recurrence && item.rruleRaw)) {
            payload.preserveUnsupportedRecurrence = true;
          } else if (item.recurrence && typeof item.recurrence === 'object') {
            const original = { ...item.recurrence };
            if (Array.isArray(item.recurrence.byWeekday)) original.byWeekday = [...item.recurrence.byWeekday];
            payload.recurrence = original;
            if (Number.isFinite(Number(item.repeatAnchor))) payload.repeatAnchor = Number(item.repeatAnchor);
          } else {
            payload.recurrence = null;
          }
        } else if (keepUnsupported) {
          payload.preserveUnsupportedRecurrence = true;
        } else if (repeatKey === 'none') {
          payload.recurrence = null;
        } else if (repeatKey === 'custom') {
          const built = buildCustomRule();
          if (!built.ok) { fail(built.message, built.field); return; }
          payload.recurrence = built.rule;
        } else {
          const rule = R.buildPresetRule(repeatKey, ctx.startMs);
          if (!rule) { fail('请选择有效的重复类型。', repeatSelect); return; }
          payload.recurrence = rule;
        }
        if (payload.recurrence && !creating && Number.isFinite(Number(item.repeatAnchor))) {
          payload.repeatAnchor = Number(item.repeatAnchor);
        }
      }

      setBusy(true);
      const result = await sendMutation(payload);
      if (!app.modal || app.modal.root !== backdrop) return;
      setBusy(false);
      if (result && result.ok) {
        const closer = app.modal.close;
        app.modal.busy = false;
        if (closer) closer();
        showToast(result.message || (creating ? '事项已创建' : '修改已保存'));
      } else {
        const message = result && result.error ? result.error : '写入 FnCal 失败，请稍后重试。';
        setError(message);
        if (result && result.state) applyState(result.state);
      }
    });

    setTimeout(() => { if (app.modal && app.modal.root === backdrop) { try { initialFocus.focus({ preventScroll: true }); } catch { /* ignore */ } } }, 20);
  }

  function openDeleteModal(item) {
    if (!item || !app.state || !app.state.configured) return;
    if (app.modal && app.modal.open) return;
    const restriction = itemActionRestriction(item, 'delete');
    if (restriction) {
      showToast(restriction);
      return;
    }
    closeTransient();
    const kindLabel = itemKindLabel(item);
    const onlyThis = item.kind === 'event' && item.recurringInstance;
    const backdrop = createEl('div', 'modal-backdrop');
    const modal = createEl('div', 'modal modal--confirm');
    modal.setAttribute('role', 'alertdialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'delete-modal-title');
    modal.innerHTML = `
      <div class="modal-head">
        <div>
          <h2 id="delete-modal-title" class="modal-title">删除${kindLabel}</h2>
          <p class="modal-sub">将立即从本机删除，并在后台同步到 FnCal。</p>
        </div>
        <button type="button" class="icon-close" data-close-delete aria-label="关闭删除确认" title="关闭">
          <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m6 6 12 12M18 6 6 18"/></svg>
        </button>
      </div>
      <div class="modal-body confirm-body">
        <div class="confirm-item-title"></div>
        <p class="confirm-copy">${onlyThis ? '只删除当前这一天的日程，系列中其它日期不受影响。' : '删除后无法恢复，确认要删除吗？'}</p>
        <div class="modal-error" id="delete-error" role="alert"></div>
      </div>
      <div class="modal-foot">
        <div class="foot-left"><span class="version-tag">FnCal CalDAV</span></div>
        <div class="foot-actions">
          <button type="button" class="btn btn-secondary" data-close-delete id="delete-cancel">取消</button>
          <button type="button" class="btn btn-danger" id="delete-confirm"><span class="btn-spinner"></span><span class="btn-label">确认删除</span></button>
        </div>
      </div>`;
    modal.querySelector('.confirm-item-title').textContent = item.title || '（无标题）';
    backdrop.appendChild(modal);
    els.modalRoot.replaceChildren(backdrop);
    const q = (sel) => modal.querySelector(sel);
    const confirmBtn = q('#delete-confirm');
    const cancelBtn = q('#delete-cancel');
    const errorEl = q('#delete-error');
    const label = confirmBtn.querySelector('.btn-label');
    const setBusy = (busy) => {
      if (!app.modal) return;
      app.modal.busy = busy;
      modal.querySelectorAll('button').forEach((btn) => { btn.disabled = busy; });
      confirmBtn.classList.toggle('is-busy', busy);
      label.textContent = busy ? '正在删除…' : '确认删除';
    };
    const closeModal = () => {
      if (!app.modal || app.modal.busy) return;
      const opener = app.modal.opener;
      app.modal = null;
      els.modalRoot.replaceChildren();
      if (opener && opener.isConnected) { try { opener.focus({ preventScroll: true }); } catch { /* ignore */ } }
    };
    app.modal = { open: true, busy: false, testBusy: false, root: backdrop, opener: document.activeElement, kind: 'delete', close: closeModal };
    modal.querySelectorAll('[data-close-delete]').forEach((btn) => btn.addEventListener('click', closeModal));
    backdrop.addEventListener('mousedown', (event) => { if (event.target === backdrop) closeModal(); });
    confirmBtn.addEventListener('click', async () => {
      if (!app.modal || app.modal.busy) return;
      errorEl.classList.remove('is-visible');
      setBusy(true);
      const result = await sendMutation({ action: 'delete', kind: item.kind, itemId: item.id });
      if (!app.modal || app.modal.root !== backdrop) return;
      setBusy(false);
      if (result && result.ok) {
        app.modal.busy = false;
        closeModal();
        showToast(result.message || `${kindLabel}已删除`);
      } else {
        errorEl.textContent = result && result.error ? result.error : '删除失败，请稍后重试。';
        errorEl.classList.add('is-visible');
      }
    });
    setTimeout(() => { if (app.modal && app.modal.root === backdrop) { try { cancelBtn.focus({ preventScroll: true }); } catch { /* ignore */ } } }, 20);
  }

  /* ------------------------------------------------------------------ */
  /* Settings modal                                                      */
  /* ------------------------------------------------------------------ */

  function modalError(message) {
    if (!app.modal) return;
    const el = app.modal.root.querySelector('#settings-error');
    if (!el) return;
    if (message) {
      el.textContent = message;
      el.classList.add('is-visible');
    } else {
      el.textContent = '';
      el.classList.remove('is-visible');
    }
  }

  function setTestResult(kind, message, calendars, meta = {}) {
    if (!app.modal) return;
    const el = app.modal.root.querySelector('#settings-test-result');
    if (!el) return;
    el.className = `test-result is-${kind}`;
    el.replaceChildren();
    if (kind === 'success') {
      const cals = Array.isArray(calendars) ? calendars : [];
      const serverVersion = String(meta.serverVersion || '').trim();
      const versionNotice = fncalVersionNotice(serverVersion);
      const versionPrefix = serverVersion ? `FnCal ${serverVersion} · ` : '';
      const prefix = cals.length > 0
        ? `${versionPrefix}连接成功，发现 ${cals.length} 个日历：`
        : `${versionPrefix}连接成功，但未发现任何日历。请确认这个账号下有日历。`;
      el.appendChild(createEl('div', '', prefix));
      if (versionNotice && versionNotice.level !== 'ok') {
        el.appendChild(createEl('div', `test-version-note is-${versionNotice.level}`, versionNotice.message));
      } else if (!versionNotice) {
        el.appendChild(createEl('div', 'test-version-note', `未检测到 FnCal 版本；桌面端要求 FnCal ${FNCAL_MIN_VERSION} 或以上（建议 ${FNCAL_RECOMMENDED_VERSION}），新建事项使用 @fncal-desktop UID。`));
      }
      if (cals.length > 0) {
        const list = createEl('div', 'test-cal-list');
        for (const cal of cals) {
          const item = createEl('span', 'test-cal');
          const dot = createEl('span', 'test-cal-dot');
          dot.style.background = isHex(cal.color) ? cal.color : '#3272d9';
          item.append(dot, createEl('span', '', calendarIdentityLabel(cal, cals)));
          list.appendChild(item);
        }
        el.appendChild(list);
      }
    } else {
      el.appendChild(createEl('div', '', message));
    }
  }

  function setModalBusy(kind, busy) {
    if (!app.modal) return;
    if (kind === 'save') app.modal.busy = busy;
    else app.modal.testBusy = busy;
    const root = app.modal.root;
    const saveBtn = root.querySelector('#settings-save');
    const testBtn = root.querySelector('#settings-test');
    const saveLabel = saveBtn ? saveBtn.querySelector('.btn-label') : null;
    const testLabel = testBtn ? testBtn.querySelector('.btn-label') : null;
    const disabled = app.modal.busy || app.modal.testBusy;
    if (saveBtn) {
      saveBtn.disabled = disabled;
      saveBtn.classList.toggle('is-busy', app.modal.busy);
      if (saveLabel) saveLabel.textContent = app.modal.busy ? '正在连接…' : '保存并连接';
    }
    if (testBtn) {
      testBtn.disabled = disabled;
      testBtn.classList.toggle('is-busy', app.modal.testBusy);
      if (testLabel) testLabel.textContent = app.modal.testBusy ? '正在测试…' : '测试连接';
    }
    root.querySelectorAll('[data-close-modal], #settings-open-fncal').forEach((button) => {
      button.disabled = disabled;
    });
  }

  function refreshModalSavedState() {
    if (!app.modal) return;
    const cfg = app.state && app.state.config;
    const conn = (app.state && app.state.connection) || {};
    if (!app.modal.root || !app.modal.root.isConnected) return;
    const pwInput = app.modal.root.querySelector('#settings-password');
    if (pwInput) {
      const saved = Boolean(cfg && cfg.hasPassword);
      pwInput.placeholder = conn.passwordReentryRequired
        ? '请重新输入 CalDAV 密码'
        : (saved ? '已保存，留空则不修改' : 'CalDAV 密码或应用专用密码');
    }
    const reentryWarn = app.modal.root.querySelector('#settings-password-reentry');
    if (reentryWarn) reentryWarn.hidden = !conn.passwordReentryRequired;
    const title = app.modal.root.querySelector('#settings-title');
    if (title) title.textContent = cfg ? 'FnCal 连接与设置' : '连接 FnCal';
    const openLink = app.modal.root.querySelector('#settings-open-fncal');
    if (openLink) openLink.hidden = !cfg;
    const version = app.modal.root.querySelector('.version-tag');
    if (version) version.textContent = `v${app.state.appVersion || '0.1.1'}`;
  }

  function openSettingsModal() {
    if (app.modal && app.modal.open) return;
    closeTransient();
    const cfg = app.state && app.state.config;
    const conn = (app.state && app.state.connection) || {};
    const statePreferences = (app.state && app.state.preferences) || {};
    const stateAppearance = (app.state && app.state.appearance) || { theme: 'system', opacity: 94, showWeek: true };
    const defaults = {
      serverUrl: conn.serverUrl || (cfg ? cfg.serverUrl : ''),
      username: conn.username || (cfg ? cfg.username : ''),
      password: '',
      passwordReentryRequired: Boolean(conn.passwordReentryRequired),
      allowInsecure: cfg ? Boolean(cfg.allowInsecure) : false,
      weekStart: statePreferences.weekStart !== undefined
        ? (Number(statePreferences.weekStart) === 0 ? 0 : 1)
        : (cfg ? (Number(cfg.weekStart) === 0 ? 0 : 1) : 1),
      launchAtStartup: statePreferences.launchAtStartup !== undefined
        ? Boolean(statePreferences.launchAtStartup)
        : (cfg ? Boolean(cfg.launchAtStartup) : false),
      theme: ['light', 'dark', 'system'].includes(stateAppearance.theme) ? stateAppearance.theme : 'system',
      opacity: Math.min(100, Math.max(70, Math.round(Number(stateAppearance.opacity) || 94))),
      showWeek: stateAppearance.showWeek !== false,
      showAgenda: stateAppearance.showAgenda === true,
    };

    const backdrop = createEl('div', 'modal-backdrop');
    const modal = createEl('div', 'modal');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'settings-title');

    const html = `
      <div class="modal-head">
        <div>
          <h2 id="settings-title" class="modal-title">连接 FnCal</h2>
          <p class="modal-sub">连接 FnCal，管理日程与任务，并调整桌面外观。</p>
        </div>
        <button type="button" class="icon-close" data-close-modal aria-label="关闭设置" title="关闭">
          <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m6 6 12 12M18 6 6 18"/></svg>
        </button>
      </div>
      <div class="settings-form">
        <div class="modal-body">
          <section class="settings-section settings-section--connection" id="settings-connection" aria-label="FnCal 连接">
            <div class="section-caption">FNCAL 连接</div>
            <form class="connection-form" id="settings-form" novalidate autocomplete="off">
              <div class="form-group">
                <label class="form-label" for="settings-url">服务器地址</label>
                <input class="field-input" id="settings-url" name="serverUrl" type="text" inputmode="url" spellcheck="false" autocomplete="off" placeholder="http://192.168.1.20:5288" aria-describedby="settings-url-hint">
                <div class="field-hint" id="settings-url-hint">填写 FnCal 首页地址即可，例如 <code>http://192.168.1.20:5288</code> 或 <code>https://你的域名</code>。</div>
                <div class="field-hint" id="settings-version-hint">桌面端要求 FnCal ${FNCAL_MIN_VERSION} 或以上（建议 ${FNCAL_RECOMMENDED_VERSION}）：1.0.24 及更早会拒绝桌面端新建的 @fncal-desktop UID；1.0.27 起完善共享日历权限与增量同步。</div>
                <div class="warn-note" id="settings-server-version-warning" hidden>
                  <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4 3.5 19h17L12 4Z"/><path d="M12 9.5v4.5M12 16.7v.2"/></svg>
                  <span></span>
                </div>
              </div>
              <div class="field-row">
                <div class="form-group">
                  <label class="form-label" for="settings-username">用户名</label>
                  <input class="field-input" id="settings-username" name="username" type="text" spellcheck="false" autocomplete="off" placeholder="FnCal 用户名">
                </div>
                <div class="form-group">
                  <label class="form-label" for="settings-password">CalDAV 密码</label>
                  <input class="field-input" id="settings-password" name="password" type="password" autocomplete="off" placeholder="CalDAV 密码或应用专用密码">
                </div>
              </div>
              <div class="warn-note" id="settings-password-reentry" hidden>
                <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4 3.5 19h17L12 4Z"/><path d="M12 9.5v4.5M12 16.7v.2"/></svg>
                <span>系统安全存储不可用，旧版保存的明文密码已清除。请重新输入 CalDAV 密码并保存；桌面端不再以 base64 等可逆方式保存密码。</span>
              </div>
              <div class="warn-note" id="settings-http-warning" hidden>
                <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4 3.5 19h17L12 4Z"/><path d="M12 9.5v4.5M12 16.7v.2"/></svg>
                <span>当前使用 HTTP，用户名和密码会以明文在网络中传输。建议只在可信局域网使用，或为 FnCal 配置 HTTPS。</span>
              </div>
              <label class="check-row">
                <input type="checkbox" id="settings-insecure">
                <span class="check-copy">
                  <span class="check-title">信任自签名或自定义 HTTPS 证书</span>
                  <span class="check-hint">仅当 FnCal 使用自签名证书时开启。开启后不校验 TLS 证书，存在中间人攻击风险；建议优先在 Windows 中信任该证书。</span>
                </span>
              </label>
              <div class="warn-note" id="settings-insecure-warning" hidden>
                <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4 3.5 19h17L12 4Z"/><path d="M12 9.5v4.5M12 16.7v.2"/></svg>
                <span>已关闭 TLS 证书校验：连接可能被中间人监听或篡改。仅建议在可信网络中连接自己控制的自签名证书服务器，并在证书受信任后关闭此选项。</span>
              </div>
              <div class="test-row">
                <button type="button" class="btn btn-secondary" id="settings-test">
                  <span class="btn-spinner dark"></span><span class="btn-label">测试连接</span>
                </button>
                <span class="field-hint">测试不会保存设置</span>
              </div>
              <div class="test-result" id="settings-test-result" role="status"></div>
              <div class="modal-error" id="settings-error" role="alert"></div>
              <div class="connection-actions">
                <span class="field-hint">只有修改连接相关设置才需要保存并连接；保存后会重新同步日程与任务。</span>
                <button type="submit" class="btn btn-primary" id="settings-save">
                  <span class="btn-spinner"></span><span class="btn-label">保存并连接</span>
                </button>
              </div>
            </form>
          </section>

          <section class="settings-section" id="settings-appearance" aria-label="外观">
            <div class="section-caption">外观</div>
            <div class="form-group">
              <span class="form-label" id="settings-theme-label">界面主题</span>
              <div class="appearance-themes" role="radiogroup" aria-labelledby="settings-theme-label">
                <label class="appearance-theme-option"><input type="radio" name="appearance-theme" value="system"><span>跟随系统</span></label>
                <label class="appearance-theme-option"><input type="radio" name="appearance-theme" value="light"><span>浅色</span></label>
                <label class="appearance-theme-option"><input type="radio" name="appearance-theme" value="dark"><span>深色</span></label>
              </div>
              <div class="field-hint">跟随系统会随 Windows 的浅色或深色模式自动切换。</div>
            </div>
            <div class="form-group">
              <label class="form-label" for="settings-opacity">界面透明度 <span class="form-label-note" id="settings-opacity-value">94%</span></label>
              <input class="appearance-range" id="settings-opacity" type="range" min="70" max="100" step="1" value="94">
              <div class="field-hint">数值越低背景越通透；文字、图标和按钮保持不透明，自动切换主题时颜色与可读性保持稳定。</div>
            </div>
          </section>

          <section class="settings-section" id="settings-calendar" aria-label="日历与启动">
            <div class="section-caption">日历与启动</div>
            <div class="field-row">
              <div class="form-group">
                <label class="form-label" for="settings-week">一周开始</label>
                <select class="field-select" id="settings-week">
                  <option value="1">周一</option>
                  <option value="0">周日</option>
                </select>
              </div>
              <div class="form-group">
                <span class="form-label">同步方式</span>
                <div class="field-hint sync-policy-note">启动时读取本地缓存，随后每 5 分钟自动同步一次；写入后只增量更新发生变化的日历（优先使用 CalDAV sync-collection / ctag，服务器不支持时自动回退全量同步）。需要立即更新时可点击顶部刷新按钮或按 F5。</div>
              </div>
            </div>
            <label class="check-row">
              <input type="checkbox" id="settings-startup">
              <span class="check-copy">
                <span class="check-title">开机自动启动</span>
                <span class="check-hint">登录 Windows 后自动在桌面显示 FnCal 小部件。</span>
              </span>
            </label>
            <label class="check-row">
              <input type="checkbox" id="settings-show-week">
              <span class="check-copy">
                <span class="check-title">显示周次</span>
                <span class="check-hint">在日期区域显示 ISO 周次；关闭后日历自动占满整行，设置即时生效并在重启后保留。</span>
              </span>
            </label>
            <label class="check-row">
              <input type="checkbox" id="settings-show-agenda">
              <span class="check-copy">
                <span class="check-title">显示右侧当日清单</span>
                <span class="check-hint">默认关闭，月历铺满整个小部件；关闭时点击日期、+N 或右键“查看当日事项”可临时查看当天清单。开启后在右侧常驻显示。</span>
              </span>
            </label>
          </section>
        </div>
        <div class="modal-foot">
          <div class="foot-left">
            <button type="button" class="foot-link" id="settings-open-fncal" hidden>打开 FnCal 网页</button>
            <span class="version-tag"></span>
          </div>
          <div class="foot-actions">
            <button type="button" class="btn btn-secondary" data-close-modal>关闭</button>
          </div>
        </div>
      </div>`;
    modal.innerHTML = html;
    backdrop.appendChild(modal);

    const q = (sel) => modal.querySelector(sel);
    const urlInput = q('#settings-url');
    const userInput = q('#settings-username');
    const pwInput = q('#settings-password');
    const insecureInput = q('#settings-insecure');
    const weekSelect = q('#settings-week');
    const startupInput = q('#settings-startup');
    const showWeekInput = q('#settings-show-week');
    const showAgendaInput = q('#settings-show-agenda');
    const themeInputs = [...modal.querySelectorAll('input[name="appearance-theme"]')];
    const opacityInput = q('#settings-opacity');
    const opacityValue = q('#settings-opacity-value');
    const httpWarn = q('#settings-http-warning');
    const insecureWarn = q('#settings-insecure-warning');
    const reentryWarn = q('#settings-password-reentry');
    const versionWarn = q('#settings-server-version-warning');
    const form = q('#settings-form');

    urlInput.value = defaults.serverUrl;
    userInput.value = defaults.username;
    pwInput.value = '';
    if (defaults.passwordReentryRequired) pwInput.placeholder = '请重新输入 CalDAV 密码';
    reentryWarn.hidden = !defaults.passwordReentryRequired;
    const stateVersionNotice = app.state && app.state.serverVersionNotice;
    if (stateVersionNotice && stateVersionNotice.level !== 'ok' && stateVersionNotice.message) {
      versionWarn.hidden = false;
      versionWarn.querySelector('span').textContent = stateVersionNotice.message;
    }
    insecureInput.checked = defaults.allowInsecure;
    startupInput.checked = defaults.launchAtStartup;
    showWeekInput.checked = defaults.showWeek;
    showAgendaInput.checked = defaults.showAgenda;
    weekSelect.value = String(defaults.weekStart);
    for (const input of themeInputs) input.checked = input.value === defaults.theme;
    opacityInput.value = String(defaults.opacity);
    opacityValue.textContent = `${defaults.opacity}%`;

    const previewAppearance = async (persist) => {
      const theme = (themeInputs.find((input) => input.checked) || { value: 'system' }).value;
      const opacity = Math.min(100, Math.max(70, Math.round(Number(opacityInput.value) || 94)));
      const showWeek = showWeekInput.checked;
      const showAgenda = showAgendaInput.checked;
      opacityValue.textContent = `${opacity}%`;
      applyAppearance({ theme, opacity, showWeek, showAgenda });
      if (!persist) return;
      try {
        const result = await api.setAppearance({ theme, opacity, showWeek, showAgenda });
        if (result && result.ok && result.state && app.state) {
          app.state.appearance = result.state.appearance;
          if (app.state.config) app.state.config.appearance = { ...result.state.appearance };
          applyAppearance();
        } else {
          throw new Error('appearance save rejected');
        }
      } catch (err) {
        showToast('外观设置保存失败，请重试');
        const saved = (app.state && app.state.appearance) || { theme: 'system', opacity: 94, showWeek: true, showAgenda: false };
        for (const input of themeInputs) input.checked = input.value === saved.theme;
        const savedOpacity = Math.min(100, Math.max(70, Math.round(Number(saved.opacity) || 94)));
        opacityInput.value = String(savedOpacity);
        opacityValue.textContent = `${savedOpacity}%`;
        showWeekInput.checked = saved.showWeek !== false;
        showAgendaInput.checked = saved.showAgenda === true;
        applyAppearance(saved);
      }
    };
    for (const input of themeInputs) input.addEventListener('change', () => { previewAppearance(true); });
    opacityInput.addEventListener('input', () => { previewAppearance(false); });
    opacityInput.addEventListener('change', () => { previewAppearance(true); });
    showWeekInput.addEventListener('change', () => { previewAppearance(true); });
    showAgendaInput.addEventListener('change', () => { previewAppearance(true); });

    weekSelect.addEventListener('change', async () => {
      const value = Number(weekSelect.value) === 0 ? 0 : 1;
      if (value === viewWeekStart()) return;
      weekSelect.disabled = true;
      try {
        const result = await api.setPreferences({ weekStart: value });
        if (!result || !result.ok || !result.state) {
          throw new Error(result && result.error ? result.error : 'preferences save rejected');
        }
        applyState(result.state);
      } catch (err) {
        weekSelect.value = String(viewWeekStart());
        showToast('日历设置保存失败，请重试');
      } finally {
        weekSelect.disabled = false;
      }
    });
    startupInput.addEventListener('change', async () => {
      const value = startupInput.checked;
      startupInput.disabled = true;
      try {
        const result = await api.setLaunchAtStartup(value);
        if (!result || !result.ok || !result.state) {
          throw new Error(result && result.error ? result.error : 'startup save rejected');
        }
        applyState(result.state);
      } catch (err) {
        startupInput.checked = !value;
        showToast('启动设置保存失败，请重试');
      } finally {
        startupInput.disabled = false;
      }
    });

    const updateHttpWarning = () => {
      const value = urlInput.value.trim().toLowerCase();
      httpWarn.hidden = !value.startsWith('http://');
    };
    const updateInsecureWarning = () => {
      insecureWarn.hidden = !insecureInput.checked;
    };
    updateHttpWarning();
    updateInsecureWarning();
    insecureInput.addEventListener('change', () => { updateInsecureWarning(); modalError(''); });
    urlInput.addEventListener('input', () => { updateHttpWarning(); modalError(''); urlInput.classList.remove('has-error'); });

    els.modalRoot.replaceChildren(backdrop);
    app.modal = {
      open: true, busy: false, testBusy: false, root: backdrop,
      opener: document.activeElement, savedConfig: cfg,
    };
    refreshModalSavedState();

    const collectConnection = () => ({
      serverUrl: urlInput.value.trim(),
      username: userInput.value.trim(),
      password: pwInput.value,
      allowInsecure: insecureInput.checked,
    });

    const closeModal = () => {
      if (!app.modal || app.modal.busy || app.modal.testBusy) return;
      const opener = app.modal.opener;
      app.modal = null;
      els.modalRoot.replaceChildren();
      if (opener && opener.isConnected) {
        try { opener.focus({ preventScroll: true }); } catch { /* ignore */ }
      }
    };
    app.modal.close = closeModal;

    modal.querySelectorAll('[data-close-modal]').forEach((btn) => btn.addEventListener('click', closeModal));
    backdrop.addEventListener('mousedown', (event) => {
      if (event.target === backdrop) closeModal();
    });
    const openFnBtn = q('#settings-open-fncal');
    openFnBtn.addEventListener('click', () => {
      const cfgNow = app.state && app.state.config;
      if (cfgNow && cfgNow.serverUrl) openExternalUrl(cfgNow.serverUrl);
    });

    q('#settings-test').addEventListener('click', async () => {
      if (!app.modal || app.modal.busy || app.modal.testBusy) return;
      modalError('');
      const payload = collectConnection();
      if (!payload.serverUrl) {
        urlInput.classList.add('has-error');
        urlInput.focus();
        setTestResult('error', '请先填写服务器地址。');
        return;
      }
      if (!payload.username) {
        userInput.classList.add('has-error');
        userInput.focus();
        setTestResult('error', '请先填写用户名。');
        return;
      }
      const saved = app.modal.savedConfig;
      const canReusePassword = Boolean(saved && saved.hasPassword && !defaults.passwordReentryRequired
        && !payload.password && saved.serverUrl === payload.serverUrl && saved.username === payload.username);
      if (!payload.password && !canReusePassword) {
        pwInput.classList.add('has-error');
        pwInput.focus();
        setTestResult('error', '请填写 CalDAV 密码。');
        return;
      }
      setTestResult('pending', '正在连接并发现日历…');
      setModalBusy('test', true);
      let result;
      try { result = await api.testConnection(payload); }
      catch (err) { result = { ok: false, error: err && err.message ? err.message : String(err) }; }
      if (!app.modal || !app.modal.root.isConnected) return;
      setModalBusy('test', false);
      if (result && result.ok) {
        setTestResult('success', '', result.calendars || [], { serverVersion: result.serverVersion });
      } else {
        setTestResult('error', `连接失败：${result && result.error ? result.error : '未知错误'}`);
      }
    });

    userInput.addEventListener('input', () => { userInput.classList.remove('has-error'); modalError(''); });
    pwInput.addEventListener('input', () => { pwInput.classList.remove('has-error'); modalError(''); });

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!app.modal || app.modal.busy || app.modal.testBusy) return;
      modalError('');
      const payload = collectConnection();
      if (!payload.serverUrl) {
        urlInput.classList.add('has-error'); urlInput.focus();
        modalError('请填写 FnCal 服务器地址。');
        return;
      }
      if (!payload.username) {
        userInput.classList.add('has-error'); userInput.focus();
        modalError('请填写用户名。');
        return;
      }
      const saved = app.modal.savedConfig;
      if (!payload.password && !(saved && saved.hasPassword && !defaults.passwordReentryRequired)) {
        pwInput.classList.add('has-error'); pwInput.focus();
        modalError('请填写 CalDAV 密码。');
        return;
      }
      payload.__range = getViewRange();
      setModalBusy('save', true);
      setTestResult('pending', '正在保存并同步第一份日程…');
      let result;
      try { result = await api.saveConfig(payload); }
      catch (err) { result = { ok: false, error: err && err.message ? err.message : String(err) }; }
      if (!app.modal || !app.modal.root.isConnected) return;
      setModalBusy('save', false);
      if (result && result.ok) {
        applyState(result.state);
        if (app.modal) app.modal.savedConfig = result.state ? result.state.config : null;
        const sync = result.state ? result.state.sync : null;
        if (sync && sync.status === 'ok') {
          const count = Array.isArray(result.state.items) ? result.state.items.length : 0;
          setTestResult('success', '');
          const close = app.modal.close;
          app.modal.busy = false;
          close();
          showToast(count > 0 ? `已连接 FnCal，同步到 ${count} 项` : '已连接 FnCal');
        } else {
          const msg = sync && sync.error ? sync.error : '服务器没有返回同步结果';
          setTestResult('error', '');
          modalError(`设置已保存，但同步失败：${msg}`);
          pwInput.placeholder = '已保存，留空则不修改';
          pwInput.value = '';
          modal.querySelector('#settings-test-result').className = 'test-result';
        }
      } else {
        const msg = result && result.error ? result.error : '保存失败';
        setTestResult('pending', '');
        q('#settings-test-result').className = 'test-result';
        modalError(msg);
      }
    });

    // Keep keyboard focus inside the modal while tabbing.
    modal.addEventListener('keydown', (event) => {
      if (event.key !== 'Tab') return;
      const focusables = [...modal.querySelectorAll('button, input, select')].filter((el) => !el.disabled && !el.hidden && el.offsetParent !== null);
      if (focusables.length === 0) return;
      const first = focusables[0], last = focusables[focusables.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    });

    setTimeout(() => {
      if (!app.modal) return;
      if (defaults.serverUrl) userInput.focus();
      else urlInput.focus();
    }, 20);
  }

  /* ------------------------------------------------------------------ */
  /* Events                                                              */
  /* ------------------------------------------------------------------ */

  function bindResizeHandles() {
    const root = document.getElementById('resize-handles');
    if (!root || !api || !api.beginResize) return;
    const directions = ['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se'];
    const handles = new Map();
    for (const dir of directions) {
      const handle = createEl('div', `resize-handle resize-handle--${dir}`);
      handle.dataset.resize = dir;
      handles.set(dir, handle);
      root.appendChild(handle);
    }
    let active = null;
    const finish = () => {
      if (!active) return;
      const { handle, pointerId } = active;
      active = null;
      api.endResize();
      try { if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId); } catch { /* released */ }
    };
    for (const [dir, handle] of handles) {
      handle.addEventListener('pointerdown', (event) => {
        if (event.button !== 0 || !event.isPrimary || active) return;
        event.preventDefault();
        event.stopPropagation();
        active = { dir, handle, pointerId: event.pointerId };
        try { handle.setPointerCapture(event.pointerId); } catch { /* keep window-level fallback */ }
        api.beginResize(dir);
      });
      handle.addEventListener('pointermove', (event) => {
        if (active && event.pointerId === active.pointerId) {
          event.preventDefault();
          api.updateResize();
        }
      });
      handle.addEventListener('pointerup', finish);
      handle.addEventListener('pointercancel', finish);
      handle.addEventListener('lostpointercapture', finish);
      handle.addEventListener('dragstart', (event) => event.preventDefault());
    }
    window.addEventListener('blur', finish);
    window.addEventListener('pointerup', finish, true);
    window.addEventListener('pointercancel', finish, true);
  }

  function handleGridClick(event) {
    if (!app.state) return;
    const chip = event.target.closest('.chip');
    if (chip) {
      if (app.dragSuppressUntil && performance.now() < app.dragSuppressUntil) {
        app.dragSuppressUntil = 0;
        return;
      }
      openItemPopover(chip.dataset.itemId, chip);
      return;
    }
    const more = event.target.closest('.more-btn');
    if (more) {
      const date = parseDateKey(more.dataset.moreDate);
      if (date) selectDate(date);
      return;
    }
    const cell = event.target.closest('.day');
    const date = cell ? parseDateKey(cell.dataset.date) : null;
    if (date) selectDate(date);
  }

  /* ------------------------------------------------------------------ */
  /* Drag a task or event to another day                                 */
  /* ------------------------------------------------------------------ */

  function dragDateLabel(key) {
    return `${Number(key.slice(5, 7))}月${Number(key.slice(8, 10))}日`;
  }

  function clearDropHighlight() {
    if (!els.grid) return;
    els.grid.querySelectorAll('.day--drop-target').forEach((cell) => cell.classList.remove('day--drop-target'));
  }

  function updateDragTarget(drag, x, y) {
    clearDropHighlight();
    const direct = document.elementFromPoint(x, y);
    const cell = direct && direct.closest ? direct.closest('.day') : null;
    const key = cell && cell.dataset.date && app.buckets.has(cell.dataset.date) ? cell.dataset.date : null;
    drag.targetKey = key;
    if (cell && key) cell.classList.add('day--drop-target');
    if (drag.hint) {
      drag.hint.textContent = !key ? '松开取消' : key === drag.sourceKey ? '原日期 · 松开取消' : `移至 ${dragDateLabel(key)}`;
      drag.hint.classList.toggle('drag-ghost-date--cancel', !key || key === drag.sourceKey);
    }
  }

  function startDragging(drag, event) {
    drag.moved = true;
    drag.lastX = event.clientX;
    drag.lastY = event.clientY;
    try { drag.chip.setPointerCapture(drag.pointerId); drag.captured = true; } catch { /* window listeners still work */ }
    drag.chip.classList.add('chip--dragging');
    if (els.gridWrap) els.gridWrap.classList.add('is-dragging');
    document.body.classList.add('is-dragging-item');
    closeTransient();
    const ghost = drag.chip.cloneNode(true);
    ghost.classList.remove('chip--dragging');
    ghost.classList.add('drag-ghost');
    ghost.removeAttribute('data-item-id');
    ghost.setAttribute('aria-hidden', 'true');
    ghost.tabIndex = -1;
    const hint = document.createElement('span');
    hint.className = 'drag-ghost-date';
    hint.textContent = '拖动改期';
    ghost.appendChild(hint);
    document.body.appendChild(ghost);
    drag.ghost = ghost;
    drag.hint = hint;
    const rect = drag.chip.getBoundingClientRect();
    ghost.style.width = `${Math.min(270, Math.max(184, rect.width + 24))}px`;
    drag.offsetX = Math.min(44, Math.max(16, event.clientX - rect.left));
    drag.offsetY = Math.min(22, Math.max(12, event.clientY - rect.top));
    moveDragGhost(drag, event.clientX, event.clientY);
    updateDragTarget(drag, event.clientX, event.clientY);
  }

  function moveDragGhost(drag, x, y) {
    if (!drag.ghost) return;
    drag.ghost.style.transform = `translate3d(${Math.round(x - drag.offsetX)}px, ${Math.round(y - drag.offsetY)}px, 0) rotate(-1.4deg) scale(1.025)`;
  }

  function cleanupDrag(drag) {
    clearDropHighlight();
    if (drag.chip) {
      drag.chip.classList.remove('chip--dragging');
      if (drag.captured) { try { drag.chip.releasePointerCapture(drag.pointerId); } catch { /* already released */ } }
    }
    if (drag.ghost) drag.ghost.remove();
    if (els.gridWrap) els.gridWrap.classList.remove('is-dragging');
    document.body.classList.remove('is-dragging-item');
  }

  async function commitReschedule(item, targetDate) {
    const result = await sendMutation({
      action: 'reschedule', kind: item.kind, itemId: item.id, targetDate,
    });
    if (result && result.ok) {
      if (result.message) showToast(result.message);
    } else {
      showToast(`改期失败：${(result && result.error) || '请稍后重试'}`);
    }
    return result;
  }

  function finishChipDrag(event, { cancelled = false } = {}) {
    const drag = app.drag;
    if (!drag || (event && event.pointerId !== undefined && event.pointerId !== drag.pointerId)) return;
    if (event && drag.moved && !cancelled) updateDragTarget(drag, event.clientX, event.clientY);
    app.drag = null;
    cleanupDrag(drag);
    const deferred = app.deferredState;
    app.deferredState = null;
    const item = drag.moved ? findItemById(drag.itemId) : null;
    const target = drag.targetKey;
    const dropped = Boolean(!cancelled && drag.moved && item && target && target !== drag.sourceKey);
    if (dropped) {
      // The pointerup that ends a drag can still synthesize a click on the
      // original button. Consume that one click without affecting later taps.
      app.dragSuppressUntil = performance.now() + 350;
      // Drop any pre-mutation snapshot from a background retry. The mutation
      // itself returns the authoritative optimistic state from the outbox.
      commitReschedule(item, target);
    } else if (deferred) {
      applyState(deferred);
    }
  }

  function handleChipPointerDown(event) {
    if (!event.isPrimary || event.button !== 0 || app.drag || !app.state) return;
    const chip = event.target.closest ? event.target.closest('.chip[data-item-id]') : null;
    const cell = chip ? chip.closest('.day[data-date]') : null;
    const item = chip ? findItemById(chip.dataset.itemId) : null;
    if (!item || !cell) return;
    if (itemActionRestriction(item, 'edit')) return;
    // Pointer capture begins only after movement passes a small threshold, so
    // ordinary clicks keep their native button behavior.
    app.drag = {
      pointerId: event.pointerId, chip, itemId: chip.dataset.itemId, sourceKey: cell.dataset.date,
      startX: event.clientX, startY: event.clientY, lastX: event.clientX, lastY: event.clientY,
      moved: false, captured: false, targetKey: null, ghost: null, hint: null,
    };
  }

  function handleChipPointerMove(event) {
    const drag = app.drag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    drag.lastX = event.clientX;
    drag.lastY = event.clientY;
    if (!drag.moved) {
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (dx * dx + dy * dy < 49) return;
      startDragging(drag, event);
    }
    event.preventDefault();
    moveDragGhost(drag, event.clientX, event.clientY);
    updateDragTarget(drag, event.clientX, event.clientY);
  }

  function handleChipPointerUp(event) {
    if (app.drag && event.pointerId === app.drag.pointerId) finishChipDrag(event);
  }

  function handleChipPointerCancel(event) {
    if (app.drag && event.pointerId === app.drag.pointerId) finishChipDrag(event, { cancelled: true });
  }

  function bindChipDrag() {
    if (!els.grid) return;
    els.grid.addEventListener('pointerdown', handleChipPointerDown);
    window.addEventListener('pointermove', handleChipPointerMove, { passive: false });
    window.addEventListener('pointerup', handleChipPointerUp, true);
    window.addEventListener('pointercancel', handleChipPointerCancel, true);
    window.addEventListener('keydown', (event) => {
      if (app.drag && event.key === 'Escape') {
        event.preventDefault();
        finishChipDrag(null, { cancelled: true });
      }
    });
    window.addEventListener('blur', () => {
      if (app.drag) finishChipDrag(null, { cancelled: true });
    });
  }

  function handleGridContextMenu(event) {
    const cell = event.target.closest('.day');
    if (!cell) return;
    event.preventDefault();
    const date = parseDateKey(cell.dataset.date);
    if (date) openContextMenu(date, event.clientX, event.clientY);
  }

  function handleGridKeydown(event) {
    if (!event.target.classList || !event.target.classList.contains('date-btn')) return;
    let delta = 0;
    if (event.key === 'ArrowLeft') delta = -1;
    else if (event.key === 'ArrowRight') delta = 1;
    else if (event.key === 'ArrowUp') delta = -7;
    else if (event.key === 'ArrowDown') delta = 7;
    else if (event.key === 'Home') delta = -(new Date().getDay() - viewWeekStart() + 7) % 7;
    else if (event.key === 'End') {
      const day = new Date().getDay();
      delta = 6 - ((day - viewWeekStart() + 7) % 7);
    }
    if (!delta) return;
    event.preventDefault();
    const cell = event.target.closest('.day');
    const cur = cell ? parseDateKey(cell.dataset.date) : null;
    if (!cur) return;
    const next = addDays(cur, delta);
    const key = dateKey(next);
    app.focusKey = key;
    if (app.buckets.has(key)) {
      selectDate(next, { navigate: false, openDay: false });
      const target = els.grid.querySelector(`.day[data-date="${key}"] .date-btn`);
      if (target) target.focus();
    } else {
      setViewToDate(next, { close: true });
      requestAnimationFrame(() => {
        const target = els.grid.querySelector(`.day[data-date="${key}"] .date-btn`);
        if (target) target.focus();
      });
    }
  }

  function bindEvents() {
    bindResizeHandles();
    els.prevBtn.addEventListener('click', () => shiftMonth(-1));
    els.nextBtn.addEventListener('click', () => shiftMonth(1));
    els.todayBtn.addEventListener('click', goToday);
    els.newBtn.addEventListener('click', () => {
      if (!app.state || !app.state.configured) { openSettingsModal(); return; }
      const preferred = (app.focusKey && parseDateKey(app.focusKey)) || new Date();
      openEditorModal({ date: preferred });
    });

    els.pinBtn.addEventListener('click', async () => {
      if (!app.state || !app.state.configured) { openSettingsModal(); return; }
      const nextValue = !(app.state.config && app.state.config.pinned);
      try {
        const res = await api.setPinned(nextValue);
        if (res && res.state) applyState(res.state);
        if (res && !res.ok) showToast('无法更改置顶状态');
      } catch (err) { showToast('无法更改置顶状态'); }
    });
    if (els.lockBtn) {
      els.lockBtn.addEventListener('click', async () => {
        if (!api || typeof api.setLocked !== 'function') return;
        const nextValue = !(app.state && app.state.locked);
        try {
          const res = await api.setLocked(nextValue);
          if (res && res.state) applyState(res.state);
          if (res && !res.ok) showToast('无法更改锁定状态');
        } catch (err) { showToast('无法更改锁定状态'); }
      });
    }
    els.refreshBtn.addEventListener('click', () => {
      if (!app.state || !app.state.configured) { openSettingsModal(); return; }
      syncCurrentView('manual');
    });
    if (els.menuSettingsBtn) {
      els.menuSettingsBtn.addEventListener('click', () => { closeMoreMenu(false); openSettingsModal(); });
    }
    els.hideBtn.addEventListener('click', () => {
      if (!api) return;
      if (app.state && app.state.trayReady === false) {
        showToast('系统托盘不可用，暂时无法隐藏窗口');
        return;
      }
      api.hideWindow();
    });
    els.welcomeConnect.addEventListener('click', openSettingsModal);
    if (els.moreBtn && els.moreMenu) {
      const toggleMoreMenu = () => {
        const opening = els.moreMenu.hidden;
        if (opening) { closeContext(); closePopover(false); }
        setMoreMenuOpen(opening);
      };
      els.moreBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        toggleMoreMenu();
      });
      els.moreBtn.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        event.stopPropagation();
        toggleMoreMenu();
      });
      els.moreMenu.addEventListener('contextmenu', (event) => event.preventDefault());
      els.moreMenu.addEventListener('click', (event) => {
        if (event.target.closest('.more-item')) closeMoreMenu(false);
      });
    }

    els.bannerRetry.addEventListener('click', () => {
      if (app.state && app.state.configured) syncCurrentView('banner');
      else openSettingsModal();
    });
    els.bannerSettings.addEventListener('click', openSettingsModal);

    els.grid.addEventListener('click', handleGridClick);
    els.grid.addEventListener('contextmenu', handleGridContextMenu);
    els.grid.addEventListener('keydown', handleGridKeydown);
    bindChipDrag();
    els.grid.addEventListener('focusin', (event) => {
      if (event.target.classList && event.target.classList.contains('date-btn')) {
        app.focusKey = event.target.dataset.date || app.focusKey;
      }
    });
    bindCalendarScroll();

    const bindAgendaInteractions = (container) => {
      if (!container) return;
      container.addEventListener('click', (event) => {
        const check = event.target.closest('.agenda-item-check');
        if (check) {
          event.preventDefault();
          event.stopPropagation();
          toggleTaskComplete(check.dataset.itemId);
          return;
        }
        const row = event.target.closest('.agenda-item');
        if (row) openItemPopover(row.dataset.itemId, row);
      });
      container.addEventListener('keydown', (event) => {
        const row = event.target.closest('.agenda-item');
        if (!row || event.target !== row) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          openItemPopover(row.dataset.itemId, row);
        }
      });
    };
    bindAgendaInteractions(els.agendaPanel);
    // The on-demand day popover reuses the same agenda rows outside the pane.
    bindAgendaInteractions(els.popoverRoot);

    document.addEventListener('pointerdown', (event) => {
      const insideMore = Boolean(event.target.closest && event.target.closest('.more-wrap'));
      if (insideMore) return;
      closeMoreMenu(false);
      if (event.button === 2) { closePopover(false); closeContext(); return; }
      if (event.target.closest('.popover') || event.target.closest('.context-menu') || event.target.closest('.modal')) return;
      closeTransient();
    }, true);
    document.addEventListener('contextmenu', (event) => {
      if (event.target.closest && event.target.closest('.more-wrap')) return;
      closeMoreMenu(false);
    }, true);
    window.addEventListener('blur', () => { closeMoreMenu(false); });

    window.addEventListener('keydown', (event) => {
      if (event.defaultPrevented) return;
      if (event.key === 'Escape' && app.drag && app.drag.moved) {
        event.preventDefault();
        finishChipDrag(null, { cancelled: true });
        return;
      }
      const modalOpen = Boolean(app.modal && app.modal.open);
      if (event.key === 'Escape') {
        if (modalOpen) { if (app.modal.close) app.modal.close(); return; }
        if (els.moreMenu && !els.moreMenu.hidden) { closeMoreMenu(true); return; }
        if (els.popoverRoot.childElementCount > 0) { closePopover(true); return; }
        if (els.contextRoot.childElementCount > 0) { closeContext(); return; }
      }
      if (event.key === 'F5') {
        event.preventDefault();
        if (app.state && app.state.configured) syncCurrentView('manual');
        else openSettingsModal();
        return;
      }
      if (modalOpen || els.popoverRoot.childElementCount > 0) return;
      const tag = event.target && event.target.tagName ? event.target.tagName.toLowerCase() : '';
      if (tag === 'input' || tag === 'select' || tag === 'textarea') return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === 'ArrowLeft') { event.preventDefault(); shiftMonth(-1); }
      else if (event.key === 'ArrowRight') { event.preventDefault(); shiftMonth(1); }
    });

    window.addEventListener('resize', () => {
      const node = els.popoverRoot.firstElementChild;
      if (node) closePopover(false);
      closeContext();
      applyLayout();
      renderGrid();
      renderAgendaPanel();
    });

    let resizeRaf = null;
    if ('ResizeObserver' in window) {
      const ro = new ResizeObserver(() => {
        if (resizeRaf) cancelAnimationFrame(resizeRaf);
        resizeRaf = requestAnimationFrame(() => {
          resizeRaf = null;
          applyLayout();
          renderGrid();
          renderAgendaPanel();
          refreshDayPopover();
        });
      });
      ro.observe(els.gridWrap);
    }

    if (api && api.onStateChanged) {
      api.onStateChanged((next) => applyState(next));
    }
    if (api && api.onToast) {
      api.onToast((message) => { if (message) showToast(String(message)); });
    }
    try {
      window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
        const preference = app.state && app.state.appearance && app.state.appearance.theme;
        if (!preference || preference === 'system') applyAppearance();
      });
    } catch { /* older runtime */ }
    if (api && api.onOpenSettings) {
      api.onOpenSettings(() => openSettingsModal());
    }
  }

  boot();
})();
