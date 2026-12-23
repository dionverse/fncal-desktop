'use strict';

// Non-connection project preferences stored alongside the account in
// config.json. They keep their existing top-level keys and defaults so old
// config files load unchanged; edits are saved directly without a sync.

const DEFAULT_PREFERENCES = Object.freeze({ weekStart: 1, launchAtStartup: false });

function normalizeWeekStart(value) {
  return Number(value) === 0 ? 0 : 1;
}

function normalizePreferences(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    weekStart: normalizeWeekStart(src.weekStart),
    launchAtStartup: Boolean(src.launchAtStartup),
  };
}

// Used when saving the connection form: fields omitted from that form keep
// their already saved values instead of falling back to defaults.
function mergePreferences(input, existing) {
  const next = normalizePreferences(existing);
  if (input && typeof input === 'object') {
    if (input.weekStart !== undefined) next.weekStart = normalizeWeekStart(input.weekStart);
    if (input.launchAtStartup !== undefined) next.launchAtStartup = Boolean(input.launchAtStartup);
  }
  return next;
}

function validatePreferences(input, existing) {
  if (!input || typeof input !== 'object') throw new Error('设置内容无效。');
  const next = normalizePreferences(existing);
  if (input.weekStart !== undefined) {
    if (input.weekStart !== 0 && input.weekStart !== 1 && input.weekStart !== '0' && input.weekStart !== '1') {
      throw new Error('一周开始只能设置为周一或周日。');
    }
    next.weekStart = Number(input.weekStart) === 0 ? 0 : 1;
  }
  if (input.launchAtStartup !== undefined) {
    if (typeof input.launchAtStartup !== 'boolean') throw new Error('开机自动启动设置必须是开启或关闭。');
    next.launchAtStartup = input.launchAtStartup;
  }
  return next;
}

module.exports = {
  DEFAULT_PREFERENCES,
  normalizeWeekStart,
  normalizePreferences,
  mergePreferences,
  validatePreferences,
};
