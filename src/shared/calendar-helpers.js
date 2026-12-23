(function initFnCalCalendarHelpers(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.FnCalCalendarHelpers = api;
})(typeof window !== 'undefined' ? window : null, function buildFnCalCalendarHelpers() {
  'use strict';

  function addDays(date, count) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() + count);
  }

  function itemSortKey(item, dayStartMs) {
    if (item.allDay) return dayStartMs + (item.kind === 'task' ? 0 : 0.5);
    const start = Number(item.startMs);
    return Number.isFinite(start) ? start : dayStartMs + 0.75;
  }

  // Sorting depends only on cached item fields, never on animation state, so
  // the same rule survives a re-render, refresh or application restart.
  function sortDayItems(items, dayStartMs) {
    return items.slice().sort((a, b) => {
      const aDone = a.kind === 'task' && Boolean(a.completed);
      const bDone = b.kind === 'task' && Boolean(b.completed);
      if (aDone !== bDone) return aDone ? 1 : -1;
      const diff = itemSortKey(a, dayStartMs) - itemSortKey(b, dayStartMs);
      if (diff !== 0) return diff;
      if (a.kind !== b.kind) return a.kind === 'task' ? -1 : 1;
      return String(a.title || '').localeCompare(String(b.title || ''), 'zh-Hans-CN');
    });
  }

  // ISO-8601: Monday is the first day of a week; the week containing the
  // year's first Thursday is week 1. Calendar dates are converted to UTC so
  // a local daylight-saving transition cannot shift the result by a day.
  function isoWeekInfo(date) {
    const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
    const weekday = d.getUTCDay() || 7;
    d.setUTCDate(d.getUTCDate() + 4 - weekday);
    const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
    const week = Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
    return { week, weekYear: d.getUTCFullYear() };
  }

  function weekMondayInRow(rowStart, weekStart) {
    // Display ranges may start on Sunday, but an ISO week always starts on
    // Monday. A Monday-first row already begins on its ISO Monday.
    return addDays(rowStart, weekStart === 0 ? 1 : 0);
  }

  return { addDays, itemSortKey, sortDayItems, isoWeekInfo, weekMondayInRow };
});
