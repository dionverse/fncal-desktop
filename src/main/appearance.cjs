'use strict';

const THEMES = Object.freeze(['system', 'light', 'dark']);
// Keep a readable floor for text and controls even on bright wallpapers.
// The renderer slider and validation message use the same 70–100 range.
const MIN_OPACITY = 70;
const MAX_OPACITY = 100;

function normalizeTheme(value, fallback = 'system') {
  return THEMES.includes(value) ? value : fallback;
}

function normalizeOpacity(value, fallback = 100) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(MIN_OPACITY, Math.min(MAX_OPACITY, Math.round(n)));
}

function normalizeAppearance(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    theme: normalizeTheme(src.theme, 'system'),
    opacity: normalizeOpacity(src.opacity, 100),
    // Older config files predate these options; weeks stay visible by default
    // while the persistent day pane is opt-in and hidden unless enabled.
    showWeek: src.showWeek !== false,
    showAgenda: src.showAgenda === true,
  };
}

function validateAppearance(input, existing) {
  if (!input || typeof input !== 'object') throw new Error('外观设置内容无效。');
  const next = normalizeAppearance(existing);
  if (input.theme !== undefined) {
    if (!THEMES.includes(input.theme)) throw new Error('主题仅支持浅色、深色或跟随系统。');
    next.theme = input.theme;
  }
  if (input.opacity !== undefined) {
    const n = Number(input.opacity);
    if (!Number.isFinite(n) || n < MIN_OPACITY || n > MAX_OPACITY) {
      throw new Error(`界面不透明度必须是 ${MIN_OPACITY} 到 ${MAX_OPACITY} 之间的数字。`);
    }
    next.opacity = Math.round(n);
  }
  if (input.showWeek !== undefined) {
    if (typeof input.showWeek !== 'boolean') throw new Error('显示周次设置必须是开启或关闭。');
    next.showWeek = input.showWeek;
  }
  if (input.showAgenda !== undefined) {
    if (typeof input.showAgenda !== 'boolean') throw new Error('当日清单开关必须是开启或关闭。');
    next.showAgenda = input.showAgenda;
  }
  return next;
}

module.exports = {
  THEMES, MIN_OPACITY, MAX_OPACITY, normalizeTheme, normalizeOpacity, normalizeAppearance, validateAppearance,
};
