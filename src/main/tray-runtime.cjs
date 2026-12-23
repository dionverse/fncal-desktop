'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// Windows UIPI rejects Shell_NotifyIcon when the helper runs below Explorer's
// integrity level. Files created beneath a Low Mandatory Label directory (for
// example a workspace extracted on a sandboxed drive) inherit that label, so
// staging beside the app is not always enough. Prefer the normal-integrity
// per-user LocalAppData runtime folder first, then fall back to the app's data
// directory. Electron does not expose Node's optional integrity helper, so
// staging must not depend on process.getIntegrityLevel(): a Low-integrity
// launcher cannot write to LocalAppData, fails over to userDataDir, and the
// helper then reports the registration error instead of failing silently.
function runtimeCandidates(helperPath, options) {
  const candidates = [];
  const localAppData = options.localAppData || '';
  if (localAppData) candidates.push(path.join(localAppData, 'FnCal Desktop', 'runtime'));
  if (options.userDataDir) candidates.push(path.join(options.userDataDir, 'runtime'));
  if (!candidates.length) candidates.push(path.dirname(helperPath));
  return [...new Set(candidates.map((dir) => path.resolve(dir)))];
}

function stageHelper(helperPath, bytes, digest, runtimeDir) {
  const stagedPath = path.join(runtimeDir, `tray-host-${digest}.exe`);
  try {
    if (fs.existsSync(stagedPath) && fs.statSync(stagedPath).size === bytes.length) return stagedPath;
  } catch { /* restage below */ }
  fs.mkdirSync(runtimeDir, { recursive: true });
  const temporary = `${stagedPath}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, bytes);
  fs.renameSync(temporary, stagedPath);
  return stagedPath;
}

function prepareNativeTrayHelper(helperPath, options = {}) {
  const platform = options.platform ?? process.platform;
  if (platform !== 'win32') return helperPath;
  let bytes;
  try {
    bytes = fs.readFileSync(helperPath);
  } catch {
    return helperPath;
  }
  const digest = crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 12);
  for (const runtimeDir of runtimeCandidates(helperPath, options)) {
    try {
      return stageHelper(helperPath, bytes, digest, runtimeDir);
    } catch { /* try the next writable staging directory */ }
  }
  return helperPath;
}

module.exports = { prepareNativeTrayHelper };
