'use strict';

// Windows 11 stores notification-area preferences as one registry subkey per
// icon. A recursive `reg query /s` stops at the first unreadable subkey on some
// machines, which made FnCal miss its own freshly-created entry. Enumerate the
// children explicitly and inspect only FnCal's own icons.
const { execFile: defaultExecFile } = require('node:child_process');

const NOTIFY_ICON_ROOT = 'HKCU\\Control Panel\\NotifyIconSettings';

function queryRegistry(execFile, regExe, args) {
  return new Promise((resolve) => {
    execFile(regExe, args, {
      encoding: 'utf8', windowsHide: true, timeout: 4000, maxBuffer: 4 * 1024 * 1024,
    }, (error, stdout) => resolve(String(stdout || '')));
  });
}

function parseNotifyIconSubkeys(stdout) {
  const keys = [];
  const pattern = /^HKEY_CURRENT_USER\\Control Panel\\NotifyIconSettings\\(\d+)\s*$/i;
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const match = pattern.exec(line.trim());
    if (match) keys.push(`${NOTIFY_ICON_ROOT}\\${match[1]}`);
  }
  return [...new Set(keys)];
}

function parseNotifyIconRecord(stdout) {
  const text = String(stdout || '');
  const tooltip = /^\s*InitialTooltip\s+REG_\w+\s+(.+?)\s*$/im.exec(text);
  const executable = /^\s*ExecutablePath\s+REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/im.exec(text);
  return {
    tooltip: tooltip ? tooltip[1] : '',
    executablePath: executable ? executable[1].replace(/^"(.*)"$/, '$1') : '',
  };
}

function normalizeWindowsPath(value) {
  return String(value || '').trim().replace(/^"(.*)"$/, '$1').replace(/\//g, '\\').toLowerCase();
}

function isOwnTrayIconRecord(record, ownPaths = []) {
  if (!record || !record.executablePath) return false;
  const recorded = normalizeWindowsPath(record.executablePath);
  const own = ownPaths.filter(Boolean).map(normalizeWindowsPath);
  if (own.includes(recorded)) return true;
  // Only FnCal's launcher, packaged binary, or native tray helper qualify.
  // Never promote another application that merely happens to mention FnCal.
  const ownProductBinary = /\\(?:fncal desktop(?:-bin)?|tray-host(?:-[0-9a-f]{12})?)\.exe$/i.test(recorded);
  return ownProductBinary && (record.tooltip === 'FnCal Desktop' || own.includes(recorded));
}

async function promoteOwnTrayIconInRegistry({
  regExe, ownPaths = [], execFile = defaultExecFile, concurrency = 8,
} = {}) {
  if (!regExe) throw new Error('reg.exe path is required');
  const rootOutput = await queryRegistry(execFile, regExe, ['query', NOTIFY_ICON_ROOT]);
  const keys = parseNotifyIconSubkeys(rootOutput);
  const ownKeys = [];
  let next = 0;
  async function inspectNext() {
    while (next < keys.length) {
      const key = keys[next++];
      const output = await queryRegistry(execFile, regExe, ['query', key]);
      if (isOwnTrayIconRecord(parseNotifyIconRecord(output), ownPaths)) ownKeys.push(key);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, keys.length) }, inspectNext));
  for (const key of ownKeys) {
    await queryRegistry(execFile, regExe, ['add', key, '/v', 'IsPromoted', '/t', 'REG_DWORD', '/d', '1', '/f']);
  }
  return ownKeys;
}

module.exports = {
  NOTIFY_ICON_ROOT,
  parseNotifyIconSubkeys,
  parseNotifyIconRecord,
  isOwnTrayIconRecord,
  promoteOwnTrayIconInRegistry,
};
