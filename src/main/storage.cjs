'use strict';

// One-time, non-destructive migration of older local data. The canonical data
// directory is independent of the portable ZIP folder and app version, but old
// builds or manual portable copies may have used another product folder.

const fsDefault = require('node:fs');
const pathDefault = require('node:path');

function isRegularFile(fs, file) {
  try { return fs.statSync(file).isFile(); } catch { return false; }
}

function isDirectory(fs, dir) {
  try { return fs.statSync(dir).isDirectory(); } catch { return false; }
}

function legacyDataNames(execDir) {
  const names = [
    'fncal-desktop-widget',
    'FnCal Desktop Widget',
    'FnCal-Desktop',
    'FnCalDesktop',
  ];
  if (execDir) names.push(pathDefault.join(execDir, 'data'), pathDefault.join(execDir, 'FnCal Desktop data'));
  return names;
}

// Portable ZIPs are commonly extracted beside the previous version (for
// example `FnCal Desktop-win32-x64` next to `FnCal Desktop-win32-x64 (1)`).
// When the new folder starts without its own config, also look in those
// sibling FnCal folders, in addition to the stable per-user data directory.
function discoverPortableLegacyDirs(execDir, fs = fsDefault) {
  const result = [];
  if (!execDir) return result;
  let entries = [];
  const parent = pathDefault.dirname(execDir);
  const ownName = pathDefault.basename(execDir).toLowerCase();
  try {
    entries = fs.readdirSync(parent, { withFileTypes: true });
  } catch { return result; }
  for (const entry of entries) {
    if (!entry || !entry.isDirectory()) continue;
    const name = String(entry.name || '');
    if (name.toLowerCase() === ownName || !/fncal/i.test(name)) continue;
    const dir = pathDefault.join(parent, name);
    result.push(pathDefault.join(dir, 'data'), dir);
    if (result.length >= 40) break;
  }
  return result;
}

function isConfiguredConfig(raw) {
  return Boolean(raw && typeof raw === 'object'
    && String(raw.serverUrl || '').trim() && String(raw.username || '').trim()
    && (raw.passwordEnc || raw.passwordPlain));
}

// A first run with no account yet leaves a schema-only config.json behind.
// Such a placeholder must not block a later, real account from a legacy folder.
function isPlaceholderConfig(raw) {
  if (!raw || typeof raw !== 'object') return true;
  return !String(raw.serverUrl || '').trim() && !String(raw.username || '').trim()
    && !raw.passwordEnc && !raw.passwordPlain;
}

function readJsonFile(fs, file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function migrateLegacyData(options = {}) {
  const fs = options.fs || fsDefault;
  const path = options.path || pathDefault;
  const targetDir = options.targetDir;
  const copied = [];
  if (!targetDir) return { copied, replacedPlaceholder: false };
  try { fs.mkdirSync(targetDir, { recursive: true, mode: 0o700 }); } catch { return { copied, replacedPlaceholder: false }; }
  const targetConfig = path.join(targetDir, 'config.json');
  const hasTargetConfig = isRegularFile(fs, targetConfig);
  let replacePlaceholder = false;
  if (hasTargetConfig) {
    // Never overwrite real current-version data. Only an unconfigured
    // placeholder may be replaced by a configured legacy account.
    if (!isPlaceholderConfig(readJsonFile(fs, targetConfig))) return { copied, replacedPlaceholder: false };
    replacePlaceholder = true;
  }

  const candidates = [];
  const legacyDirs = Array.isArray(options.legacyDirs) ? options.legacyDirs.filter(Boolean) : [];
  for (const rawDir of legacyDirs) {
    let dir = rawDir;
    try { dir = path.resolve(rawDir); } catch { continue; }
    if (!dir || path.resolve(dir) === path.resolve(targetDir) || !isDirectory(fs, dir)) continue;
    candidates.push(dir);
  }
  // Prefer a legacy folder that actually holds a configured account so an
  // unrelated empty profile cannot win the race.
  let ordered = candidates;
  if (replacePlaceholder || !hasTargetConfig) {
    const configured = candidates.filter((dir) => isConfiguredConfig(readJsonFile(fs, path.join(dir, 'config.json'))));
    if (configured.length) ordered = configured;
  }

  for (const dir of ordered) {
    let configCopied = false;
    const sourceConfig = readJsonFile(fs, path.join(dir, 'config.json'));
    const legacyConfigured = isConfiguredConfig(sourceConfig);
    // Electron's safeStorage key lives in "Local State"; a sealed password is
    // only decryptable beside the key material that encrypted it, so an
    // adopted legacy account carries its key file along.
    const files = legacyConfigured ? ['Local State', 'config.json', 'cache.json'] : ['config.json', 'cache.json'];
    try {
      for (const name of fs.readdirSync(dir)) {
        if (/^outbox-[0-9a-f]{8,64}\.json$/i.test(name)) files.push(name);
      }
    } catch { /* unreadable legacy directory */ }
    for (const name of files) {
      const from = path.join(dir, name);
      const to = path.join(targetDir, name);
      if (!isRegularFile(fs, from)) continue;
      const isKeyFile = name === 'Local State' && legacyConfigured;
      if (isRegularFile(fs, to)) {
        if (!replacePlaceholder && !isKeyFile) continue;
        try { fs.copyFileSync(to, `${to}.bak`); } catch { /* keep the original in place */ }
      }
      try {
        if (replacePlaceholder || isKeyFile) fs.copyFileSync(from, to);
        else fs.copyFileSync(from, to, fs.constants ? fs.constants.COPYFILE_EXCL : 1);
        copied.push({ name, from, to });
        if (name === 'config.json') configCopied = true;
      } catch { /* another instance or a protected legacy file */ }
    }
    // The first legacy directory that held a config is the account's data
    // source; do not mix cache/outbox files from unrelated folders.
    if (configCopied) break;
  }
  return { copied, replacedPlaceholder: replacePlaceholder && copied.some((item) => item.name === 'config.json') };
}

module.exports = { migrateLegacyData, legacyDataNames, discoverPortableLegacyDirs, isConfiguredConfig, isPlaceholderConfig };
