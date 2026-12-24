(function initFnCalCalendarHelpers(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.FnCalCalendarHelpers = api;
})(typeof window !== 'undefined' ? window : null, function buildFnCalCalendarHelpers() {
  'use strict';

  const FNCAL_MIN_VERSION = '1.0.25';
  const FNCAL_RECOMMENDED_VERSION = '1.0.27';
  const CLIENT_UID_SUFFIX = '@fncal-desktop';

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
    // Monday. A Monday-first row already begins at its ISO Monday.
    return addDays(rowStart, weekStart === 0 ? 1 : 0);
  }

  function compareVersions(a, b) {
    const parse = (value) => String(value || '').trim().replace(/^v/i, '').split(/[.+-]/)
      .map((part) => Number.parseInt(part, 10)).map((n) => (Number.isFinite(n) ? n : 0));
    const left = parse(a);
    const right = parse(b);
    for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
      const diff = (left[i] || 0) - (right[i] || 0);
      if (diff !== 0) return diff > 0 ? 1 : -1;
    }
    return 0;
  }

  function fncalVersionNotice(version) {
    const value = String(version || '').trim().replace(/^v/i, '');
    if (!/^\d+(?:\.\d+)*$/.test(value)) return null;
    if (compareVersions(value, FNCAL_MIN_VERSION) < 0) {
      return {
        level: 'error',
        version: value,
        message: `当前 FnCal ${value} 版本过旧：桌面端新建日程/任务使用 ${CLIENT_UID_SUFFIX} UID，FnCal 1.0.24 及更早会拒绝，请升级到 ${FNCAL_MIN_VERSION} 或以上（建议 ${FNCAL_RECOMMENDED_VERSION}）。`,
      };
    }
    if (compareVersions(value, FNCAL_RECOMMENDED_VERSION) < 0) {
      return {
        level: 'recommend',
        version: value,
        message: `当前 FnCal ${value} 可用；建议升级到 ${FNCAL_RECOMMENDED_VERSION}（完善共享日历权限与增量同步）。`,
      };
    }
    return { level: 'ok', version: value, message: `FnCal ${value}` };
  }

  function calendarAccess(cal) {
    const source = cal && typeof cal === 'object' ? cal : {};
    const privileges = Array.isArray(source.privileges)
      ? source.privileges.map((item) => String(item || '').toLowerCase())
      : [];
    const privilegesKnown = source.privilegesKnown === true
      || (source.privilegesKnown !== false && privileges.length > 0);
    const shared = Boolean(source.shared);
    const hasWrite = privileges.includes('write') || privileges.includes('write-properties');
    const hasWriteContent = privileges.includes('write-content');
    const hasBind = privileges.includes('bind');
    const hasUnbind = privileges.includes('unbind');
    let canRead = true;
    let canEdit = true;
    let canCreate = true;
    let canDelete = true;
    let canChangeRecurrence = true;
    let permission = source.permission === 'read-only' || source.permission === 'read-write' || source.permission === 'owner'
      ? source.permission
      : 'owner';
    if (privilegesKnown) {
      canRead = privileges.includes('read') || hasWrite || hasWriteContent;
      canEdit = hasWriteContent || hasWrite;
      if (shared) {
        canCreate = false;
        canDelete = false;
        canChangeRecurrence = false;
        permission = canEdit ? 'read-write' : 'read-only';
      } else {
        const writable = hasWrite || hasBind || hasUnbind;
        canCreate = hasWrite || hasBind;
        canDelete = hasWrite || hasUnbind;
        canChangeRecurrence = canCreate;
        permission = (canEdit || writable) ? 'owner' : 'read-only';
        if (!canEdit) canEdit = false;
      }
    }
    if (typeof source.canRead === 'boolean') canRead = source.canRead;
    if (typeof source.canEdit === 'boolean') canEdit = source.canEdit;
    if (typeof source.canCreate === 'boolean') canCreate = source.canCreate;
    if (typeof source.canDelete === 'boolean') canDelete = source.canDelete;
    if (typeof source.canChangeRecurrence === 'boolean') canChangeRecurrence = source.canChangeRecurrence;
    if (typeof source.permission === 'string' && ['owner', 'read-write', 'read-only'].includes(source.permission)) {
      permission = source.permission;
    }
    const permissionLabel = permission === 'read-only' ? '只读' : (shared ? '读写' : '所有者');
    return {
      shared,
      privileges,
      privilegesKnown,
      permission,
      permissionLabel,
      canRead,
      canEdit,
      canCreate,
      canDelete,
      canChangeRecurrence,
    };
  }

  function calendarOwnerName(cal) {
    if (!cal || typeof cal !== 'object') return '';
    const name = cal.ownerName || (cal.owner && typeof cal.owner === 'object' ? cal.owner.name : '') || '';
    return String(name || '').trim();
  }

  // Shared calendars may legitimately have the same display name as another
  // personal or shared calendar. Always include the owner and permission for
  // shared calendars; include the personal marker when a name is duplicated.
  function calendarIdentityLabel(cal, allCalendars) {
    if (!cal) return 'FnCal';
    const name = String(cal.displayName || '未命名日历');
    const access = calendarAccess(cal);
    if (access.shared) {
      const owner = calendarOwnerName(cal) || '未知发起人';
      return `${name}（共享 · 发起人 ${owner} · 我的权限 ${access.permissionLabel}）`;
    }
    const list = Array.isArray(allCalendars) ? allCalendars : [];
    const duplicates = list.filter((item) => String((item && item.displayName) || '未命名日历') === name).length > 1;
    if (duplicates) return `${name}（个人 · 我的权限 ${access.permissionLabel}）`;
    return name;
  }

  function calendarOwnershipText(cal) {
    if (!cal || typeof cal !== 'object') return '';
    const access = calendarAccess(cal);
    if (access.shared) {
      const owner = calendarOwnerName(cal) || '未知发起人';
      return `共享 · 发起人：${owner} · 我的权限：${access.permissionLabel}`;
    }
    return `我的权限：${access.permissionLabel}`;
  }

  const ACTION_VERBS = {
    create: '新建',
    edit: '修改',
    delete: '删除',
    complete: '修改',
    recurrence: '修改重复规则',
    completeRecurring: '完成重复任务',
  };

  function calendarRestriction(cal, action) {
    if (!cal || typeof cal !== 'object') return '';
    const access = calendarAccess(cal);
    const name = `“${String(cal.displayName || '未命名日历')}”`;
    const owner = calendarOwnerName(cal) || '未知发起人';
    const verb = ACTION_VERBS[action] || '修改';
    if (!access.canRead && action !== 'create') return `${name}当前账号不可访问。`;
    if (action === 'create' && !access.canCreate) {
      if (access.shared) {
        return access.canEdit
          ? `${name}是共享日历（发起人：${owner}），读写成员不能新建事项，只能在已有事项上修改。`
          : `${name}是只读共享日历（发起人：${owner}），只能查看，不能新建事项。`;
      }
      return `${name}是只读日历，不能新建事项。`;
    }
    if (action !== 'create' && !access.canEdit) {
      if (access.shared) return `${name}是只读共享日历（发起人：${owner}），只能查看，不能${verb}事项。`;
      return `${name}是只读日历，当前账号不能${verb}事项。`;
    }
    if (action === 'delete' && !access.canDelete) {
      if (access.shared) return `${name}是共享日历（发起人：${owner}），读写成员只能修改已有事项，不能删除事项。`;
      return `${name}当前不能删除事项。`;
    }
    if ((action === 'recurrence' || action === 'completeRecurring') && !access.canChangeRecurrence) {
      if (access.shared) return `${name}是共享日历（发起人：${owner}），读写成员不能修改重复规则或完成重复任务。`;
      return `${name}当前不能修改重复规则。`;
    }
    return '';
  }

  function calendarWriteErrorMessage(cal, action, { serverDetail = '', serverVersion = '' } = {}) {
    const restriction = calendarRestriction(cal, action);
    if (restriction) return restriction;
    const detail = String(serverDetail || '').trim();
    if (action === 'create') {
      const notice = fncalVersionNotice(serverVersion);
      if (notice && notice.level === 'error') {
        return `${notice.message}${detail ? ` 服务器提示：${detail}` : ''}`;
      }
      if (!notice) {
        return `服务器拒绝新建事项（HTTP 403）：若当前 FnCal 低于 ${FNCAL_MIN_VERSION}，新建事项携带 ${CLIENT_UID_SUFFIX} UID 会被拒绝，请升级到 ${FNCAL_MIN_VERSION} 或以上（建议 ${FNCAL_RECOMMENDED_VERSION}）${detail ? `。服务器提示：${detail}` : ''}。`;
      }
    }
    if (detail) return `服务器拒绝写入（HTTP 403）：${detail}`;
    return '服务器拒绝写入（HTTP 403）：当前账号没有该日历的写入权限。';
  }

  return {
    addDays, itemSortKey, sortDayItems, isoWeekInfo, weekMondayInRow,
    FNCAL_MIN_VERSION, FNCAL_RECOMMENDED_VERSION, CLIENT_UID_SUFFIX,
    compareVersions, fncalVersionNotice,
    calendarAccess, calendarOwnerName, calendarIdentityLabel, calendarOwnershipText,
    calendarRestriction, calendarWriteErrorMessage,
  };
});
