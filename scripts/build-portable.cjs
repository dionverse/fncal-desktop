'use strict';

// Build a self-contained portable Windows x64 folder without re-downloading Electron.
// The runtime is copied from the locally installed electron package, resources are packed
// into resources/app.asar, and the executable icon/version metadata are updated locally.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createRequire } = require('node:module');
const { execFileSync, spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const distRoot = path.join(root, 'dist');
const outDir = path.join(distRoot, 'FnCal Desktop-win32-x64');
const electronDist = path.join(root, 'node_modules', 'electron', 'dist');
const stageDir = path.join(root, '.artifacts', 'app-stage');
const portableDataBackup = path.join(root, '.artifacts', 'portable-data-backup');
// A normal-integrity install location. Workspace folders on sandboxed drives
// can carry a Low Mandatory Label that Windows inherits into every executable
// and then blocks tray icons / %APPDATA% writes; %LOCALAPPDATA%\Programs does not.
const installDir = process.env.FNCAL_INSTALL_DIR
  ? path.resolve(process.env.FNCAL_INSTALL_DIR)
  : path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Programs', 'FnCal Desktop');
const appDataDir = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'FnCal Desktop');

const packagerRequire = createRequire(require.resolve('@electron/packager'));
const asar = packagerRequire('@electron/asar');
const reseditCjs = packagerRequire('resedit/cjs');

function ensure(condition, message) {
  if (!condition) throw new Error(message);
}

// The development build replaces the unpacked folder in dist/. Older portable
// builds may also keep their data beside the executable, so preserve that
// folder across a rebuild. The ZIP itself never contains user data.
function backupPortableData() {
  const source = path.join(outDir, 'data');
  if (!fs.existsSync(source)) return;
  fs.rmSync(portableDataBackup, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(portableDataBackup), { recursive: true });
  fs.cpSync(source, portableDataBackup, { recursive: true });
  console.log('Preserved existing portable data for the rebuilt folder.');
}

function restorePortableData() {
  // backupPortableData runs in the --build-only worker, while the archive is
  // created and the data restored by the parent process. The backup on disk
  // is the hand-off between them; an in-memory flag in the parent would stay
  // false and silently leave the user's portable data stranded in .artifacts.
  if (!fs.existsSync(portableDataBackup)) return;
  const target = path.join(outDir, 'data');
  fs.mkdirSync(outDir, { recursive: true });
  fs.rmSync(target, { recursive: true, force: true });
  fs.cpSync(portableDataBackup, target, { recursive: true });
  fs.rmSync(portableDataBackup, { recursive: true, force: true });
}

async function createPortableZip() {
  const zipName = `FnCal-Desktop-${pkg.version}-win32-x64.zip`;
  const zipPath = path.join(distRoot, zipName);
  fs.rmSync(zipPath, { force: true });
  console.log(`Creating portable ZIP ${zipName} (without local user data)...`);
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const quotePs = (value) => `'${String(value).replace(/'/g, "''")}'`;
  const script = [
    'Add-Type -AssemblyName System.IO.Compression.FileSystem',
    `[System.IO.Compression.ZipFile]::CreateFromDirectory(${quotePs(outDir)}, ${quotePs(zipPath)}, [System.IO.Compression.CompressionLevel]::Optimal, $true)`,
  ].join('; ');
  // The freshly written runtime can stay briefly locked by antivirus or the
  // Windows search indexer. Retry the archive instead of leaving a partial ZIP.
  let packed = false;
  let lastError = null;
  // Real-time antivirus scanners can hold the freshly written app.asar for
  // longer than a few seconds, so keep retrying with a longer bounded window.
  for (let attempt = 1; attempt <= 15 && !packed; attempt++) {
    try {
      fs.rmSync(zipPath, { force: true });
      execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: 'inherit' });
      packed = fs.existsSync(zipPath) && fs.statSync(zipPath).size > 0;
    } catch (err) {
      lastError = err;
      if (attempt < 15) {
        console.warn(`ZIP attempt ${attempt} hit a transient file lock; retrying...`);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
      }
    }
  }
  if (!packed) throw lastError || new Error('Portable ZIP could not be packed because a file remained locked.');
  ensure(fs.existsSync(zipPath), 'Portable ZIP was not created.');
  const digest = await new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(zipPath).on('error', reject).on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')));
  });
  fs.writeFileSync(path.join(distRoot, 'SHA256SUMS.txt'), `${digest}  ${zipName}\r\n`, 'utf8');
  console.log(`SHA-256 ${digest}  ${zipName}`);
  return { zipName, zipPath, digest };
}

function buildLauncher(outDir, version) {
  const frameworkRoot = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319');
  const cscPath = path.join(frameworkRoot, 'csc.exe');
  ensure(fs.existsSync(cscPath), 'C# compiler missing. Expected .NET Framework csc.exe.');
  const infoPath = path.join(root, '.artifacts', 'launcher-assembly-info.cs');
  fs.mkdirSync(path.dirname(infoPath), { recursive: true });
  const numeric = String(version).split('.').map((part) => Number.parseInt(part, 10) || 0);
  while (numeric.length < 4) numeric.push(0);
  fs.writeFileSync(infoPath, [
    'using System.Reflection;',
    '[assembly: AssemblyTitle("FnCal Desktop")]',
    '[assembly: AssemblyProduct("FnCal Desktop")]',
    '[assembly: AssemblyCompany("FnCal")]',
    `[assembly: AssemblyFileVersion("${numeric.slice(0, 4).join('.')}")]`,
    `[assembly: AssemblyInformationalVersion("${version}")]`,
    '',
  ].join('\r\n'), 'utf8');
  execFileSync(cscPath, [
    '/nologo',
    '/target:winexe',
    '/platform:x64',
    '/optimize+',
    '/utf8output',
    `/win32icon:${path.join(root, 'assets', 'icon.ico')}`,
    `/win32manifest:${path.join(root, 'launcher', 'app.manifest')}`,
    '/r:System.Windows.Forms.dll',
    `/out:${path.join(outDir, 'FnCal Desktop.exe')}`,
    path.join(root, 'launcher', 'Program.cs'),
    infoPath,
  ], { stdio: 'inherit' });
}

function buildTrayHost(outDir) {
  // The tray helper is a small native WinForms program. It lives beside the
  // launcher so the packaged app never depends on the dev-only build/ folder.
  const frameworkRoot = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319');
  const cscPath = path.join(frameworkRoot, 'csc.exe');
  ensure(fs.existsSync(cscPath), 'C# compiler missing. Expected .NET Framework csc.exe.');
  execFileSync(cscPath, [
    '/nologo',
    '/target:winexe',
    '/platform:anycpu',
    '/optimize+',
    '/utf8output',
    `/win32manifest:${path.join(root, 'tools', 'tray-host.manifest')}`,
    `/resource:${path.join(root, 'assets', 'icon.ico')},FnCalTray.ico`,
    '/r:System.dll',
    '/r:System.Drawing.dll',
    '/r:System.Windows.Forms.dll',
    `/out:${path.join(outDir, 'tray-host.exe')}`,
    path.join(root, 'tools', 'TrayHost.cs'),
  ], { stdio: 'inherit' });
  ensure(fs.existsSync(path.join(outDir, 'tray-host.exe')), 'Tray helper was not built.');
}

async function buildUnpacked() {
  ensure(fs.existsSync(path.join(electronDist, 'electron.exe')), 'Electron runtime missing. Run the Electron install first.');
  backupPortableData();
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.mkdirSync(distRoot, { recursive: true });
  fs.mkdirSync(stageDir, { recursive: true });

  // Only runtime files are packed. No node_modules, tests, debug scripts or artifacts.
  fs.copyFileSync(path.join(root, 'package.json'), path.join(stageDir, 'package.json'));
  fs.cpSync(path.join(root, 'src'), path.join(stageDir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(stageDir, 'assets'), { recursive: true });
  for (const name of ['icon.ico', 'tray.png', 'icon.png']) {
    fs.copyFileSync(path.join(root, 'assets', name), path.join(stageDir, 'assets', name));
  }

  console.log('Copying Electron runtime...');
  fs.cpSync(electronDist, outDir, { recursive: true, dereference: true });

  const exePath = path.join(outDir, 'FnCal Desktop.exe');
  fs.renameSync(path.join(outDir, 'electron.exe'), exePath);
  const resourcesDir = path.join(outDir, 'resources');
  fs.rmSync(path.join(resourcesDir, 'default_app.asar'), { force: true });

  console.log('Packing application into resources/app.asar...');
  await asar.createPackage(stageDir, path.join(resourcesDir, 'app.asar'));
  fs.rmSync(stageDir, { recursive: true, force: true });

  console.log('Updating icon and version metadata...');
  const resedit = await reseditCjs.load();
  const exe = resedit.NtExecutable.from(fs.readFileSync(exePath));
  const res = resedit.NtExecutableResource.from(exe);

  const groups = resedit.Resource.IconGroupEntry.fromEntries(res.entries);
  ensure(groups.length === 1, 'Expected exactly one icon group in the Electron executable.');
  const iconFile = resedit.Data.IconFile.from(fs.readFileSync(path.join(root, 'assets', 'icon.ico')));
  resedit.Resource.IconGroupEntry.replaceIconsForResource(
    res.entries, groups[0].id, groups[0].lang, iconFile.icons.map((icon) => icon.data),
  );

  const versionInfo = resedit.Resource.VersionInfo.fromEntries(res.entries);
  ensure(versionInfo.length === 1, 'Expected exactly one version info block in the Electron executable.');
  const vi = versionInfo[0];
  const langs = vi.getAllLanguagesForStringValues();
  ensure(langs.length >= 1, 'Executable has no version string language block.');
  const [major = 0, minor = 0, patch = 0] = String(pkg.version).split('.').map((part) => Number.parseInt(part, 10) || 0);
  vi.setFileVersion(major, minor, patch, 0);
  vi.setProductVersion(major, minor, patch, 0);
  vi.setStringValues(langs[0], {
    CompanyName: 'FnCal',
    FileDescription: 'FnCal Desktop Calendar Widget',
    FileVersion: pkg.version,
    InternalName: 'FnCalDesktop',
    LegalCopyright: 'MIT License',
    OriginalFilename: 'FnCal Desktop-bin.exe',
    ProductName: 'FnCal Desktop',
    ProductVersion: pkg.version,
  });
  vi.outputToResourceEntries(res.entries);
  res.outputResource(exe);
  fs.writeFileSync(exePath, Buffer.from(exe.generate()));

  // Electron needs --no-sandbox before Chromium initializes on some Windows machines.
  // Keep the Electron binary as the runtime and expose a tiny native GUI launcher under
  // the friendly executable name. Double-clicking it always passes that switch.
  fs.renameSync(exePath, path.join(outDir, 'FnCal Desktop-bin.exe'));
  console.log('Building FnCal Desktop launcher...');
  buildLauncher(outDir, pkg.version);
  console.log('Building native tray helper...');
  buildTrayHost(outDir);

  console.log(`Unpacked portable app ready: ${path.join(outDir, 'FnCal Desktop.exe')}`);
}

function readJsonSafe(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function isConfiguredConfig(raw) {
  return Boolean(raw && typeof raw === 'object'
    && String(raw.serverUrl || '').trim() && String(raw.username || '').trim()
    && (raw.passwordEnc || raw.passwordPlain));
}

function isPlaceholderConfig(raw) {
  if (!raw || typeof raw !== 'object') return true;
  return !String(raw.serverUrl || '').trim() && !String(raw.username || '').trim()
    && !raw.passwordEnc && !raw.passwordPlain;
}

function osCryptKey(file) {
  const state = readJsonSafe(file);
  return state && state.os_crypt && typeof state.os_crypt.encrypted_key === 'string' ? state.os_crypt.encrypted_key : '';
}

function copyProfileFile(from, to) {
  if (fs.existsSync(to)) {
    const backup = `${to}.pre-v${pkg.version}.bak`;
    if (!fs.existsSync(backup)) fs.copyFileSync(to, backup);
  }
  fs.copyFileSync(from, to);
}

// The user's real FnCal account may live in the portable `data` folder while
// %APPDATA%\FnCal Desktop only holds an old empty first-run placeholder.
// Move the configured records up once and keep the placeholder as a backup.
// Electron's safeStorage key lives in the profile's "Local State" file; the
// sealed password only decrypts beside the key file that encrypted it.
function migratePortableDataToAppData(dataDir) {
  if (process.env.FNCAL_SKIP_DATA_MIGRATION === '1') return;
  const sourceConfig = readJsonSafe(path.join(dataDir, 'config.json'));
  if (!isConfiguredConfig(sourceConfig)) {
    console.log('No configured portable data to migrate.');
    return;
  }
  fs.mkdirSync(appDataDir, { recursive: true });
  const targetConfigPath = path.join(appDataDir, 'config.json');
  const targetConfig = fs.existsSync(targetConfigPath) ? readJsonSafe(targetConfigPath) : null;
  const sourceKeyFile = path.join(dataDir, 'Local State');
  const targetKeyFile = path.join(appDataDir, 'Local State');
  if (fs.existsSync(targetConfigPath) && !isPlaceholderConfig(targetConfig)) {
    // A profile that already holds the same sealed account but a foreign key
    // file (for example a run that migrated config.json before Local State was
    // carried over) still cannot decrypt the password. Heal that one case.
    const sameSealedAccount = Boolean(targetConfig && targetConfig.passwordEnc
      && targetConfig.passwordEnc === sourceConfig.passwordEnc
      && String(targetConfig.serverUrl || '') === String(sourceConfig.serverUrl || '')
      && String(targetConfig.username || '') === String(sourceConfig.username || ''));
    const sourceKey = fs.existsSync(sourceKeyFile) ? osCryptKey(sourceKeyFile) : '';
    const targetKey = fs.existsSync(targetKeyFile) ? osCryptKey(targetKeyFile) : '';
    if (sameSealedAccount && sourceKey && sourceKey !== targetKey) {
      copyProfileFile(sourceKeyFile, targetKeyFile);
      console.log('Migrated the Windows credential-store key (Local State) for the existing portable account.');
    } else {
      console.log(`Keeping existing configured profile in ${appDataDir}; portable data left untouched.`);
    }
    return;
  }
  const names = [];
  if (fs.existsSync(sourceKeyFile)) names.push('Local State');
  names.push('config.json', 'cache.json');
  try {
    for (const name of fs.readdirSync(dataDir)) {
      if (/^outbox-[0-9a-f]{8,64}\.json$/i.test(name)) names.push(name);
    }
  } catch { /* unreadable portable data */ }
  let migrated = 0;
  for (const name of names) {
    const from = path.join(dataDir, name);
    const to = path.join(appDataDir, name);
    if (!fs.existsSync(from)) continue;
    copyProfileFile(from, to);
    migrated += 1;
  }
  console.log(`Migrated ${migrated} data file(s) from ${dataDir} to ${appDataDir}.`);
}

function createDesktopShortcut() {
  if (process.env.FNCAL_SKIP_SHORTCUT === '1') return;
  const launcher = path.join(installDir, 'FnCal Desktop.exe');
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const quotePs = (value) => `'${String(value).replace(/'/g, "''")}'`;
  const script = [
    '$desktop = [Environment]::GetFolderPath("Desktop")',
    '$shell = New-Object -ComObject WScript.Shell',
    "$lnk = $shell.CreateShortcut((Join-Path $desktop 'FnCal Desktop.lnk'))",
    `$lnk.TargetPath = ${quotePs(launcher)}`,
    `$lnk.WorkingDirectory = ${quotePs(installDir)}`,
    `$lnk.IconLocation = ${quotePs(`${launcher},0`)}`,
    "$lnk.Description = 'FnCal Desktop 桌面日历与任务小部件'",
    '$lnk.Save()',
  ].join('; ');
  try {
    execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: 'inherit' });
    console.log('Desktop shortcut ready: FnCal Desktop.lnk');
  } catch (err) {
    console.warn('Desktop shortcut could not be created:', err.message);
  }
}

function deployInstalledCopy() {
  if (process.env.FNCAL_SKIP_DEPLOY === '1') {
    console.log('Skipping installed copy (FNCAL_SKIP_DEPLOY=1).');
    return;
  }
  if (!path.isAbsolute(installDir)) throw new Error('Install folder is not an absolute path.');
  const dataDir = path.join(outDir, 'data');
  console.log(`Installing normal-integrity copy to ${installDir}...`);
  fs.mkdirSync(path.dirname(installDir), { recursive: true });
  // The installed copy carries no user data; the app stores it in %APPDATA%.
  fs.rmSync(installDir, { recursive: true, force: true });
  fs.cpSync(outDir, installDir, {
    recursive: true,
    dereference: true,
    filter: (source) => source !== dataDir && !source.startsWith(dataDir + path.sep),
  });
  migratePortableDataToAppData(dataDir);
  createDesktopShortcut();
  try {
    const acl = execFileSync('icacls', [path.join(installDir, 'FnCal Desktop.exe')], { encoding: 'utf8' });
    if (/Low Mandatory Level/i.test(acl)) {
      console.warn('WARNING: the installed executable still carries a Low integrity label; the tray icon may be blocked.');
    } else {
      console.log('Installed executables use normal (Medium) integrity.');
    }
  } catch { /* label check is best-effort */ }
}

async function main() {
  try {
    const worker = spawnSync(process.execPath, [__filename, '--build-only'], { stdio: 'inherit' });
    if (worker.error) throw worker.error;
    if (worker.status !== 0) throw new Error(`Portable build worker failed (exit ${worker.status}).`);
    // Archive from this parent process after the worker that wrote app.asar has
    // exited. This also releases scanners that pin files to the writer process.
    await createPortableZip();
    restorePortableData();
    deployInstalledCopy();
    console.log(`Portable build ready: ${path.join(outDir, 'FnCal Desktop.exe')}`);
    console.log(`Installed launcher ready: ${path.join(installDir, 'FnCal Desktop.exe')}`);
  } catch (err) {
    try { restorePortableData(); } catch (restoreErr) { console.error('Could not restore preserved portable data:', restoreErr.message); }
    throw err;
  }
}

if (process.argv.includes('--build-only')) {
  buildUnpacked().catch((err) => {
    try { restorePortableData(); } catch (restoreErr) { console.error('Could not restore preserved portable data:', restoreErr.message); }
    console.error(err && err.stack ? err.stack : err);
    process.exitCode = 1;
  });
} else {
  main().catch((err) => {
    console.error(err && err.stack ? err.stack : err);
    process.exitCode = 1;
  });
}
