'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  FNCAL_MIN_VERSION, FNCAL_RECOMMENDED_VERSION, CLIENT_UID_SUFFIX,
  compareVersions, fncalVersionNotice,
  calendarAccess, calendarIdentityLabel, calendarOwnershipText,
  calendarRestriction, calendarWriteErrorMessage,
} = require('../src/shared/calendar-helpers.js');

test('FnCal version notices enforce 1.0.25 and recommend 1.0.27', () => {
  assert.equal(FNCAL_MIN_VERSION, '1.0.25');
  assert.equal(FNCAL_RECOMMENDED_VERSION, '1.0.27');
  assert.equal(CLIENT_UID_SUFFIX, '@fncal-desktop');
  assert.equal(compareVersions('1.0.27', '1.0.9') > 0, true);
  assert.equal(compareVersions('v1.0.25', '1.0.25'), 0);

  const tooOld = fncalVersionNotice('1.0.24');
  assert.equal(tooOld.level, 'error');
  assert.match(tooOld.message, /1\.0\.24/);
  assert.match(tooOld.message, /1\.0\.25/);
  assert.match(tooOld.message, /1\.0\.27/);
  assert.match(tooOld.message, /@fncal-desktop/);

  const old = fncalVersionNotice('1.0.25');
  assert.equal(old.level, 'recommend');
  assert.match(old.message, /1\.0\.27/);

  const current = fncalVersionNotice('1.0.27');
  assert.equal(current.level, 'ok');
  assert.equal(fncalVersionNotice(''), null);
  assert.equal(fncalVersionNotice('development'), null);
});

test('calendarAccess maps FnCal privileges for personal and shared calendars', () => {
  const owner = calendarAccess({
    privilegesKnown: true,
    privileges: ['read', 'write', 'write-content', 'write-properties'],
  });
  assert.equal(owner.permission, 'owner');
  assert.equal(owner.permissionLabel, '所有者');
  assert.equal(owner.canEdit, true);
  assert.equal(owner.canCreate, true);
  assert.equal(owner.canDelete, true);
  assert.equal(owner.canChangeRecurrence, true);

  const personalReadOnly = calendarAccess({ privilegesKnown: true, privileges: ['read'] });
  assert.equal(personalReadOnly.permission, 'read-only');
  assert.equal(personalReadOnly.canRead, true);
  assert.equal(personalReadOnly.canEdit, false);
  assert.equal(personalReadOnly.canCreate, false);
  assert.equal(personalReadOnly.canDelete, false);
  assert.equal(personalReadOnly.canChangeRecurrence, false);

  const sharedReadWrite = calendarAccess({
    shared: true, privilegesKnown: true, privileges: ['read', 'write-content'],
  });
  assert.equal(sharedReadWrite.permission, 'read-write');
  assert.equal(sharedReadWrite.permissionLabel, '读写');
  assert.equal(sharedReadWrite.canEdit, true);
  assert.equal(sharedReadWrite.canCreate, false);
  assert.equal(sharedReadWrite.canDelete, false);
  assert.equal(sharedReadWrite.canChangeRecurrence, false);

  const sharedReadOnly = calendarAccess({
    shared: true, privilegesKnown: true, privileges: ['read'],
  });
  assert.equal(sharedReadOnly.permission, 'read-only');
  assert.equal(sharedReadOnly.canEdit, false);
  assert.equal(sharedReadOnly.canCreate, false);
  assert.equal(sharedReadOnly.canDelete, false);

  // Older servers without privilege-set information keep full compatibility.
  const legacy = calendarAccess({ displayName: '旧服务器日历' });
  assert.equal(legacy.privilegesKnown, false);
  assert.equal(legacy.canEdit, true);
  assert.equal(legacy.canCreate, true);
  assert.equal(legacy.canDelete, true);
  assert.equal(legacy.canChangeRecurrence, true);

  // A known but empty privilege set must never grant write access.
  const empty = calendarAccess({ privilegesKnown: true, privileges: [] });
  assert.equal(empty.privilegesKnown, true);
  assert.equal(empty.canEdit, false);
  assert.equal(empty.canCreate, false);
});

test('shared calendars show owner and permission, and same-name calendars remain distinct', () => {
  const calendars = [
    { id: 'personal-work', displayName: '工作', permission: 'owner', privilegesKnown: false },
    {
      id: 'shared-work', displayName: '工作', shared: true, ownerName: '张三',
      permission: 'read-write', privilegesKnown: true, privileges: ['read', 'write-content'],
    },
    {
      id: 'shared-work-ro', displayName: '工作', shared: true, ownerName: '李四',
      permission: 'read-only', privilegesKnown: true, privileges: ['read'],
    },
    { id: 'personal-unique', displayName: '个人日历', permission: 'owner', privilegesKnown: false },
  ];

  const personal = calendarIdentityLabel(calendars[0], calendars);
  const sharedRw = calendarIdentityLabel(calendars[1], calendars);
  const sharedRo = calendarIdentityLabel(calendars[2], calendars);
  const unique = calendarIdentityLabel(calendars[3], calendars);

  assert.match(personal, /工作（个人 · 我的权限 所有者）/);
  assert.match(sharedRw, /工作（共享 · 发起人 张三 · 我的权限 读写）/);
  assert.match(sharedRo, /工作（共享 · 发起人 李四 · 我的权限 只读）/);
  assert.equal(unique, '个人日历');
  assert.notEqual(personal, sharedRw);
  assert.notEqual(sharedRw, sharedRo);
  assert.match(calendarOwnershipText(calendars[1]), /共享 · 发起人：张三 · 我的权限：读写/);
  assert.match(calendarOwnershipText(calendars[2]), /共享 · 发起人：李四 · 我的权限：只读/);
});

test('calendarRestriction explains the exact denied action in Chinese', () => {
  const sharedRw = {
    displayName: '团队日历', shared: true, ownerName: '张三',
    privilegesKnown: true, privileges: ['read', 'write-content'],
  };
  const sharedRo = {
    displayName: '公告日历', shared: true, ownerName: '李四',
    privilegesKnown: true, privileges: ['read'],
  };
  const readOnly = { displayName: '归档', privilegesKnown: true, privileges: ['read'] };

  assert.match(calendarRestriction(sharedRw, 'create'), /读写成员不能新建事项/);
  assert.match(calendarRestriction(sharedRw, 'delete'), /读写成员只能修改已有事项，不能删除事项/);
  assert.match(calendarRestriction(sharedRw, 'recurrence'), /不能修改重复规则/);
  assert.match(calendarRestriction(sharedRw, 'completeRecurring'), /不能修改重复规则或完成重复任务/);
  assert.equal(calendarRestriction(sharedRw, 'edit'), '');

  assert.match(calendarRestriction(sharedRo, 'edit'), /只读共享日历（发起人：李四），只能查看/);
  assert.match(calendarRestriction(sharedRo, 'delete'), /只读共享日历（发起人：李四），只能查看/);
  assert.match(calendarRestriction(sharedRo, 'create'), /只读共享日历（发起人：李四），只能查看/);
  assert.match(calendarRestriction(sharedRo, 'completeRecurring'), /只读共享日历（发起人：李四），只能查看/);

  assert.match(calendarRestriction(readOnly, 'edit'), /只读日历/);
  assert.match(calendarRestriction(readOnly, 'create'), /只读日历，不能新建事项/);
  assert.match(calendarRestriction(readOnly, 'completeRecurring'), /只读日历/);
});

test('calendarWriteErrorMessage reports FnCal version, server detail and permission reasons', () => {
  const messageOld = calendarWriteErrorMessage(null, 'create', {
    serverVersion: '1.0.24', serverDetail: 'UID 后缀不受支持',
  });
  assert.match(messageOld, /1\.0\.24 版本过旧/);
  assert.match(messageOld, /1\.0\.27/);
  assert.match(messageOld, /UID 后缀不受支持/);

  const messageUnknown = calendarWriteErrorMessage(null, 'create', { serverVersion: '' });
  assert.match(messageUnknown, /1\.0\.25/);
  assert.match(messageUnknown, /@fncal-desktop/);

  const messageCurrent = calendarWriteErrorMessage(null, 'create', {
    serverVersion: '1.0.27', serverDetail: 'need-privileges',
  });
  assert.match(messageCurrent, /HTTP 403/);
  assert.match(messageCurrent, /need-privileges/);

  const shared = {
    displayName: '团队日历', shared: true, ownerName: '张三',
    privilegesKnown: true, privileges: ['read', 'write-content'],
  };
  assert.match(calendarWriteErrorMessage(shared, 'delete'), /不能删除事项/);
  assert.doesNotMatch(calendarWriteErrorMessage(shared, 'delete'), /可能是只读日历/);
});

test('v0.7.5 release keeps version, shared-calendar UI, security warnings and incremental sync wired together', () => {
  const root = path.resolve(__dirname, '..');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const main = fs.readFileSync(path.join(root, 'src', 'main', 'main.cjs'), 'utf8');
  const app = fs.readFileSync(path.join(root, 'src', 'renderer', 'app.js'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'src', 'renderer', 'styles.css'), 'utf8');
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');

  assert.equal(pkg.version, '0.7.5');
  assert.match(readme, /当前版本 \*\*0\.7\.5\*\*/);
  assert.match(readme, /version-0\.7\.5-/);
  assert.match(readme, /1\.0\.25 或以上/);
  assert.match(readme, /1\.0\.27/);
  assert.match(readme, /@fncal-desktop/);
  assert.match(readme, /sync-collection/);
  assert.match(readme, /If-Match/);

  assert.match(main, /AUTO_SYNC_INTERVAL_MS = 5 \* 60 \* 1000/);
  assert.match(main, /function scheduleAutoRefresh\(\)/);
  assert.match(main, /runtime\.syncState = snapshot\.syncState/);
  assert.match(main, /passwordReentryRequired/);
  assert.match(main, /不会以明文或 base64 回退保存密码/);
  assert.doesNotMatch(main, /passwordEnc:\s*Buffer\.from\(/);
  assert.match(main, /serverVersionNotice: calendarHelpers\.fncalVersionNotice/);

  assert.match(app, /function hasWritableCalendar\(\)/);
  assert.match(app, /function itemActionRestriction\(item, action\)/);
  assert.match(app, /calendarIdentityLabel\(cal, allCalendars\)/);
  assert.match(app, /const recurrenceLocked = Boolean/);
  assert.match(app, /共享日历不能修改重复规则；保存时会保留原有的重复设置。/);
  assert.match(app, /共享日历不能设置或修改重复规则。/);
  assert.match(app, /id="settings-version-hint"/);
  assert.match(app, /id="settings-password-reentry"/);
  assert.match(app, /id="settings-insecure-warning"/);
  assert.match(app, /已关闭 TLS 证书校验/);
  assert.match(app, /每 5 分钟自动同步/);
  assert.match(app, /test-version-note/);
  assert.match(css, /\.test-version-note\s*\{/);
});
