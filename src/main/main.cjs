'use strict';

const {
  app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, screen,
  safeStorage, shell, nativeTheme, session, globalShortcut,
} = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile, spawn } = require('node:child_process');
const {
  fetchAll, expandResources, testConnection, normalizeServerUrl, CalDavError, getTransportStats,
} = require('./caldav.cjs');
const { applyMutation } = require('./mutations.cjs');
const { createTaskOutbox } = require('./task-outbox.cjs');
const { migrateLegacyData, discoverPortableLegacyDirs } = require('./storage.cjs');
const appearance = require('./appearance.cjs');
const preferences = require('./preferences.cjs');
const windowDock = require('./window-dock.cjs');
const calendarHelpers = require('../shared/calendar-helpers.js');
const { prepareNativeTrayHelper } = require('./tray-runtime.cjs');
const { promoteOwnTrayIconInRegistry } = require('./tray-promotion.cjs');

const APP_TITLE = 'FnCal Desktop';
const AUTO_SYNC_INTERVAL_MS = 5 * 60 * 1000;
const ASSETS_DIR = path.join(__dirname, '..', '..', 'assets');
const PRELOAD_PATH = path.join(__dirname, '..', 'preload.cjs');
const RENDERER_HTML = path.join(__dirname, '..', 'renderer', 'index.html');
const DEFAULT_CONFIG = Object.freeze({
  allowInsecure: false,
  pinned: false,
  weekStart: 1,
  launchAtStartup: false,
  schemaVersion: 4,
});
const MIN_WIDTH = 380;
const MIN_HEIGHT = 460;
const DEFAULT_WIDTH = 880;
const DEFAULT_HEIGHT = 640;

// Chromium's single-instance lock and cache need a writable userData directory before
// app.ready. Prefer the normal roaming folder, then fall back to other per-user/application
// locations when Windows policy, controlled-folder settings or ACLs reject that folder.
function prepareUserDataDir() {
  const override = process.env.FNCAL_WIDGET_USER_DATA;
  const candidates = override ? [override] : [
    path.join(app.getPath('appData'), 'FnCal Desktop'),
    path.join(process.env.LOCALAPPDATA || path.join(app.getPath('appData'), '..', 'Local'), 'FnCal Desktop'),
    path.join(app.getPath('temp'), 'FnCal Desktop'),
  ];
  if (!override && app.isPackaged) {
    candidates.push(path.join(path.dirname(process.execPath), 'data'));
  }
  const failures = [];
  for (const candidate of candidates) {
    try {
      fs.mkdirSync(candidate, { recursive: true, mode: 0o700 });
      const probe = path.join(candidate, `.write-test-${process.pid}`);
      fs.writeFileSync(probe, 'ok', { mode: 0o600 });
      fs.unlinkSync(probe);
      return candidate;
    } catch (error) {
      failures.push(`${candidate}: ${error.code || error.message}`);
    }
  }
  throw new Error(`No writable data directory found. ${failures.join('; ')}`);
}

const userDataDir = prepareUserDataDir();
app.setPath('userData', userDataDir);
app.setAppUserModelId('cn.fncal.desktop.widget');
app.setName(APP_TITLE);

// Keep data outside the versioned/extracted app folder and copy any records
// left by older product folder names once. Never overwrite existing records.
if (!process.env.FNCAL_WIDGET_USER_DATA) {
  try {
    const legacyNames = ['FnCal Desktop', 'fncal-desktop-widget', 'FnCal Desktop Widget', 'FnCal-Desktop', 'FnCalDesktop'];
    const bases = [app.getPath('appData'), process.env.LOCALAPPDATA].filter(Boolean);
    const legacyDirs = [];
    for (const base of bases) for (const name of legacyNames) legacyDirs.push(path.join(base, name));
    if (app.isPackaged) {
      legacyDirs.push(path.join(path.dirname(process.execPath), 'data'));
      legacyDirs.push(path.join(path.dirname(process.execPath), 'FnCal Desktop data'));
      legacyDirs.push(...discoverPortableLegacyDirs(path.dirname(process.execPath)));
    }
    migrateLegacyData({ targetDir: userDataDir, legacyDirs });
  } catch (err) {
    console.error('[storage] legacy migration skipped:', err && err.message ? err.message : err);
  }
}

let win = null;
let tray = null;
let nativeTray = null;
let nativeTrayPath = null;
let nativeTrayBuffer = '';
let nativeTrayStopping = false;
let nativeTrayRestarts = 0;
let nativeTrayReady = false;
let nativeTrayErrors = 0;
let electronTrayReady = false;
let lastTrayError = '';
let forceElectronTray = false;
let isQuitting = false;
let config = null; // persisted preferences plus, when connected, the sealed password
let cache = null;
let lastRange = null;
let pendingBounds = null;
let syncToken = 0;
let activeSyncs = 0;
let autoTimer = null;
let taskOutbox = null;
let boundsTimer = null;
let dockCheckTimer = null;
let applyingDockBounds = false;
let trayRefreshTimer = null;
let trayPromotionTimer = null;
let trayPromotionAttempts = 0;
let trayHintShown = false;
let manualResize = null;
let lockedBounds = null;
let lockShortcutLabel = 'Ctrl+Alt+L';
let passwordReentryRequired = false;
const RESIZE_DIRECTIONS = new Set(['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']);
const LOCK_SHORTCUT_CANDIDATES = [
  { accelerator: 'CommandOrControl+Alt+L', label: 'Ctrl+Alt+L' },
  { accelerator: 'CommandOrControl+Alt+Shift+L', label: 'Ctrl+Alt+Shift+L' },
];

const runtime = {
  calendars: [],
  items: [],
  resources: [],
  syncState: {},
  serverVersion: '',
  range: null,
  sync: { status: 'idle', error: '', lastSyncAt: 0, source: '' },
};

const paths = {
  config: () => path.join(app.getPath('userData'), 'config.json'),
  cache: () => path.join(app.getPath('userData'), 'cache.json'),
  outbox: () => path.join(app.getPath('userData'), `outbox-${accountKey(config).slice(0, 24)}.json`),
};

function clamp(value, lo, hi) { return Math.max(lo, Math.min(hi, value)); }

function readJson(filePath) {
  try { return JSON.parse(fs.readFileSync(filePath, 'utf8')); } catch { return null; }
}

function writeJsonAtomic(filePath, value) {
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, filePath);
}

function friendlyError(err) {
  if (!err) return '未知错误';
  if (err instanceof CalDavError || err.message) return String(err.message);
  return String(err);
}

function accountKey(raw) {
  return crypto.createHash('sha256').update(`${raw.serverUrl}\n${raw.username}`, 'utf8').digest('hex');
}

function safeStorageReady() {
  try { return safeStorage.isEncryptionAvailable(); } catch { return false; }
}

function sealPassword(password) {
  if (!safeStorageReady()) {
    throw new CalDavError('系统安全存储（Windows 凭据加密）不可用，无法安全保存 CalDAV 密码。请检查系统凭据服务后重试，桌面端不会以明文或 base64 回退保存密码。', 'KEYCHAIN');
  }
  try {
    return { passwordEnc: safeStorage.encryptString(password).toString('base64') };
  } catch (err) {
    throw new CalDavError('密码加密保存失败：' + (err && err.message ? err.message : String(err)), 'KEYCHAIN');
  }
}

function readPassword(raw) {
  if (!raw) throw new CalDavError('尚未保存 CalDAV 密码，请打开设置填写。', 'CONFIG');
  if (raw.passwordEnc) {
    if (!safeStorageReady()) throw new CalDavError('系统安全存储暂时不可用，无法解密密码。请打开设置重新输入密码并保存。', 'KEYCHAIN');
    try { return safeStorage.decryptString(Buffer.from(raw.passwordEnc, 'base64')); }
    catch { throw new CalDavError('无法解密已保存的密码（可能更换了 Windows 用户或复制了配置）。请打开设置重新输入密码。', 'KEYCHAIN'); }
  }
  throw new CalDavError('尚未保存 CalDAV 密码，请打开设置填写。', 'CONFIG');
}

function hasSealedPassword(raw) {
  return Boolean(raw && raw.passwordEnc);
}

function loadConfig() {
  const raw = readJson(paths.config());
  const src = raw && typeof raw === 'object' ? raw : {};
  let normalizedUrl = '';
  try { normalizedUrl = src.serverUrl ? normalizeServerUrl(src.serverUrl) : ''; } catch { normalizedUrl = String(src.serverUrl || '').trim(); }
  let passwordEnc = src.passwordEnc;
  passwordReentryRequired = false;
  const hadLegacyPlain = !passwordEnc && Boolean(src.passwordPlain);
  if (hadLegacyPlain && safeStorageReady()) {
    // One-time upgrade of builds that stored a base64 fallback: re-seal with
    // Windows DPAPI when possible, then delete the insecure field.
    try {
      const legacy = Buffer.from(String(src.passwordPlain), 'base64').toString('utf8');
      if (legacy) passwordEnc = safeStorage.encryptString(legacy).toString('base64');
    } catch { /* require re-entry below */ }
  }
  if (hadLegacyPlain && !passwordEnc) passwordReentryRequired = true;
  // Preferences such as theme, opacity, window position and the saved server
  // address live in the same stable userData/config.json. Keep this object
  // even before a password is supplied, so updating the app or changing the
  // theme on first run never discards the address or appearance.
  const prefs = preferences.normalizePreferences(src);
  config = {
    schemaVersion: 4,
    serverUrl: normalizedUrl,
    username: String(src.username || '').trim(),
    passwordEnc,
    allowInsecure: Boolean(src.allowInsecure),
    pinned: Boolean(src.pinned),
    locked: Boolean(src.locked),
    weekStart: prefs.weekStart,
    launchAtStartup: prefs.launchAtStartup,
    window: src.window && typeof src.window === 'object' ? src.window : null,
    appearance: appearance.normalizeAppearance(src.appearance || { theme: src.theme, opacity: src.opacity }),
    dock: windowDock.normalizeAnchor(src.dock),
  };
  // Normalize/migrate in place. Existing serverUrl, sealed password and the
  // separate cache/outbox files stay untouched; legacy base64 passwords are
  // removed from disk immediately.
  if (!raw || Number(raw.schemaVersion) !== 4 || normalizedUrl !== src.serverUrl || 'passwordPlain' in src) persistConfig();
}

function isConfigured() {
  return Boolean(config && config.serverUrl && config.username && hasSealedPassword(config));
}

function persistConfig() {
  // Preferences (appearance, bounds, dock anchor, window options and the
  // server address draft) must survive even before a password is configured.
  if (!config) return;
  writeJsonAtomic(paths.config(), config);
}

function loadCache() {
  runtime.calendars = [];
  runtime.items = [];
  runtime.resources = [];
  runtime.syncState = {};
  runtime.serverVersion = '';
  runtime.range = null;
  cache = null;
  if (!isConfigured()) return;
  const saved = readJson(paths.cache());
  if (!saved || saved.accountKey !== accountKey(config)
    || !Array.isArray(saved.calendars) || !Array.isArray(saved.items)
    || !Array.isArray(saved.resources)) return;
  cache = saved;
  runtime.calendars = saved.calendars;
  runtime.items = saved.items;
  runtime.resources = saved.resources;
  runtime.syncState = saved.syncState && typeof saved.syncState === 'object' ? saved.syncState : {};
  runtime.serverVersion = String(saved.serverVersion || '');
  runtime.range = saved.range || null;
  runtime.sync = { status: 'idle', error: '', lastSyncAt: Number(saved.fetchedAt) || 0, source: 'cache' };
}

function persistCache() {
  if (!isConfigured()) return false;
  try {
    writeJsonAtomic(paths.cache(), {
      schemaVersion: 3,
      accountKey: accountKey(config),
      calendars: runtime.calendars,
      items: runtime.items,
      resources: runtime.resources,
      syncState: runtime.syncState,
      serverVersion: runtime.serverVersion || '',
      range: runtime.range,
      fetchedAt: runtime.sync.lastSyncAt || Date.now(),
    });
    return true;
  } catch (err) {
    console.error('[cache] persist failed', err && err.message ? err.message : err);
    return false;
  }
}

function setupTaskOutbox() {
  if (taskOutbox) {
    try { taskOutbox.stop(); } catch { /* ignore */ }
    taskOutbox = null;
  }
  if (!isConfigured()) return;
  taskOutbox = createTaskOutbox({
    runtime,
    filePath: paths.outbox(),
    accountKey: accountKey(config),
    clientConfig: () => clientConfig(config),
    persistCache,
    onChange: (event) => {
      if (['queued', 'reverted', 'syncing', 'synced', 'failed', 'idle'].includes(event)) emitState();
    },
    // A completed recurring task (or a restored archive) is rewritten on the
    // server: it archives the finished occurrence and advances the master.
    // Fetch the snapshot once the PUT lands so both rows replace the optimistic
    // completed master.
    onUploaded: (entry) => {
      if (!entry || entry.kind !== 'complete') return;
      if (!/^(?:RRULE|X-FNCAL-ARCHIVED-OCCURRENCE):/mi.test(entry.raw || '')) return;
      setTimeout(() => {
        runSync(lastRange || getInitialRange(), { reason: 'mutation' }).catch(() => {});
      }, 0);
    },
  });
  taskOutbox.load();
}

function clientConfig(raw, passwordOverride) {
  if (!raw) throw new CalDavError('请先配置 FnCal 连接。', 'CONFIG');
  const password = passwordOverride !== undefined && passwordOverride !== null && passwordOverride !== ''
    ? String(passwordOverride)
    : readPassword(raw);
  if (!password) throw new CalDavError('请填写 CalDAV 密码。', 'CONFIG');
  return {
    serverUrl: normalizeServerUrl(raw.serverUrl),
    username: String(raw.username || '').trim(),
    password,
    allowInsecure: Boolean(raw.allowInsecure),
  };
}

function publicState() {
  const configured = isConfigured();
  return {
    configured,
    config: configured ? {
      serverUrl: config.serverUrl,
      username: config.username,
      hasPassword: true,
      allowInsecure: config.allowInsecure,
      pinned: config.pinned,
      locked: config.locked,
      weekStart: config.weekStart,
      launchAtStartup: config.launchAtStartup,
      appearance: { ...config.appearance },
    } : null,
    locked: Boolean(config && config.locked),
    lockShortcut: lockShortcutLabel,
    connection: config ? {
      serverUrl: config.serverUrl,
      username: config.username,
      passwordReentryRequired,
    } : null,
    appearance: config ? { ...config.appearance } : appearance.normalizeAppearance(null),
    preferences: config
      ? { weekStart: config.weekStart, launchAtStartup: config.launchAtStartup }
      : preferences.normalizePreferences(null),
    calendars: runtime.calendars.map((c) => ({
      id: c.id,
      displayName: c.displayName,
      color: c.color,
      order: c.order,
      components: c.components || [],
      description: c.description || '',
      shared: Boolean(c.shared),
      ownerName: c.ownerName || '',
      ownerHref: c.ownerHref || '',
      permission: c.permission || 'owner',
      privileges: Array.isArray(c.privileges) ? c.privileges : [],
      privilegesKnown: c.privilegesKnown === true,
      canRead: c.canRead !== false,
      canEdit: c.canEdit !== false,
      canCreate: c.canCreate !== false,
      canDelete: c.canDelete !== false,
      canChangeRecurrence: c.canChangeRecurrence !== false,
    })),
    items: runtime.items,
    range: runtime.range,
    sync: runtime.sync,
    serverVersion: runtime.serverVersion || '',
    serverVersionNotice: calendarHelpers.fncalVersionNotice(runtime.serverVersion),
    network: getTransportStats(),
    outbox: taskOutbox ? taskOutbox.status() : { pending: 0, syncing: false, lastError: '', lastSuccessAt: 0, entries: [] },
    appVersion: app.getVersion(),
    appTitle: APP_TITLE,
    platform: process.platform,
    trayReady: trayReady(),
    trayError: lastTrayError,
  };
}

// A tray icon only counts as ready after it has really been registered.
// Hiding the sole window without a reachable tray icon would strand the app.
function trayReady() {
  if (nativeTray && nativeTray.exitCode === null && nativeTrayReady) return true;
  if (tray && !tray.isDestroyed() && electronTrayReady) return true;
  return false;
}

function emitState() {
  if (win && !win.isDestroyed()) win.webContents.send('state:changed', publicState());
}

function emitSyncFinished() {
  // Kept as a separate hook in case the UI wants to show a toast later.
}

function normalizeRange(range) {
  if (!range || !Number.isFinite(Number(range.startMs)) || !Number.isFinite(Number(range.endMs))) return null;
  const startMs = Number(range.startMs), endMs = Number(range.endMs);
  if (endMs <= startMs || endMs - startMs > 400 * 86400000) return null;
  return { startMs, endMs };
}

async function runSync(rangeInput, { reason = 'manual' } = {}) {
  const range = normalizeRange(rangeInput) || lastRange || getInitialRange();
  if (!isConfigured()) return publicState();
  lastRange = range;
  const token = ++syncToken;
  activeSyncs++;
  runtime.sync = { ...runtime.sync, status: 'syncing', error: '' };
  emitState();
  try {
    const cfg = clientConfig(config);
    // The ONLY full network snapshot (startup / explicit manual refresh /
    // saving connection settings). No C:time-range: FnCal returns every
    // event and task resource. Later month changes expand this local cache.
    //
    // A task click can arrive while the snapshot is in flight. Uploads that
    // finish during that window are not in the response we just received, so
    // never overwrite the cache with an older snapshot: await the queue and
    // fetch again until no local task mutation overlapped the network read.
    // If the queue cannot upload (offline), use the snapshot and re-apply the
    // durable optimistic bodies below.
    let snapshot;
    let items = null;
    let prevCalendars = runtime.calendars;
    let prevResources = runtime.resources;
    let prevSyncState = runtime.syncState;
    const rememberPrevious = () => {
      if (!snapshot) return;
      prevCalendars = snapshot.calendars;
      prevResources = snapshot.resources;
      prevSyncState = snapshot.syncState || prevSyncState;
    };
    for (;;) {
      if (taskOutbox && taskOutbox.size) {
        try { await taskOutbox.flush(); } catch { /* pending entries are overlaid below */ }
      }
      const mutationBefore = taskOutbox ? taskOutbox.mutationCount : 0;
      snapshot = await fetchAll(cfg, {
        previousCalendars: prevCalendars,
        previousResources: prevResources,
        syncState: prevSyncState,
      });
      if (token !== syncToken) return publicState();
      if (!taskOutbox) {
        items = await expandResources(snapshot.resources, snapshot.calendars, range);
        break;
      }
      if (taskOutbox.size) {
        try { await taskOutbox.flush(); } catch { /* offline */ }
        if (token !== syncToken) return publicState();
        // Still pending means offline/transient failure: keep the snapshot
        // and overlay the durable desired bodies. If it drained, fetch a
        // fresh snapshot so the newly uploaded task is part of the cache.
        if (taskOutbox.size) { items = await expandResources(snapshot.resources, snapshot.calendars, range); break; }
        rememberPrevious();
        continue;
      }
      if (taskOutbox.mutationCount !== mutationBefore) { rememberPrevious(); continue; }
      items = await expandResources(snapshot.resources, snapshot.calendars, range);
      if (taskOutbox.size || taskOutbox.mutationCount !== mutationBefore) { items = null; rememberPrevious(); continue; }
      break;
    }
    if (token !== syncToken) return publicState();
    runtime.calendars = snapshot.calendars;
    runtime.resources = snapshot.resources;
    runtime.syncState = snapshot.syncState || {};
    runtime.serverVersion = snapshot.serverVersion || runtime.serverVersion || '';
    runtime.items = items;
    runtime.range = range;
    runtime.sync = {
      status: 'ok', error: '', lastSyncAt: snapshot.fetchedAt, source: 'network',
      fullSyncAt: snapshot.fetchedAt, resourceCount: snapshot.resources.length,
      incremental: snapshot.incremental || null,
    };
    if (taskOutbox) await taskOutbox.reapplyOptimistic();
    persistCache();
    emitState();
    emitSyncFinished(reason);
    if (taskOutbox && taskOutbox.size) taskOutbox.flush().catch(() => {});
    return publicState();
  } catch (err) {
    if (token === syncToken) {
      runtime.sync = { ...runtime.sync, status: 'error', error: friendlyError(err) };
      emitState();
    }
    return publicState();
  } finally {
    activeSyncs = Math.max(0, activeSyncs - 1);
  }
}

// Local-only expansion for month navigation. It reads runtime.resources (the
// full snapshot stored at startup) and never calls CalDAV or sets sync status.
async function viewCachedRange(rangeInput) {
  const range = normalizeRange(rangeInput);
  if (!range || !isConfigured()) return { ok: false, error: '无效的本地日期范围', items: [], range: null };
  const items = await expandResources(runtime.resources, runtime.calendars, range);
  runtime.items = items;
  runtime.range = range;
  lastRange = range;
  return { ok: true, items, range };
}

function scheduleAutoRefresh() {
  if (autoTimer) { clearInterval(autoTimer); autoTimer = null; }
  if (!isConfigured()) return;
  autoTimer = setInterval(() => {
    if (isQuitting || !isConfigured() || activeSyncs > 0) return;
    if (taskOutbox && taskOutbox.size) taskOutbox.flush().catch(() => {});
    runSync(lastRange || getInitialRange(), { reason: 'auto' }).catch(() => {});
  }, AUTO_SYNC_INTERVAL_MS);
  if (autoTimer.unref) autoTimer.unref();
}

function applyLoginItemSetting(enabled) {
  try {
    // Packaged builds expose a small GUI launcher that passes --no-sandbox to the
    // Electron runtime. Register that launcher for startup instead of the runtime exe.
    const loginPath = app.isPackaged
      ? path.join(path.dirname(process.execPath), 'FnCal Desktop.exe')
      : process.execPath;
    const args = app.isPackaged ? [] : [path.resolve(__dirname, '..', '..')];
    app.setLoginItemSettings({ openAtLogin: Boolean(enabled), path: loginPath, args });
  } catch { /* not fatal */ }
}

function openExternalSafe(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    shell.openExternal(u.toString());
    return true;
  } catch { return false; }
}

function validateConfigInput(input, existing) {
  if (!input || typeof input !== 'object') throw new CalDavError('设置内容无效', 'CONFIG');
  const serverUrl = normalizeServerUrl(input.serverUrl);
  const username = String(input.username || '').trim();
  if (!username) throw new CalDavError('请填写 CalDAV 用户名。', 'CONFIG');
  const hasNewPassword = typeof input.password === 'string' && input.password.length > 0;
  if (!hasNewPassword && !(existing && hasSealedPassword(existing))) throw new CalDavError('请填写 CalDAV 密码。', 'CONFIG');
  const prefs = preferences.mergePreferences(input, existing || DEFAULT_CONFIG);
  const next = {
    schemaVersion: 4,
    serverUrl,
    username,
    allowInsecure: Boolean(input.allowInsecure),
    pinned: existing ? Boolean(existing.pinned) : DEFAULT_CONFIG.pinned,
    locked: existing ? Boolean(existing.locked) : false,
    weekStart: prefs.weekStart,
    launchAtStartup: prefs.launchAtStartup,
    window: existing && existing.window ? existing.window : pendingBounds || null,
    appearance: existing ? { ...existing.appearance } : appearance.normalizeAppearance(input.appearance),
    dock: existing ? windowDock.normalizeAnchor(existing.dock) : windowDock.normalizeAnchor(input.dock),
  };
  if (hasNewPassword) Object.assign(next, sealPassword(input.password));
  else next.passwordEnc = existing ? existing.passwordEnc : undefined;
  return next;
}

async function saveConfigFromInput(input) {
  const existing = config;
  const wasConfigured = isConfigured();
  const next = validateConfigInput(input, existing);
  const accountChanged = !wasConfigured || !existing
    || existing.serverUrl !== next.serverUrl || existing.username !== next.username;
  config = next;
  persistConfig();
  applyLoginItemSetting(config.launchAtStartup);
  if (win && !win.isDestroyed()) win.setAlwaysOnTop(Boolean(config.pinned));
  if (accountChanged) {
    if (taskOutbox) { taskOutbox.stop(); taskOutbox = null; }
    cache = null;
    runtime.calendars = [];
    runtime.items = [];
    runtime.resources = [];
    runtime.syncState = {};
    runtime.serverVersion = '';
    runtime.range = null;
    runtime.sync = { status: 'idle', error: '', lastSyncAt: 0, source: '' };
    setupTaskOutbox();
  }
  passwordReentryRequired = false;
  scheduleAutoRefresh();
  lastRange = normalizeRange(input.__range) || lastRange;
  rebuildTrayMenu();
  emitState();
  const snap = await runSync(lastRange, { reason: 'config' });
  return snap;
}

async function handleTestConnection(input) {
  try {
    if (!input || typeof input !== 'object') throw new CalDavError('设置内容无效', 'CONFIG');
    const candidate = {
      serverUrl: normalizeServerUrl(input.serverUrl),
      username: String(input.username || '').trim(),
      allowInsecure: Boolean(input.allowInsecure),
    };
    if (!candidate.username) throw new CalDavError('请填写 CalDAV 用户名。', 'CONFIG');
    let password = input.password;
    if (!password && config && config.serverUrl && hasSealedPassword(config)) {
      // Reuse the saved password only when testing the same account.
      try {
        const savedUrl = normalizeServerUrl(config.serverUrl);
        if (input.useSavedPassword || !input.password) {
          if (savedUrl === candidate.serverUrl && config.username === candidate.username) password = readPassword(config);
        }
      } catch { /* ignore */ }
    }
    if (!password) throw new CalDavError('请填写 CalDAV 密码。', 'CONFIG');
    const res = await testConnection({ ...candidate, password });
    return {
      ok: true,
      serverVersion: res.serverVersion || '',
      calendars: res.calendars.map((c) => ({
        displayName: c.displayName,
        color: c.color,
        components: c.components,
        shared: Boolean(c.shared),
        ownerName: c.ownerName || '',
        permission: c.permission || 'owner',
        canEdit: c.canEdit !== false,
        canCreate: c.canCreate !== false,
      })),
    };
  } catch (err) {
    return { ok: false, error: friendlyError(err), code: err.code || 'ERROR' };
  }
}

function getInitialRange() {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth() - 2, 1);
  const end = new Date(now.getFullYear(), now.getMonth() + 3, 1);
  return { startMs: start.getTime(), endMs: end.getTime() };
}

function iconPath(name) { return path.join(ASSETS_DIR, name); }

const DOCK_PAD = windowDock.SHADOW_INSET;
const DOCK_THRESHOLD = windowDock.SNAP_THRESHOLD;
// Visible breathing room between a docked card and the screen edge (DIP).
const DOCK_GAP = 10;

function displayById(id) {
  if (id == null) return null;
  return screen.getAllDisplays().find((d) => String(d.id) === String(id)) || null;
}

function sameBounds(a, b) {
  return Boolean(a && b) && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function persistGeometry(bounds, dockAnchor) {
  pendingBounds = { ...bounds };
  if (config && config.locked) lockedBounds = { ...bounds };
  if (!config) return;
  config.window = { ...bounds };
  config.dock = dockAnchor ? windowDock.normalizeAnchor(dockAnchor) : null;
  try { persistConfig(); } catch (err) { console.error('[window] persist position failed:', err && err.message ? err.message : err); }
}

function setBoundsForDock(bounds) {
  if (!win || win.isDestroyed()) return;
  applyingDockBounds = true;
  try {
    win.setBounds(bounds, false);
  } finally {
    setTimeout(() => { applyingDockBounds = false; }, 80).unref();
  }
}

function isWindowLocked() {
  return Boolean(config && config.locked);
}

function applyWindowLockState() {
  const locked = isWindowLocked();
  if (!win || win.isDestroyed()) return;
  try { win.setMovable(!locked); } catch { /* platform may not support it */ }
  try { win.setResizable(!locked); } catch { /* platform may not support it */ }
  lockedBounds = locked ? { ...win.getBounds() } : null;
}

function restoreLockedBounds() {
  if (!win || win.isDestroyed() || !lockedBounds) return;
  if (sameBounds(win.getBounds(), lockedBounds)) return;
  applyingDockBounds = true;
  try {
    win.setBounds(lockedBounds, false);
  } finally {
    setTimeout(() => { applyingDockBounds = false; }, 80).unref();
  }
}

function registerLockShortcut() {
  try { globalShortcut.unregisterAll(); } catch { /* ignore */ }
  for (const candidate of LOCK_SHORTCUT_CANDIDATES) {
    try {
      if (globalShortcut.register(candidate.accelerator, () => {
        if (config) setLocked(!config.locked);
      })) {
        lockShortcutLabel = candidate.label;
        break;
      }
    } catch { /* try the next accelerator */ }
  }
}

function snapWindowToNearestEdge() {
  if (!win || win.isDestroyed() || !win.isVisible() || win.isMinimized() || manualResize || applyingDockBounds) return;
  if (isWindowLocked()) return;
  const current = win.getBounds();
  const display = screen.getDisplayMatching(current);
  const prefer = config && config.dock ? config.dock : {};
  const snap = windowDock.snapBounds(current, display.workArea, { pad: DOCK_PAD, threshold: DOCK_THRESHOLD, gap: DOCK_GAP, preferHorizontal: prefer.horizontal, preferVertical: prefer.vertical });
  if (!snap.snapped) {
    if (config && config.dock) persistGeometry(current, null);
    else pendingBounds = { ...current };
    return;
  }
  const anchor = windowDock.anchorFromSnap(snap, display.workArea, String(display.id));
  let applied = current;
  if (!sameBounds(snap.bounds, current)) {
    setBoundsForDock(snap.bounds);
    applied = win.getBounds();
  }
  persistGeometry(applied, anchor);
}

function reanchorCurrentDock() {
  if (!win || win.isDestroyed() || !win.isVisible() || win.isMinimized() || manualResize || applyingDockBounds) return;
  const stored = config ? windowDock.normalizeAnchor(config.dock) : null;
  if (!stored) return;
  const current = win.getBounds();
  const display = displayById(stored.displayId) || screen.getDisplayMatching(current);
  const reanchored = windowDock.reanchorBounds(stored, display.workArea, current, { pad: DOCK_PAD, gap: DOCK_GAP });
  if (!reanchored) return;
  let applied = current;
  if (!sameBounds(reanchored.bounds, current)) {
    setBoundsForDock(reanchored.bounds);
    applied = win.getBounds();
  }
  const anchor = windowDock.anchorForBounds({ ...stored, displayId: String(display.id) }, display.workArea, applied, { pad: DOCK_PAD });
  persistGeometry(applied, anchor);
}

function createWindow() {
  const anchor = config ? windowDock.normalizeAnchor(config.dock) : null;
  const saved = config && config.window ? config.window : pendingBounds || {};
  let display = screen.getPrimaryDisplay();
  if (anchor) {
    display = displayById(anchor.displayId) || display;
  } else if (Number.isFinite(Number(saved.x)) && Number.isFinite(Number(saved.y))) {
    // A display left of/above the primary has negative coordinates; keep the
    // saved position on that display instead of clamping it to the primary.
    const probe = { x: Math.round(Number(saved.x)), y: Math.round(Number(saved.y)), width: Math.round(Number(saved.width) || DEFAULT_WIDTH), height: Math.round(Number(saved.height) || DEFAULT_HEIGHT) };
    display = screen.getDisplayMatching(probe);
  }
  const wa = display.workArea;
  const minW = Math.min(MIN_WIDTH, wa.width);
  const minH = Math.min(MIN_HEIGHT, wa.height);
  const width = clamp(Math.round(Number(saved.width) || DEFAULT_WIDTH), minW, wa.width);
  const height = clamp(Math.round(Number(saved.height) || DEFAULT_HEIGHT), minH, wa.height);
  let initialBounds = anchor ? windowDock.boundsForDock(anchor, wa, width, height, { pad: DOCK_PAD, gap: DOCK_GAP }) : null;
  if (!initialBounds) {
    if (Number.isFinite(Number(saved.x)) && Number.isFinite(Number(saved.y))) {
      initialBounds = windowDock.normalizeSavedBounds({ ...saved, width, height }, wa);
    } else {
      initialBounds = { x: wa.x + wa.width - width - 28, y: wa.y + 36, width, height };
    }
  }
  // Keep the window size within the target work area even when restoring a
  // save made on a larger monitor.
  initialBounds.width = clamp(initialBounds.width, minW, wa.width);
  initialBounds.height = clamp(initialBounds.height, minH, wa.height);
  if (!anchor) {
    initialBounds = windowDock.normalizeSavedBounds(initialBounds, wa);
  }
  const { x, y } = initialBounds;
  try { nativeTheme.themeSource = config ? config.appearance.theme : 'system'; } catch { /* ignore */ }

  win = new BrowserWindow({
    width, height, x, y,
    minWidth: minW, minHeight: minH,
    frame: false, transparent: true, backgroundColor: '#00000000',
    resizable: true, movable: true, minimizable: false, maximizable: false,
    fullscreenable: false, skipTaskbar: true, hasShadow: false, show: false,
    title: APP_TITLE,
    icon: iconPath('icon.ico'),
    alwaysOnTop: Boolean(config && config.pinned),
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      backgroundThrottling: false,
      webSecurity: true,
    },
  });
  win.setMenu(null);
  win.setSkipTaskbar(true);
  // On scaled Windows displays a frameless resizable window is inflated by a
  // couple of pixels while it is constructed. Re-apply the intended bounds
  // once so the saved size does not creep by 2px on every launch.
  applyingDockBounds = true;
  try { win.setBounds(initialBounds, false); } catch { /* ignore */ }
  setTimeout(() => { applyingDockBounds = false; }, 80).unref();
  applyWindowLockState();
  win.loadFile(RENDERER_HTML);

  win.once('ready-to-show', () => {
    if (process.env.FNCAL_WIDGET_START_HIDDEN === '1') return;
    win.show();
  });
  win.on('show', () => { rebuildTrayMenu(); });
  win.on('hide', () => { rebuildTrayMenu(); });
  win.on('close', (e) => {
    if (!isQuitting) { e.preventDefault(); hideToTray(); }
  });
  win.on('minimize', (e) => {
    if (!isQuitting) { e.preventDefault(); hideToTray(); }
  });
  win.on('closed', () => { win = null; });

  const rememberBounds = () => {
    if (!win || win.isDestroyed() || win.isMinimized() || !win.isVisible() || manualResize || applyingDockBounds) return;
    if (isWindowLocked()) { restoreLockedBounds(); return; }
    const bounds = win.getBounds();
    pendingBounds = { ...bounds };
    if (config) { config.window = { ...bounds }; persistConfig(); }
  };
  const scheduleRememberBounds = () => {
    if (boundsTimer) clearTimeout(boundsTimer);
    boundsTimer = setTimeout(rememberBounds, 350);
  };
  const scheduleDockCheck = () => {
    if (dockCheckTimer) clearTimeout(dockCheckTimer);
    dockCheckTimer = setTimeout(() => {
      dockCheckTimer = null;
      snapWindowToNearestEdge();
    }, 90);
  };
  win.on('move', () => {
    if (applyingDockBounds || manualResize) return;
    if (isWindowLocked()) { restoreLockedBounds(); return; }
    scheduleDockCheck();
    scheduleRememberBounds();
  });
  win.on('moved', () => {
    if (applyingDockBounds || manualResize) return;
    if (isWindowLocked()) { restoreLockedBounds(); return; }
    snapWindowToNearestEdge();
    scheduleRememberBounds();
  });
  win.on('resize', () => {
    if (isWindowLocked()) { restoreLockedBounds(); return; }
    scheduleRememberBounds();
  });

  if (process.env.FNCAL_WIDGET_CAPTURE) scheduleCaptureHook();
}

function scheduleCaptureHook() {
  const out = process.env.FNCAL_WIDGET_CAPTURE;
  const delay = Number(process.env.FNCAL_WIDGET_CAPTURE_DELAY_MS) || 3200;
  setTimeout(async () => {
    try {
      if (!win || win.isDestroyed()) return;
      const image = await win.webContents.capturePage();
      fs.writeFileSync(out, image.toPNG());
    } catch (err) {
      console.error('capture failed', err);
    }
    if (process.env.FNCAL_WIDGET_EXIT_AFTER_SHOT === '1') {
      isQuitting = true;
      app.quit();
    }
  }, delay);
}

function showWindow() {
  if (!win || win.isDestroyed()) return;
  if (!win.isVisible()) win.show();
  if (win.isMinimized()) win.restore();
  if (typeof win.setSkipTaskbar === 'function') win.setSkipTaskbar(true);
  win.moveTop();
  win.focus();
}

function notifyRendererToast(message) {
  if (win && !win.isDestroyed() && message) win.webContents.send('ui:toast', String(message));
}

function sendNativeTrayCommand(command) {
  if (!nativeTray || nativeTray.exitCode !== null) return false;
  try {
    if (nativeTray.stdin && !nativeTray.stdin.destroyed) {
      nativeTray.stdin.write(`${command}\n`);
      return true;
    }
  } catch { /* helper already gone */ }
  return false;
}

function ensureTray() {
  if (trayReady()) return true;
  if (nativeTray && nativeTray.exitCode === null) return false;
  if (tray && !tray.isDestroyed()) return false;
  try {
    createTray();
  } catch (err) {
    console.error('tray creation failed:', err && err.message ? err.message : err);
    tray = null;
  }
  return trayReady();
}

function hideToTray() {
  if (!win || win.isDestroyed()) return false;
  manualResize = null;
  if (!ensureTray()) {
    notifyRendererToast('系统托盘图标不可用，窗口保持显示。请从桌面快捷方式启动已安装版本。');
    return false;
  }
  win.hide();
  rebuildTrayMenu();
  if (!trayHintShown) {
    trayHintShown = true;
    if (nativeTray && nativeTrayReady) {
      sendNativeTrayCommand('notify 已隐藏到系统托盘|点击托盘图标或右键选择“显示小部件”即可恢复');
    } else if (process.platform === 'win32' && tray && !tray.isDestroyed()) {
      // Electron's own notification-area balloon is only available for the
      // fallback Electron Tray. The native helper is a notification icon.
      try {
        tray.displayBalloon({
          iconType: 'info',
          title: 'FnCal Desktop 已隐藏到托盘',
          content: '点击任务栏通知区域的日历图标，或右键选择“显示小部件”即可恢复。',
        });
      } catch { /* the icon itself remains available for recovery */ }
    }
  }
  return true;
}

function toggleWindowVisibility() {
  if (!win || win.isDestroyed()) return;
  if (win.isVisible()) hideToTray();
  else showWindow();
}

function openSettingsFromTray() {
  showWindow();
  if (win && !win.isDestroyed()) {
    win.webContents.send('ui:open-settings');
  }
}

function refreshFromTray() {
  if (isConfigured()) runSync(lastRange || getInitialRange(), { reason: 'tray' });
  else openSettingsFromTray();
}

function openFncalWebFromTray() {
  if (config && config.serverUrl) openExternalSafe(config.serverUrl);
  else openSettingsFromTray();
}

function rebuildTrayMenu() {
  const visible = Boolean(win && !win.isDestroyed() && win.isVisible());
  const pinned = Boolean(config && config.pinned);
  const locked = Boolean(config && config.locked);
  const startup = Boolean(config && config.launchAtStartup);
  const configured = Boolean(config);
  // Keep the native helper menu in sync (labels + check marks) even when the
  // Electron fallback tray is not in use.
  sendNativeTrayCommand(`state visible=${visible ? 1 : 0} pinned=${pinned ? 1 : 0} locked=${locked ? 1 : 0} startup=${startup ? 1 : 0} configured=${configured ? 1 : 0} web=${config && config.serverUrl ? 1 : 0}`);
  if (!tray || tray.isDestroyed()) return;
  const template = [
    { label: visible ? '隐藏到托盘' : '显示小部件', click: () => (visible ? hideToTray() : showWindow()) },
    { label: '立即刷新', click: () => refreshFromTray() },
    { type: 'separator' },
    { label: '窗口置顶', type: 'checkbox', checked: pinned, enabled: configured, click: (item) => { setPinned(item.checked); } },
    { label: `锁定位置（${lockShortcutLabel}）`, type: 'checkbox', checked: locked, click: (item) => { setLocked(item.checked); } },
    { label: '开机自动启动', type: 'checkbox', checked: startup, enabled: configured, click: (item) => { setLaunchAtStartup(item.checked); } },
    { type: 'separator' },
    { label: '连接与设置…', click: () => openSettingsFromTray() },
    { label: '打开 FnCal 网页', enabled: Boolean(config && config.serverUrl), click: () => openFncalWebFromTray() },
    { type: 'separator' },
    { label: '退出 FnCal Desktop', click: () => { isQuitting = true; app.quit(); } },
  ];
  tray.setContextMenu(Menu.buildFromTemplate(template));
}

function nativeTrayHelperCandidates() {
  if (app.isPackaged) {
    return [
      path.join(path.dirname(process.execPath), 'tray-host.exe'),
      path.join(process.resourcesPath, 'tray-host.exe'),
      path.join(process.resourcesPath, 'app', 'build', 'tray-host.exe'),
    ];
  }
  return [
    path.join(app.getAppPath(), 'build', 'tray-host.exe'),
    path.join(__dirname, '..', '..', 'build', 'tray-host.exe'),
  ];
}

function findNativeTrayHelper() {
  for (const candidate of nativeTrayHelperCandidates()) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch { /* try the next packaged layout */ }
  }
  return null;
}

function quitFromTray() {
  isQuitting = true;
  app.quit();
}

function handleNativeTrayCommand(command) {
  const text = String(command || '').trim();
  if (!text) return;
  const space = text.indexOf(' ');
  const name = (space === -1 ? text : text.slice(0, space)).toLowerCase();
  const arg = space === -1 ? '' : text.slice(space + 1).trim();
  switch (name) {
    case 'ready':
      nativeTrayErrors = 0;
      if (!nativeTrayReady) {
        nativeTrayReady = true;
        lastTrayError = '';
        emitState();
      }
      rebuildTrayMenu();
      break;
    case 'error':
      nativeTrayReady = false;
      nativeTrayErrors += 1;
      lastTrayError = arg || 'tray registration failed';
      console.error('FnCal tray registration failed:', lastTrayError);
      emitState();
      if (nativeTrayErrors >= 3 && !forceElectronTray) {
        forceElectronTray = true;
        stopNativeTray();
        try { createTray(); } catch (err) { console.error('tray fallback failed:', err && err.message ? err.message : err); }
      }
      break;
    case 'state-request': rebuildTrayMenu(); break;
    case 'show': showWindow(); break;
    case 'hide': hideToTray(); break;
    case 'toggle': toggleWindowVisibility(); break;
    case 'settings': openSettingsFromTray(); break;
    case 'refresh': refreshFromTray(); break;
    case 'pin': if (config) setPinned(!config.pinned); break;
    case 'lock': if (config) setLocked(!config.locked); break;
    case 'startup': if (config) setLaunchAtStartup(!config.launchAtStartup); break;
    case 'web': openFncalWebFromTray(); break;
    case 'quit': quitFromTray(); break;
    default: break;
  }
}

function stopNativeTray() {
  const helper = nativeTray;
  nativeTray = null;
  nativeTrayPath = null;
  nativeTrayBuffer = '';
  nativeTrayReady = false;
  if (!helper) return;
  nativeTrayStopping = true;
  try {
    if (helper.stdin && !helper.stdin.destroyed) {
      helper.stdin.write('quit\n');
      helper.stdin.end();
    }
  } catch { /* the helper may already have exited */ }
  const timer = setTimeout(() => {
    try { if (helper.exitCode === null) helper.kill(); } catch { /* ignore */ }
  }, 500);
  timer.unref();
}

function scheduleNativeTrayRestart() {
  if (isQuitting || nativeTrayStopping || tray) return;
  if (nativeTrayRestarts >= 3) {
    forceElectronTray = true;
    try { createTray(); } catch (err) { console.error('tray fallback failed:', err.message); }
    return;
  }
  nativeTrayRestarts += 1;
  const timer = setTimeout(() => {
    if (isQuitting || nativeTray || tray) return;
    try { createTray(); } catch (err) { console.error('native tray restart failed:', err.message); }
  }, 700);
  timer.unref();
}

function startNativeTray() {
  if (process.platform !== 'win32') return false;
  if (nativeTray && nativeTray.exitCode === null) return true;
  if (forceElectronTray) return false;
  const sourceHelperPath = findNativeTrayHelper();
  if (!sourceHelperPath) {
    console.error('native tray helper not found in:', nativeTrayHelperCandidates().join(', '));
    return false;
  }
  // Stage the helper in a normal-integrity per-user folder first. A helper
  // copied into a Low-integrity portable folder cannot reach Explorer's tray.
  const helperPath = prepareNativeTrayHelper(sourceHelperPath, {
    userDataDir: app.getPath('userData'),
    localAppData: process.env.LOCALAPPDATA,
  });
  try {
    const helper = spawn(helperPath, ['--parent', String(process.pid)], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    nativeTray = helper;
    nativeTrayPath = helperPath;
    nativeTrayBuffer = '';
    nativeTrayStopping = false;
    nativeTrayReady = false;
    nativeTrayErrors = 0;
    helper.stdout.setEncoding('utf8');
    helper.stdout.on('data', (chunk) => {
      nativeTrayBuffer += chunk;
      let newline = nativeTrayBuffer.indexOf('\n');
      while (newline !== -1) {
        const command = nativeTrayBuffer.slice(0, newline).trim();
        nativeTrayBuffer = nativeTrayBuffer.slice(newline + 1);
        if (command) handleNativeTrayCommand(command);
        newline = nativeTrayBuffer.indexOf('\n');
      }
    });
    helper.stderr.setEncoding('utf8');
    helper.stderr.on('data', (chunk) => {
      const text = String(chunk).trim();
      if (text) console.error('FnCal tray helper:', text);
    });
    helper.stdin.on('error', () => { /* helper already closed its stdin */ });
    helper.on('error', (err) => {
      console.error('FnCal tray helper error:', err.message);
      if (nativeTray === helper) {
        nativeTray = null;
        nativeTrayPath = null;
        nativeTrayBuffer = '';
        nativeTrayReady = false;
        emitState();
      }
      forceElectronTray = true;
      if (!isQuitting) {
        setTimeout(() => {
          if (!isQuitting && !tray) {
            try { createTray(); } catch (fallbackError) { console.error('tray fallback failed:', fallbackError.message); }
          }
        }, 200).unref();
      }
    });
    helper.on('exit', (code, signal) => {
      if (nativeTray === helper) {
        nativeTray = null;
        nativeTrayPath = null;
        nativeTrayBuffer = '';
        nativeTrayReady = false;
        emitState();
      }
      if (nativeTrayStopping || isQuitting) return;
      console.error('FnCal tray helper exited:', code, signal || '');
      scheduleNativeTrayRestart();
    });
    trayPromotionAttempts = 0;
    retryTrayPromotion();
    const stabilityTimer = setTimeout(() => {
      if (nativeTray === helper) nativeTrayRestarts = 0;
    }, 5000);
    stabilityTimer.unref();
    return true;
  } catch (err) {
    console.error('native tray helper start failed:', err.message);
    nativeTray = null;
    nativeTrayPath = null;
    nativeTrayReady = false;
    return false;
  }
}

// Windows 11 puts newly registered tray icons in the overflow panel by default.
// Mark this application's own notification icon as promoted in the per-user shell
// setting; never touch other programs' entries or the global auto-tray preference.
function promoteOwnTrayIcon() {
  if (process.platform !== 'win32' || (!tray && !nativeTray) || (tray && tray.isDestroyed())) return;
  const regExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe');
  const ownPaths = [process.execPath];
  if (nativeTrayPath) ownPaths.push(path.resolve(nativeTrayPath));
  // A recursive query can stop before reaching our key. Inspect each numeric
  // child directly so every FnCal icon (dev, packaged, or staged helper) is
  // found. The retry loop covers the short gap before the helper registers.
  promoteOwnTrayIconInRegistry({ regExe, ownPaths, execFile }).then((ownKeys) => {
    if (ownKeys.length) {
      if (tray && !tray.isDestroyed() && !electronTrayReady) {
        electronTrayReady = true;
        emitState();
      }
      return;
    }
    retryTrayPromotion();
  }).catch(() => { retryTrayPromotion(); });
}

function retryTrayPromotion() {
  if (process.platform !== 'win32' || (!tray && !nativeTray) || isQuitting) return;
  if (trayPromotionAttempts >= 12 || trayPromotionTimer) return;
  trayPromotionTimer = setTimeout(() => {
    trayPromotionTimer = null;
    trayPromotionAttempts += 1;
    promoteOwnTrayIcon();
  }, 500);
  trayPromotionTimer.unref();
}

function createTray() {
  if (tray && !tray.isDestroyed()) return;
  if (process.platform === 'win32' && startNativeTray()) return;
  electronTrayReady = false;
  let image = nativeImage.createFromPath(iconPath(process.platform === 'win32' ? 'icon.ico' : 'tray.png'));
  if (!image || image.isEmpty()) image = nativeImage.createFromPath(iconPath('tray.png'));
  tray = new Tray(image);
  tray.setToolTip('FnCal Desktop · 点击显示/隐藏小部件');
  tray.on('click', () => { toggleWindowVisibility(); });
  tray.on('double-click', () => { showWindow(); });
  if (process.platform !== 'win32') {
    electronTrayReady = true;
    emitState();
  }
  rebuildTrayMenu();
  trayPromotionAttempts = 0;
  retryTrayPromotion();
}

function refreshTraySoon() {
  if (trayRefreshTimer) clearTimeout(trayRefreshTimer);
  trayRefreshTimer = setTimeout(rebuildTrayMenu, 100);
}

// The visible card is inset from the native window by the transparent shadow
// padding. Windows hit-tests the frameless resize border at the outer window
// edge, which is outside the card. Starting the drag from the renderer's
// visible border lets the cursor and the resize action agree on that border.
function beginManualResize(direction) {
  if (!win || win.isDestroyed() || manualResize || isWindowLocked()) return false;
  if (!RESIZE_DIRECTIONS.has(direction)) return false;
  manualResize = {
    direction,
    cursor: screen.getCursorScreenPoint(),
    bounds: win.getBounds(),
    startedAt: Date.now(),
  };
  return true;
}

function updateManualResize() {
  if (!manualResize || !win || win.isDestroyed() || isWindowLocked()) return;
  if (Date.now() - manualResize.startedAt > 60000) {
    manualResize = null;
    return;
  }
  const cursor = screen.getCursorScreenPoint();
  const dx = Math.round(cursor.x - manualResize.cursor.x);
  const dy = Math.round(cursor.y - manualResize.cursor.y);
  const start = manualResize.bounds;
  const wa = screen.getDisplayMatching(start).workArea;
  const dir = manualResize.direction;
  let x = start.x;
  let y = start.y;
  let width = start.width;
  let height = start.height;
  if (dir.includes('e')) {
    width = clamp(start.width + dx, MIN_WIDTH, Math.max(MIN_WIDTH, wa.x + wa.width - start.x));
  }
  if (dir.includes('w')) {
    const right = start.x + start.width;
    width = clamp(start.width - dx, MIN_WIDTH, Math.max(MIN_WIDTH, right - wa.x));
    x = right - width;
  }
  if (dir.includes('s')) {
    height = clamp(start.height + dy, MIN_HEIGHT, Math.max(MIN_HEIGHT, wa.y + wa.height - start.y));
  }
  if (dir.includes('n')) {
    const bottom = start.y + start.height;
    height = clamp(start.height - dy, MIN_HEIGHT, Math.max(MIN_HEIGHT, bottom - wa.y));
    y = bottom - height;
  }
  if (x !== start.x || y !== start.y || width !== start.width || height !== start.height) {
    win.setBounds({ x, y, width, height }, false);
  }
}

function endManualResize() {
  manualResize = null;
  // A docked widget grows/shrinks away from its anchored edge. Re-apply the
  // stored anchor after the pointer is released so the visible card keeps its
  // breathing gap at every size.
  setTimeout(reanchorCurrentDock, 0).unref();
}

function setAppearanceSettings(input) {
  const next = appearance.validateAppearance(input, config.appearance);
  config.appearance = next;
  persistConfig();
  try { nativeTheme.themeSource = next.theme; } catch { /* ignore */ }
  emitState();
  return publicState();
}

function setPreferences(input) {
  if (!config) return publicState();
  const next = preferences.validatePreferences(input, {
    weekStart: config.weekStart,
    launchAtStartup: config.launchAtStartup,
  });
  config.weekStart = next.weekStart;
  if (config.launchAtStartup !== next.launchAtStartup) {
    config.launchAtStartup = next.launchAtStartup;
    applyLoginItemSetting(config.launchAtStartup);
    rebuildTrayMenu();
  }
  persistConfig();
  emitState();
  return publicState();
}

function setPinned(value) {
  if (!config) return false;
  config.pinned = Boolean(value);
  persistConfig();
  if (win && !win.isDestroyed()) win.setAlwaysOnTop(config.pinned);
  rebuildTrayMenu();
  emitState();
  return true;
}

function setLocked(value) {
  if (!config) return false;
  const next = Boolean(value);
  const changed = Boolean(config.locked) !== next;
  config.locked = next;
  persistConfig();
  manualResize = null;
  applyWindowLockState();
  rebuildTrayMenu();
  emitState();
  if (changed) {
    notifyRendererToast(next
      ? `已锁定小部件位置，按 ${lockShortcutLabel} 解锁`
      : '已解锁小部件位置，可拖动或缩放');
  }
  return true;
}

function setLaunchAtStartup(value) {
  if (!config) return false;
  config.launchAtStartup = Boolean(value);
  persistConfig();
  applyLoginItemSetting(config.launchAtStartup);
  rebuildTrayMenu();
  emitState();
  return true;
}

function registerIpc() {
  ipcMain.handle('state:get', () => publicState());
  ipcMain.handle('sync:now', async (_event, range) => {
    const normalized = normalizeRange(range);
    if (normalized) lastRange = normalized;
    if (!isConfigured()) return publicState();
    return runSync(lastRange, { reason: 'manual' });
  });
  ipcMain.handle('calendar:view', async (_event, range) => {
    try { return await viewCachedRange(range); }
    catch (err) { return { ok: false, error: friendlyError(err), items: [], range: null }; }
  });
  ipcMain.handle('item:mutate', async (_event, input) => {
    try {
      if (!isConfigured()) throw new CalDavError('请先配置 FnCal 连接。', 'CONFIG');
      // Task deletion does not wait for uploads: enqueueTaskDelete turns the
      // same-URL queue entry into a tombstone (coalescing any pending PUT,
      // including one already in flight) and schedules the DELETE in back.
      const mutationContext = {
        clientConfig: () => clientConfig(config),
        runtime,
        syncNow: () => runSync(lastRange || getInitialRange(), { reason: 'mutation' }),
        enqueueTask: async (change) => {
          if (!taskOutbox) throw new CalDavError('本地任务队列尚未就绪，请稍后重试。', 'OUTBOX');
          return taskOutbox.enqueue(change);
        },
        enqueueTaskDelete: async (change) => {
          if (!taskOutbox) throw new CalDavError('本地任务队列尚未就绪，请稍后重试。', 'OUTBOX');
          return taskOutbox.enqueueDelete(change);
        },
      };
      const result = await applyMutation(mutationContext, input);
      return { ...result, state: publicState() };
    } catch (err) {
      console.error('[mutation]', err && err.stack ? err.stack : err);
      return {
        ok: false,
        error: friendlyError(err),
        code: err && err.code ? String(err.code) : 'ERROR',
        state: publicState(),
      };
    }
  });
  ipcMain.handle('config:test', async (_event, input) => handleTestConnection(input));
  ipcMain.handle('config:save', async (_event, input) => {
    try {
      const merged = { ...(input || {}) };
      if (lastRange && !merged.__range) merged.__range = lastRange;
      const state = await saveConfigFromInput(merged);
      return { ok: true, state };
    } catch (err) {
      return { ok: false, error: friendlyError(err), code: err.code || 'ERROR' };
    }
  });
  ipcMain.handle('window:setPinned', (_event, value) => {
    const ok = setPinned(Boolean(value));
    return { ok, state: publicState() };
  });
  ipcMain.handle('window:setLocked', (_event, value) => {
    const ok = setLocked(Boolean(value));
    return { ok, state: publicState() };
  });
  ipcMain.handle('window:setLaunchAtStartup', (_event, value) => {
    const ok = setLaunchAtStartup(Boolean(value));
    return { ok, state: publicState() };
  });
  ipcMain.handle('preferences:set', (_event, input) => {
    try {
      const state = setPreferences(input);
      return { ok: true, state };
    } catch (err) {
      return { ok: false, error: friendlyError(err), code: err.code || 'ERROR', state: publicState() };
    }
  });
  ipcMain.handle('appearance:set', (_event, input) => {
    try {
      const state = setAppearanceSettings(input);
      return { ok: true, state };
    } catch (err) {
      return { ok: false, error: friendlyError(err), code: err.code || 'ERROR', state: publicState() };
    }
  });
  ipcMain.on('window:hide', () => { hideToTray(); });
  ipcMain.on('window:resize-start', (_event, direction) => { beginManualResize(String(direction || '')); });
  ipcMain.on('window:resize-update', () => { updateManualResize(); });
  ipcMain.on('window:resize-end', () => { endManualResize(); });
  ipcMain.handle('shell:openExternal', (_event, url) => openExternalSafe(url));
}

function bootFromEnvironmentForTests() {
  // Only used by local automated visual checks. Production never sets this env var.
  const raw = process.env.FNCAL_WIDGET_TEST_CONFIG;
  if (!raw) return;
  try {
    const input = JSON.parse(raw);
    const existing = config;
    const next = validateConfigInput(input, existing);
    if (input.password) Object.assign(next, sealPassword(String(input.password)));
    config = next;
    persistConfig();
  } catch (err) {
    console.error('test config invalid', err);
  }
}

let appStarted = false;

async function startApp() {
  if (appStarted) return;
  appStarted = true;
  loadConfig();
  bootFromEnvironmentForTests();
  loadCache();
  lastRange = normalizeRange(runtime.range) || lastRange || getInitialRange();
  setupTaskOutbox();
  if (taskOutbox && taskOutbox.size) {
    try { await taskOutbox.reapplyOptimistic(); } catch { /* full sync below re-applies again */ }
  }
  scheduleAutoRefresh();
  registerIpc();
  nativeTheme.on('updated', () => { emitState(); });
  screen.on('display-metrics-changed', () => { setTimeout(reanchorCurrentDock, 120); });
  screen.on('display-removed', () => { setTimeout(reanchorCurrentDock, 120); });
  createTray();
  createWindow();
  registerLockShortcut();
  rebuildTrayMenu();
  if (isConfigured()) {
    // One full network snapshot per launch. Month switching uses calendar:view
    // (local cache expansion) and never reaches the network.
    runSync(lastRange, { reason: 'boot' }).finally(() => {
      if (taskOutbox && taskOutbox.size) taskOutbox.flush().catch(() => {});
    }).catch(() => {});
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => { showWindow(); });
  app.whenReady().then(async () => {
    if (process.platform === 'darwin') { try { app.dock.hide(); } catch { /* ignore */ } }
    await startApp();
  });
  app.on('activate', () => { showWindow(); });
  // Keep running in the tray when the frameless widget is hidden/closed.
  app.on('window-all-closed', (e) => { if (e && e.preventDefault) e.preventDefault(); });
  app.on('before-quit', () => {
    isQuitting = true;
    try { globalShortcut.unregisterAll(); } catch { /* ignore */ }
    stopNativeTray();
    if (autoTimer) clearInterval(autoTimer);
    if (boundsTimer) clearTimeout(boundsTimer);
    if (trayRefreshTimer) clearTimeout(trayRefreshTimer);
    if (trayPromotionTimer) clearTimeout(trayPromotionTimer);
    if (dockCheckTimer) clearTimeout(dockCheckTimer);
    try { if (win && !win.isDestroyed()) { const b = win.getBounds(); pendingBounds = b; if (config) { config.window = b; persistConfig(); } } } catch { /* ignore */ }
    try { if (tray) { tray.destroy(); tray = null; } } catch { /* ignore */ }
  });
}
