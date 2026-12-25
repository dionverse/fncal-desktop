'use strict';

// Static and numerical regression checks for the paper calendar, shared control
// theme and repeat editor. Live layout, transparency and contrast measurements
// are captured in the release verification artifacts.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const css = fs.readFileSync(path.join(root, 'src', 'renderer', 'styles.css'), 'utf8');
const app = fs.readFileSync(path.join(root, 'src', 'renderer', 'app.js'), 'utf8');
const skinAt = css.indexOf('/* ---------- High-density month calendar skin');
assert.ok(skinAt > 0, 'the 0.4 skin must be present in the renderer stylesheet');
const repeatAt = css.lastIndexOf('/* ---------- Repeat editor:');
const mobileAt = css.indexOf('@media (max-width: 500px)', repeatAt);
assert.ok(repeatAt > 0 && mobileAt > repeatAt, 'the repeat editor section must precede the narrow-window overrides');
const repeatCss = css.slice(repeatAt, mobileAt);

function block(source, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const matches = [...source.matchAll(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]+)\\}`, 'g'))];
  assert.ok(matches.length > 0, `missing CSS rule ${selector}`);
  return matches.at(-1)[1];
}

function value(body, property) {
  const match = body.match(new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`, 'm'));
  assert.ok(match, `missing CSS property ${property} in ${body.trim().slice(0, 55)}`);
  return match[1].trim();
}

function hexColor(hex) {
  assert.match(hex, /^#[0-9a-f]{6}$/i);
  return [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
}

function luminance(rgb) {
  const linear = rgb.map((channel) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function contrast(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

// Worst-case translucent backdrop for each theme at the supported 70% floor:
// light glass over pure black, dark glass over pure white. Text is opaque.
// If text is still AA against these surfaces, any real desktop background is
// no worse.
function composite(surface, alpha, backdrop) {
  return surface.map((channel, i) => channel * alpha + backdrop[i] * (1 - alpha));
}

const html = fs.readFileSync(path.join(root, 'src', 'renderer', 'index.html'), 'utf8');
const main = fs.readFileSync(path.join(root, 'src', 'main', 'main.cjs'), 'utf8');

test('v0.7 compact skin keeps calendar and task type small enough for a desktop widget', () => {
  const paperAt = css.indexOf('/* ---------- v0.7 compact desk widget');
  assert.ok(paperAt > 0, 'the v0.7 compact skin must be present');
  assert.ok(paperAt > skinAt, 'the compact skin follows the legacy rules it overrides');
  const paper = css.slice(paperAt);
  assert.match(paper, /\.app-shell\s*\{\s*padding:\s*0;\s*\}/);
  assert.match(paper, /\.titlebar\s*\{[^}]*height:\s*46px;[^}]*padding:\s*8px 10px 0 12px;/s);
  assert.match(paper, /\.month-title\s*\{[^}]*font-size:\s*19px;[^}]*font-weight:\s*700;/s);
  assert.match(paper, /\.date-btn\s*\{[^}]*width:\s*22px;[^}]*height:\s*22px;[^}]*font-size:\s*12\.5px;[^}]*font-weight:\s*600;/s);
  assert.match(paper, /\.chip\s*\{[^}]*height:\s*21px;[^}]*font-size:\s*12px;[^}]*line-height:\s*21px;/s);
  assert.match(paper, /\.weekday-row\s*\{[^}]*height:\s*26px;[^}]*font-size:\s*11\.5px;/s);
  assert.match(paper, /\.grid\s*\{[^}]*grid-template-rows:\s*repeat\(var\(--calendar-rows, 5\), minmax\(0, 1fr\)\)/s);
  assert.match(paper, /\.chip--task\.chip--done\s*\{[^}]*opacity:\s*0\.38;[^}]*filter:\s*none;/s);
  assert.doesNotMatch(paper, /\.day--past\s+\.chip\s*\{/);
  assert.match(paper, /html\[data-theme="dark"\] \.chip--task\s*\{[^}]*color-mix\(in srgb, var\(--accent\) 26%, #1f2635\)/s);
  assert.match(paper, /\.date-btn--month-start\s*\{[^}]*width:\s*auto;[^}]*padding:\s*0 5px;[^}]*border-radius:\s*7px;/s);
  assert.match(paper, /flex:\s*0 0 7px;/);
  assert.match(paper, /linear-gradient\(90deg, var\(--accent\) 0 3px, transparent 3px\)/);
  assert.match(paper, /\.agenda-pane\s*\{[^}]*flex:\s*0 0 clamp\(232px, 31%, 292px\);/s);
  assert.match(paper, /html\[data-show-agenda="false"\] \.agenda-pane\s*\{\s*display:\s*none;\s*\}/s);
  assert.match(paper, /html\[data-layout="narrow"\]\[data-show-agenda="true"\] \.workspace\s*\{[^}]*flex-direction:\s*column;/s);
  assert.match(paper, /html\[data-layout="narrow"\]\[data-show-agenda="true"\] \.cell-dots\s*\{[^}]*display:\s*flex;/s);
  assert.doesNotMatch(paper, /html\[data-layout="narrow"\] \.workspace/, 'the narrow dot layout only applies while the day pane is shown');
  assert.match(paper, /\.popover\.popover--day\s*\{[^}]*max-height:/s);
  assert.match(paper, /\.agenda-item-check\s*\{/);
  assert.match(paper, /\.quick-add-input\s*\{/);
  // Renderer geometry and behaviour for the compact grid + day list.
  assert.match(app, /dateLabel = monthStart \? `\$\{date\.getMonth\(\) \+ 1\}月1日`/);
  assert.match(app, /`周\$\{WEEKDAYS\[day\]\}`/);
  assert.match(app, /padTop = 2, padBottom = 3, headH = 22, headGap = 4, chipH = 21, gap = 2, moreH = 16/);
  assert.match(app, /function calendarRowCount\(/);
  assert.match(app, /els\.grid\.style\.setProperty\('--calendar-rows', String\(rowCount\)\)/);
  assert.match(app, /if \(key < todayKey\) cell\.classList\.add\('day--past'\)/);
  assert.match(app, /cell\.classList\.add\('day--selected'\)/);
  assert.match(app, /function closeMoreMenu\(restoreFocus = false\)/);
  assert.match(app, /document\.documentElement\.dataset\.layout = layout/);
  assert.match(app, /function renderAgendaPanel\(/);
  assert.match(app, /function quickAddTask\(date, form\)/);
  assert.match(app, /action: 'create', kind: 'task', title, notes: '', calendarId: String\(cal\.id\)/);
  assert.match(app, /function toggleTaskComplete\(itemId\)/);
  assert.match(app, /app\.state\.trayReady === false/);
  assert.ok(!html.includes('id="settings-btn"'), 'the redundant titlebar gear was removed; settings live in the ⋯ menu');
  assert.ok(html.includes('id="menu-settings-btn"'), 'settings must be reachable from the ⋯ menu');
  assert.ok(html.includes('id="agenda-panel"'), 'the day list container stays for the opt-in pane');
  assert.ok(html.includes('id="refresh-btn"') && !html.includes('refresh-label'), 'manual refresh is a clear icon button, not a month-looking dropdown');
  // Real mouse clicks inside the ⋯ menu must not hit the capture-phase
  // pointerdown close path before the menu item's click handler runs.
  assert.match(app, /const insideMore = Boolean\(event\.target\.closest && event\.target\.closest\('\.more-wrap'\)\);\s*if \(insideMore\) return;/);
  assert.match(paper, /\.more-wrap\s*\{[^}]*-webkit-app-region:\s*no-drag;/);
  assert.match(paper, /\.more-menu\s*\{[^}]*-webkit-app-region:\s*no-drag;/);
  assert.match(paper, /\.more-item\s*\{[^}]*-webkit-app-region:\s*no-drag;/);
  // Desktop lock: menu toggle + global shortcut, disables window drag/resize.
  assert.match(html, /id="lock-btn"/);
  assert.match(html, /id="lock-shortcut"/);
  assert.match(app, /api\.setLocked\(nextValue\)/);
  assert.match(app, /document\.documentElement\.dataset\.locked = locked \? 'true' : 'false'/);
  assert.match(paper, /html\[data-locked="true"\] \.titlebar,\s*html\[data-more-open="true"\] \.titlebar\s*\{\s*-webkit-app-region:\s*no-drag;/);
  assert.match(app, /window\.addEventListener\('blur', \(\) => \{ closeMoreMenu\(false\); \}\)/);
  assert.match(app, /els\.moreBtn\.addEventListener\('contextmenu'/);
  assert.match(app, /document\.addEventListener\('contextmenu', \(event\) => \{/);
  assert.match(paper, /html\[data-locked="true"\] \.resize-handles\s*\{\s*display:\s*none;\s*\}/);
  assert.match(main, /globalShortcut\.register\(candidate\.accelerator/);
  assert.match(main, /ipcMain\.handle\('window:setLocked'/);
  assert.match(main, /isWindowLocked\(\)/);
  // Task pills carry a small service-style circle instead of sharing the event rail.
  assert.match(paper, /\.chip--task \.task-box\s*\{[^}]*flex:\s*0 0 11px;[^}]*width:\s*11px;[^}]*height:\s*11px;[^}]*border:\s*1\.5px solid var\(--accent\) !important;[^}]*border-radius:\s*50%;/s);
  assert.match(paper, /\.chip--task\.chip--done \.task-box svg\s*\{[^}]*display:\s*block;[^}]*width:\s*6px;[^}]*height:\s*6px;/s);
  // Clicking anywhere in a date cell selects that date, not only the number.
  assert.match(app, /const cell = event\.target\.closest\('\.day'\);\s*const date = cell \? parseDateKey\(cell\.dataset\.date\) : null;\s*if \(date\) selectDate\(date\);/);
  // Day pane toggle: default hidden, settings checkbox persists showAgenda,
  // and clicking a date opens an on-demand popover when the pane is hidden.
  assert.match(app, /root\.dataset\.showAgenda = appearance\.showAgenda === true \? 'true' : 'false'/);
  assert.match(app, /function agendaVisible\(\)/);
  assert.match(app, /function openDayPopover\(date\)/);
  assert.match(app, /function refreshDayPopover\(\)/);
  assert.match(app, /createEl\('div', 'popover popover--day'\)/);
  assert.match(main, /DEFAULT_WIDTH = 880/);
  assert.match(main, /DEFAULT_HEIGHT = 640/);
  assert.match(main, /DEFAULT_WIDTH = 880;\s*const DEFAULT_HEIGHT = 640;/);
  const visibleChipCount = (cellHeight, total) => {
    const avail = cellHeight - 2 - 3 - 22 - 4;
    const full = Math.max(0, Math.floor((avail + 2) / (21 + 2)));
    if (total <= full) return total;
    return Math.max(0, Math.min(total - 1, Math.floor((avail - 16) / (21 + 2))));
  };
  // Default 880x640 window: (640 content - 46 header - 26 weekday - 6 padding - 2 border) / 5 rows.
  assert.equal(visibleChipCount(112, 3), 3, 'three pills fit the default five-row sheet');
  assert.equal(visibleChipCount(112, 4), 2, 'four entries show two pills and a more button without clipping');
  assert.equal(visibleChipCount(112, 8), 2);
  assert.equal(visibleChipCount(62, 1), 1, 'the minimum scroll row still carries one full pill');
  assert.equal(visibleChipCount(62, 2), 0, 'a short row falls back to the +N button');
});

test('reference pastel families retain strong text contrast in light and dark themes', () => {
  const source = app.match(/const CALENDAR_PALETTES = (\{[\s\S]*?\n  \});/);
  assert.ok(source, 'calendar palette map must be present');
  const palettes = Function(`return (${source[1]});`)();
  assert.deepEqual(Object.keys(palettes).sort(), ['#3171e0', '#8a94a6', '#d73b3c', '#f59e0b']);
  const darkInk = '#ecf1fc';
  const darkBase = [31, 38, 53];
  const darkSurface = [17, 24, 39];
  for (const [stored, palette] of Object.entries(palettes)) {
    for (const key of ['accent', 'bg', 'fg']) assert.match(palette[key], /^#[0-9a-f]{6}$/i);
    const lightRatio = contrast(hexColor(palette.fg), hexColor(palette.bg));
    assert.ok(lightRatio >= 7, `${stored} light pill ratio ${lightRatio.toFixed(2)} < 7`);
    const bg = hexColor(palette.accent).map((channel, i) => Math.round(channel * 0.24 + darkBase[i] * 0.76));
    const darkRatio = contrast(hexColor(darkInk), bg);
    assert.ok(darkRatio >= 7, `${stored} dark pill ratio ${darkRatio.toFixed(2)} < 7`);
    // Opacity fades the whole completed pill. Composite both paper and ink at
    // the dark completed opacity and keep the labels at AA for 19px regular text.
    const alpha = 0.72;
    const paper = bg.map((channel, i) => channel * alpha + darkSurface[i] * (1 - alpha));
    const fadedInk = hexColor(darkInk).map((channel, i) => channel * alpha + paper[i] * (1 - alpha));
    const fadedRatio = contrast(fadedInk, paper);
    assert.ok(fadedRatio >= 4.5, `${stored} completed dark pill ratio ${fadedRatio.toFixed(2)} < 4.5`);
  }
});

test('transparency is painted on the widget paper once so days never stack into opaque tiles', () => {
  const paper = css.slice(css.indexOf('/* ---------- v0.7 compact desk widget'));
  const grid = block(paper, '.grid');
  assert.equal(value(grid, 'background'), 'transparent');
  const day = block(paper, '.day');
  assert.equal(value(day, 'background'), 'transparent');
  assert.match(paper, /\.day--weekend,\s*\.day--outside\s*\{\s*background:\s*rgb\(0 0 0 \/ 0\.018\);/);
  assert.match(paper, /html\[data-theme="dark"\] \.day--weekend,\s*html\[data-theme="dark"\] \.day--outside\s*\{\s*background:\s*rgb\(0 0 0 \/ 0\.22\);/);
  assert.doesNotMatch(grid, /--ui-opacity/);
  assert.doesNotMatch(day, /--ui-opacity/);
  const pane = block(paper, '.agenda-pane');
  assert.equal(value(pane, 'background'), 'transparent');
});

test('light and dark ink tokens remain AA at the 70% transparency floor', () => {
  const skin = css.slice(skinAt);
  const light = block(skin.slice(0, skin.indexOf('html[data-theme="dark"]')), 'html');
  const darkMatch = skin.match(/html\[data-theme="dark"\]\s*\{([^}]*--accent-rgb:[^}]+)\}/);
  assert.ok(darkMatch, 'dark token block with accent-rgb missing');
  for (const [name, tokens, backdrop] of [
    ['light', light, [0, 0, 0]],
    ['dark', darkMatch[1], [255, 255, 255]],
  ]) {
    const surface = value(tokens, '--surface-rgb').split(/\s+/).map(Number);
    const bg = composite(surface, 0.7, backdrop);
    for (const token of ['--text', '--text-soft', '--text-muted', '--accent-strong']) {
      const ratio = contrast(hexColor(value(tokens, token)), bg);
      assert.ok(ratio >= 4.5, `${name} ${token} is ${ratio.toFixed(2)}:1 at 70%, expected at least 4.5:1`);
    }
  }
});

test('every accent alpha uses a numeric RGB token', () => {
  assert.doesNotMatch(css, /rgb\(\s*var\(--accent\)\s*\//, 'hex accent cannot be used inside rgb() without accent-rgb');
  assert.equal((css.match(/--accent-rgb:/g) || []).length, 2);
  assert.match(css.slice(skinAt), /--accent-rgb:\s*37 99 235/);
  assert.match(css.slice(skinAt), /--accent-rgb:\s*143 181 255/);
});

test('repeat editor uses one theme-native type and control scale', () => {
  // The preset select, custom fields, interval fields and weekday buttons all
  // share the same compact scale as the rest of the task form.
  const label = block(repeatCss, '.repeat-group .form-label');
  assert.equal(value(label, 'font-size'), '12px');
  assert.equal(value(label, 'font-weight'), '650');
  assert.equal(value(label, 'color'), 'var(--text-soft)');
  const select = block(repeatCss, '#item-repeat');
  assert.equal(value(select, 'height'), '36px');
  assert.equal(value(select, 'font-size'), '12.5px');
  assert.equal(value(select, 'font-weight'), '400');
  const custom = repeatCss.match(/\.repeat-custom \.field-input,\s*\.repeat-custom \.field-select\s*\{([^}]+)\}/);
  assert.ok(custom, 'custom repeat input/select shared rule missing');
  assert.equal(value(custom[1], 'height'), '36px');
  assert.equal(value(custom[1], 'font-size'), '12.5px');
  assert.equal(value(custom[1], 'color'), 'var(--text)');
  const inline = block(repeatCss, '.repeat-inline');
  assert.equal(value(inline, 'font-weight'), '400');
  assert.equal(value(inline, 'color'), 'var(--text-soft)');
  const day = block(repeatCss, '.repeat-day');
  assert.equal(value(day, 'height'), '36px');
  assert.equal(value(day, 'font-size'), '12.5px');
  assert.equal(value(day, 'font-weight'), '550');
  assert.equal(value(day, 'color'), 'var(--text-soft)');
  assert.doesNotMatch(repeatCss, /font-family:\s*(?:Georgia|Times|serif)/i);
});

test('repeat editor aligns fields and lays out seven weekdays evenly in both themes', () => {
  const day = block(repeatCss, '.repeat-day');
  const summary = repeatCss.match(/\.repeat-summary\s*\{([^}]+)\}/);
  assert.ok(summary);
  assert.equal(value(summary[1], 'font-size'), '11.5px');
  assert.equal(value(summary[1], 'font-weight'), '550');
  assert.equal(value(summary[1], 'border-radius'), '9px');
  assert.doesNotMatch(summary[1], /border-left\s*:/, 'summary must not use the old heavy accent bar');
  const weekdays = block(repeatCss, '.repeat-weekdays');
  assert.equal(value(weekdays, 'display'), 'grid');
  assert.equal(value(weekdays, 'grid-template-columns'), 'repeat(7, minmax(0, 1fr))');
  assert.equal(value(weekdays, 'gap'), '6px');
  assert.equal(value(weekdays, 'width'), '100%');
  assert.equal(value(day, 'width'), '100%');
  assert.equal(value(day, 'min-width'), '0');
  assert.equal(value(day, 'justify-content'), 'center');
  const interval = block(repeatCss, '.repeat-inline .repeat-number');
  assert.equal(value(interval, 'flex'), '0 0 72px');
  assert.equal(value(interval, 'font-weight'), '400');
  const end = block(repeatCss, '.repeat-end-detail .form-group');
  assert.equal(value(end, 'max-width'), '200px');
  assert.match(repeatCss, /html\[data-theme="dark"\] \.repeat-day\s*\{[^}]*background:\s*rgb\(var\(--field-rgb\)\)[^}]*color:\s*var\(--text-soft\)/s);
  assert.match(repeatCss, /html\[data-theme="dark"\] \.repeat-summary\s*\{[^}]*background:\s*rgb\(var\(--tint-rgb\)/s);
});

test('selected weekday is legible white-on-blue in both themes', () => {
  const active = block(repeatCss, '.repeat-day.is-active');
  assert.equal(value(active, 'background'), '#2563eb');
  assert.equal(value(active, 'color'), '#fff');
  assert.ok(contrast(hexColor('#ffffff'), hexColor(value(active, 'background'))) >= 4.5);
  const darkActive = repeatCss.match(/html\[data-theme="dark"\] \.repeat-day\.is-active\s*\{([^}]+)\}/);
  assert.ok(darkActive);
  assert.equal(value(darkActive[1], 'background'), '#2563eb');
  assert.equal(value(darkActive[1], 'color'), '#fff');
});

test('week-number visibility is an immediate, class-free grid switch', () => {
  assert.match(css, /html\[data-show-week="false"\] \.weekday-row,\s*html\[data-show-week="false"\] \.grid\s*\{[^}]*grid-template-columns:\s*repeat\(7, minmax\(0, 1fr\)\)/s);
  assert.match(css, /html\[data-show-week="false"\] \.week-corner,\s*html\[data-show-week="false"\] \.week-num\s*\{[^}]*display:\s*none/s);
  assert.match(app, /root\.dataset\.showWeek = appearance\.showWeek === false \? 'false' : 'true'/);
  assert.match(app, /showWeekInput\.addEventListener\('change', \(\) => \{ previewAppearance\(true\); \}\)/);
  assert.match(app, /showWeek: stateAppearance\.showWeek !== false/);
});

test('day pane visibility defaults to hidden and is controlled from settings', () => {
  assert.match(app, /showAgenda: stateAppearance\.showAgenda === true/);
  assert.match(app, /<input type="checkbox" id="settings-show-agenda">/);
  assert.match(app, /showAgendaInput\.checked = defaults\.showAgenda/);
  assert.match(app, /const showAgenda = showAgendaInput\.checked/);
  assert.match(app, /api\.setAppearance\(\{ theme, opacity, showWeek, showAgenda \}\)/);
  assert.match(app, /showAgendaInput\.addEventListener\('change', \(\) => \{ previewAppearance\(true\); \}\)/);
  assert.match(app, /showAgendaInput\.checked = saved\.showAgenda === true/);
  // Dock gap: main passes the breathing gap wherever a dock anchor is applied.
  assert.match(main, /const DOCK_GAP = 10;/);
  assert.match(main, /snapBounds\(current, display\.workArea, \{ pad: DOCK_PAD, threshold: DOCK_THRESHOLD, gap: DOCK_GAP, preferHorizontal: prefer\.horizontal, preferVertical: prefer\.vertical \}\)/);
  assert.match(main, /boundsForDock\(anchor, wa, width, height, \{ pad: DOCK_PAD, gap: DOCK_GAP \}\)/);
  // Re-anchoring keeps the stored dock sides and only refreshes the offsets, so
  // a transiently smaller work area or a free-axis resize cannot drop a side.
  assert.match(main, /const stored = config \? windowDock\.normalizeAnchor\(config\.dock\) : null;/);
  assert.match(main, /windowDock\.reanchorBounds\(stored, display\.workArea, current, \{ pad: DOCK_PAD, gap: DOCK_GAP \}\)/);
  assert.match(main, /windowDock\.anchorForBounds\(\{ \.\.\.stored, displayId: String\(display\.id\) \}, display\.workArea, applied, \{ pad: DOCK_PAD \}\)/);
  assert.doesNotMatch(main, /snapBounds\(applied,/);
});

test('settings separate FnCal connection from project settings saved immediately', () => {
  assert.match(app, /<section class="settings-section settings-section--connection" id="settings-connection"/);
  assert.match(app, /<form class="connection-form" id="settings-form" novalidate autocomplete="off">/);
  assert.match(app, /<section class="settings-section" id="settings-appearance"/);
  assert.match(app, /<section class="settings-section" id="settings-calendar"/);
  const connectionForm = app.match(/<form class="connection-form" id="settings-form"[\s\S]*?<\/form>/);
  assert.ok(connectionForm, 'connection form must be present');
  assert.match(connectionForm[0], /id="settings-url"/);
  assert.match(connectionForm[0], /id="settings-username"/);
  assert.match(connectionForm[0], /id="settings-password"/);
  assert.match(connectionForm[0], /id="settings-insecure"/);
  assert.match(connectionForm[0], /id="settings-save"[\s\S]*保存并连接/);
  assert.doesNotMatch(connectionForm[0], /settings-week|settings-startup|settings-show-week|settings-show-agenda/, 'non-connection controls live outside the connection form');
  // The connection payload no longer carries general preferences.
  const collect = app.match(/const collectConnection = \(\) => \(\{([\s\S]*?)\}\);/);
  assert.ok(collect, 'connection collector must be present');
  assert.match(collect[1], /serverUrl/);
  assert.match(collect[1], /username/);
  assert.match(collect[1], /password/);
  assert.match(collect[1], /allowInsecure/);
  assert.doesNotMatch(collect[1], /weekStart|launchAtStartup/);
  // Non-connection controls persist directly without invoking saveConfig.
  assert.match(app, /api\.setPreferences\(\{ weekStart: value \}\)/);
  assert.match(app, /api\.setLaunchAtStartup\(value\)/);
  assert.match(app, /api\.setAppearance\(\{ theme, opacity, showWeek, showAgenda \}\)/);
  assert.match(main, /ipcMain\.handle\('preferences:set'/);
  assert.match(main, /preferences: config\s*\? \{ weekStart: config\.weekStart, launchAtStartup: config\.launchAtStartup \}/);
  assert.match(main, /const prefs = preferences\.mergePreferences\(input, existing \|\| DEFAULT_CONFIG\);/);
  const preload = fs.readFileSync(path.join(root, 'src', 'preload.cjs'), 'utf8');
  assert.match(preload, /setPreferences: \(input\) => ipcRenderer\.invoke\('preferences:set', input\)/);
});

test('adjacent calendar days have visible separators without opaque cell backgrounds', () => {
  const paper = css.slice(css.indexOf('/* ---------- v0.7 compact desk widget'));
  assert.match(paper, /\.day::after\s*\{[^}]*content:\s*"";[^}]*pointer-events:\s*none;[^}]*border-right:\s*1px solid var\(--cal-edge\);[^}]*border-bottom:\s*1px solid var\(--cal-edge\);/s);
  assert.match(paper, /\.day:nth-child\(7n\)::after\s*\{\s*border-right:\s*0;\s*\}/);
  assert.match(paper, /\.day:nth-last-child\(-n \+ 7\)::after\s*\{\s*border-bottom:\s*0;\s*\}/);
  assert.match(paper, /\.grid\s*\{[^}]*gap:\s*0;[^}]*border-top:\s*1px solid var\(--cal-edge\);[^}]*border-bottom:\s*1px solid var\(--cal-edge\);/s);
  assert.equal(value(block(paper, '.grid'), 'background'), 'transparent');
  assert.equal(value(block(paper, '.day'), 'background'), 'transparent');
  assert.match(app, /cell\.classList\.add\('day--selected'\)/);
  assert.match(app, /dateBtn\.dataset\.date = key;/);
});

test('day popover stays positioned, themed and keyboard-safe across re-renders', () => {
  // Popover content and grid geometry refresh both re-run placement against the live anchor cell.
  assert.match(app, /renderAgendaInto\(body, date, \{ popover: true \}\);\s*(?:\/\/[^\n]*\n\s*)*positionFloating\(node, anchorCell\.getBoundingClientRect\(\)\);/);
  assert.match(app, /renderAgendaPanel\(\);\s*refreshDayPopover\(\);\s*\}\);\s*\}\);\s*ro\.observe\(els\.gridWrap\)/);
  // A popover closed and reopened mid-submit cannot send the same quick-add twice.
  assert.match(app, /if \(!input \|\| !button \|\| button\.disabled \|\| app\.quickAddPending\) return;/);
  assert.match(app, /input\.disabled = Boolean\(app\.quickAddPending\)/);
  assert.match(app, /submit\.disabled = Boolean\(app\.quickAddPending\)/);
  assert.match(app, /const typedSince = Boolean\(app\.quickAddDraft\) && app\.quickAddDraft !== submitted;/);
  assert.match(app, /if \(!typedSince && \(next\.value === submitted \|\| next\.value === title\)\) next\.value = '';/);
  // Closing the popover returns focus to the same day even when the grid rebuilt and detached the original trigger.
  assert.match(app, /app\.popoverDateKey = key;/);
  assert.match(app, /const dayKey = app\.popoverDateKey;/);
  assert.match(app, /const cell = els\.grid\.querySelector\(`\.day\[data-date="\$\{dayKey\}"\]`\);/);
  // Month navigation drops a quick-add draft typed for another day.
  assert.match(app, /const key = dateKey\(date\);\s*if \(key !== app\.selectedKey\) app\.quickAddDraft = '';\s*if \(close\) closeTransient\(\);/);
  // Task ids are escaped before entering a selector.
  assert.match(app, /function escapeSelectorValue\(value\)/);
  assert.match(app, /scope\.querySelector\(`\.agenda-item-check\[data-item-id="\$\{escapeSelectorValue\(itemId\)\}"\]`\)/);
  // --cal-* tokens also reach #popover-root, which lives outside .widget.
  assert.match(css, /\.widget,\s*#popover-root\s*\{[^}]*--cal-ink:/s);
  assert.match(css, /html\[data-theme="dark"\] \.widget,\s*html\[data-theme="dark"\] #popover-root\s*\{[^}]*--cal-ink:/s);
  assert.match(css, /html\[data-layout="narrow"\] \.day-head \.week-num\s*\{\s*display:\s*none;\s*\}/);
  // Narrow columns from a visible day pane also drop the in-cell week number.
  assert.match(css, /\.day\s*\{[^}]*container-type:\s*inline-size;/s);
  assert.match(css, /@container \(max-width:\s*75px\)\s*\{\s*\.day-head \.week-num\s*\{\s*display:\s*none;\s*\}\s*\}/);
});
