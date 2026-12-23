'use strict';

// Build a per-user Windows installer from the unpacked portable app produced by
// scripts/build-portable.cjs. Requires NSIS 3.x (makensis.exe) on PATH or via
// the MAKENSIS / NSIS_MAKENSIS environment variable.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const distRoot = path.join(root, 'dist');
const appDir = path.join(distRoot, 'FnCal Desktop-win32-x64');
const stageRoot = path.join(root, '.artifacts', 'installer-stage');
const stageDir = path.join(stageRoot, 'FnCal Desktop-win32-x64');
const installerName = `FnCal-Desktop-${pkg.version}-win32-x64-Setup.exe`;
const outFile = path.join(distRoot, installerName);

function findMakensis() {
  const explicit = [process.env.MAKENSIS, process.env.NSIS_MAKENSIS].filter(Boolean);
  for (const candidate of explicit) {
    if (fs.existsSync(candidate)) return candidate;
    throw new Error(`makensis not found at ${candidate}`);
  }
  const nsisDir = process.env.NSIS_DIR;
  if (nsisDir) {
    const candidate = path.join(nsisDir, 'makensis.exe');
    if (fs.existsSync(candidate)) return candidate;
    throw new Error(`makensis not found under NSIS_DIR: ${nsisDir}`);
  }
  try {
    const found = execFileSync('where.exe', ['makensis.exe'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim().split(/\r?\n/)[0];
    if (found && fs.existsSync(found)) return found;
  } catch { /* fall through to common install locations */ }
  const candidates = [
    'C:\\Program Files (x86)\\NSIS\\makensis.exe',
    'C:\\Program Files\\NSIS\\makensis.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'NSIS', 'makensis.exe'),
  ];
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  throw new Error('NSIS 3.x (makensis.exe) not found. Install NSIS or set MAKENSIS to its full path.');
}

function sha256(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(file).on('error', reject).on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')));
  });
}

async function main() {
  if (!fs.existsSync(path.join(appDir, 'FnCal Desktop.exe'))) {
    throw new Error('Unpacked portable app not found. Run "npm run pack" first.');
  }
  const makensis = findMakensis();
  fs.rmSync(stageRoot, { recursive: true, force: true });
  fs.mkdirSync(stageDir, { recursive: true });
  try {
    const dataDir = path.join(appDir, 'data');
    fs.cpSync(appDir, stageDir, {
      recursive: true,
      dereference: true,
      filter: (source) => source !== dataDir
        && !source.startsWith(dataDir + path.sep)
        && !/\.log$/i.test(source),
    });
    const numeric = String(pkg.version).split('.').map((part) => Number.parseInt(part, 10) || 0);
    while (numeric.length < 4) numeric.push(0);
    fs.rmSync(outFile, { force: true });
    console.log(`Building ${installerName} with ${makensis} ...`);
    execFileSync(makensis, [
      '/V2',
      `/DAPP_VERSION=${pkg.version}`,
      `/DAPP_VERSION_4=${numeric.slice(0, 4).join('.')}`,
      `/DSTAGE_DIR=${stageDir}`,
      `/DOUT_FILE=${outFile}`,
      `/DICON_FILE=${path.join(root, 'assets', 'icon.ico')}`,
      path.join(__dirname, 'installer.nsi'),
    ], { stdio: 'inherit' });
    if (!fs.existsSync(outFile) || fs.statSync(outFile).size === 0) {
      throw new Error('Installer was not created.');
    }
    const digest = await sha256(outFile);
    const sumsPath = path.join(distRoot, 'SHA256SUMS.txt');
    const lines = fs.existsSync(sumsPath)
      ? fs.readFileSync(sumsPath, 'utf8').split(/\r?\n/).filter(Boolean)
      : [];
    const kept = lines.filter((line) => !line.endsWith(`  ${installerName}`));
    kept.push(`${digest}  ${installerName}`);
    fs.writeFileSync(sumsPath, `${kept.join('\r\n')}\r\n`, 'utf8');
    const size = fs.statSync(outFile).size;
    console.log(`Installer ready: ${outFile}`);
    console.log(`Size: ${(size / 1024 / 1024).toFixed(1)} MiB (${size} bytes)`);
    console.log(`SHA-256: ${digest}`);
  } finally {
    fs.rmSync(stageRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
