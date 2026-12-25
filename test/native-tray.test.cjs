'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { prepareNativeTrayHelper } = require('../src/main/tray-runtime.cjs');
const {
  parseNotifyIconSubkeys, parseNotifyIconRecord, isOwnTrayIconRecord, promoteOwnTrayIconInRegistry,
} = require('../src/main/tray-promotion.cjs');

test('native tray helper is staged outside a restrictive build directory at Medium integrity', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fncal-tray-runtime-'));
  try {
    const sourceDir = path.join(root, 'source');
    const userDataDir = path.join(root, 'user-data');
    fs.mkdirSync(sourceDir);
    const source = path.join(sourceDir, 'tray-host.exe');
    const first = Buffer.from('fncal-helper-release-one');
    fs.writeFileSync(source, first);

    const staged = prepareNativeTrayHelper(source, { platform: 'win32', integrity: 'medium', userDataDir });
    assert.notEqual(staged, source);
    assert.equal(path.dirname(staged), path.join(userDataDir, 'runtime'));
    assert.deepEqual(fs.readFileSync(staged), first);
    assert.equal(prepareNativeTrayHelper(source, { platform: 'win32', integrity: 'high', userDataDir }), staged);

    const second = Buffer.from('fncal-helper-release-two');
    fs.writeFileSync(source, second);
    const updated = prepareNativeTrayHelper(source, { platform: 'win32', integrity: 'medium', userDataDir });
    assert.notEqual(updated, staged);
    assert.deepEqual(fs.readFileSync(updated), second);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('tray helper staging does not depend on optional integrity detection and leaves non-Windows/missing sources untouched', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fncal-tray-runtime-'));
  try {
    const source = path.join(root, 'tray-host.exe');
    fs.writeFileSync(source, 'helper');
    const data = path.join(root, 'data');
    // Electron 39 has no process.getIntegrityLevel(). Staging must still happen
    // for a real Windows launch so the helper never runs from the Low-labeled
    // build directory.
    const staged = prepareNativeTrayHelper(source, { platform: 'win32', userDataDir: data });
    assert.notEqual(staged, source);
    assert.equal(path.dirname(staged), path.join(data, 'runtime'));
    assert.deepEqual(fs.readFileSync(staged), Buffer.from('helper'));
    assert.equal(prepareNativeTrayHelper(source, { platform: 'linux', integrity: 'medium', userDataDir: path.join(root, 'data') }),
      source);
    assert.equal(prepareNativeTrayHelper(path.join(root, 'missing.exe'), {
      platform: 'win32', integrity: 'medium', userDataDir: path.join(root, 'data'),
    }), path.join(root, 'missing.exe'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('native tray host checks Shell_NotifyIcon results and re-registers after Explorer restarts', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'tools', 'TrayHost.cs'), 'utf8');
  assert.match(source, /Shell_NotifyIconW\(NIM_ADD, ref data\)/);
  assert.match(source, /registration ready=/);
  assert.match(source, /RegisterWindowMessageW\("TaskbarCreated"\)/);
  assert.match(source, /retryTimer = new System\.Windows\.Forms\.Timer/);
  assert.match(source, /taskbar created, re-registering/);
  const packageJson = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  assert.equal(packageJson.scripts.start, 'node scripts/start-dev.cjs');
  const startDev = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'start-dev.cjs'), 'utf8');
  assert.match(startDev, /delete childEnv\.ELECTRON_RUN_AS_NODE/);
});

test('tray promotion enumerates every numeric notification key without relying on recursive output', () => {
  const root = [
    'HKEY_CURRENT_USER\\Control Panel\\NotifyIconSettings',
    '    Version    REG_DWORD    0x3',
    '',
    'HKEY_CURRENT_USER\\Control Panel\\NotifyIconSettings\\7519011332389943256',
    'HKEY_CURRENT_USER\\Control Panel\\NotifyIconSettings\\42',
    'HKEY_CURRENT_USER\\Control Panel\\NotifyIconSettings\\7519011332389943256',
    'HKEY_CURRENT_USER\\Control Panel\\NotifyIconSettings\\NotNumeric',
  ].join('\r\n');
  assert.deepEqual(parseNotifyIconSubkeys(root), [
    'HKCU\\Control Panel\\NotifyIconSettings\\7519011332389943256',
    'HKCU\\Control Panel\\NotifyIconSettings\\42',
  ]);
  const record = parseNotifyIconRecord([
    'HKEY_CURRENT_USER\\Control Panel\\NotifyIconSettings\\7519011332389943256',
    '    UID    REG_DWORD    0x1',
    '    InitialTooltip    REG_SZ    FnCal Desktop',
    '    IconSnapshot    REG_BINARY    89504E470D0A1A0A',
    '    ExecutablePath    REG_SZ    C:\\Users\\demo\\AppData\\Local\\FnCalDesktop\\ui-real\\runtime\\tray-host-5264b4dc6a1c.exe',
  ].join('\r\n'));
  assert.equal(record.tooltip, 'FnCal Desktop');
  const helper = 'C:\\Users\\demo\\AppData\\Local\\FnCalDesktop\\ui-real\\runtime\\tray-host-5264b4dc6a1c.exe';
  assert.equal(isOwnTrayIconRecord(record, [helper]), true);
  assert.equal(isOwnTrayIconRecord({ tooltip: 'FnCal Desktop', executablePath: 'C:\\Tools\\other.exe' }), false);
  assert.equal(isOwnTrayIconRecord({ tooltip: 'Other', executablePath: 'C:\\Tools\\tray-host.exe' }), false);
  assert.equal(isOwnTrayIconRecord(parseNotifyIconRecord('InitialTooltip REG_SZ FnCal Desktop\r\nExecutablePath REG_SZ C:\\Apps\\FnCal Desktop-bin.exe')), true);
});

test('tray promotion finds late keys and marks only FnCal own icons', async () => {
  const root = 'HKCU\\Control Panel\\NotifyIconSettings';
  const calls = [];
  const longRoot = 'HKEY_CURRENT_USER\\Control Panel\\NotifyIconSettings';
  const records = {
    '111': 'InitialTooltip    REG_SZ    Other App\r\nExecutablePath    REG_SZ    C:\\Other\\other.exe',
    '222': 'InitialTooltip    REG_SZ    FnCal Desktop\r\nExecutablePath    REG_SZ    C:\\Apps\\FnCal Desktop-bin.exe',
    '333': 'InitialTooltip    REG_SZ    FnCal Desktop\r\nExecutablePath    REG_SZ    C:\\Users\\demo\\AppData\\Local\\FnCalDesktop\\profile\\runtime\\tray-host-5264b4dc6a1c.exe',
    '444': 'InitialTooltip    REG_SZ    FnCal Desktop\r\nExecutablePath    REG_SZ    C:\\Tools\\other.exe',
  };
  const stdoutFor = (args) => {
    if (args[0] === 'query' && args[1] === root) return [longRoot, ...Object.keys(records).map((id) => `${longRoot}\\${id}`)].join('\r\n');
    const id = args[args.length - 1].split('\\').pop();
    return `${root}\\${id}\r\n${records[id]}`;
  };
  const fakeExec = (exe, args, options, callback) => {
    calls.push(args.join(' '));
    setImmediate(() => callback(null, stdoutFor(args)));
  };
  const helper = 'C:\\Users\\demo\\AppData\\Local\\FnCalDesktop\\profile\\runtime\\tray-host-5264b4dc6a1c.exe';
  const keys = await promoteOwnTrayIconInRegistry({ regExe: 'reg.exe', ownPaths: ['C:\\Apps\\FnCal Desktop-bin.exe', helper], execFile: fakeExec });
  assert.deepEqual(keys.sort(), [`${root}\\222`, `${root}\\333`]);
  const adds = calls.filter((call) => call.startsWith('add ')).sort();
  assert.deepEqual(adds, [
    `add ${root}\\222 /v IsPromoted /t REG_DWORD /d 1 /f`,
    `add ${root}\\333 /v IsPromoted /t REG_DWORD /d 1 /f`,
  ]);
  assert.ok(calls.some((call) => call === `query ${root}\\111`));
  assert.ok(calls.some((call) => call === `query ${root}\\444`));
  assert.ok(!calls.some((call) => call.includes('/s')));
  assert.ok(!calls.some((call) => call.startsWith('add ') && (call.includes('\\111 ') || call.includes('\\444 '))));
});

test('native tray helper staging prefers the normal-integrity LocalAppData runtime and falls back to userData', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fncal-tray-runtime-'));
  try {
    const source = path.join(root, 'tray-host.exe');
    fs.writeFileSync(source, 'helper-bytes');
    const userDataDir = path.join(root, 'user-data');
    const localAppData = path.join(root, 'local-app-data');
    const staged = prepareNativeTrayHelper(source, { platform: 'win32', userDataDir, localAppData });
    assert.equal(path.dirname(staged), path.join(localAppData, 'FnCal Desktop', 'runtime'));
    assert.equal(fs.existsSync(path.join(userDataDir, 'runtime')), false, 'userData is not touched when LocalAppData is writable');
    // When LocalAppData cannot be written (for example a Low-integrity process),
    // staging falls back to the app data directory instead of failing.
    const blocker = path.join(root, 'not-a-directory');
    fs.writeFileSync(blocker, 'x');
    const fallback = prepareNativeTrayHelper(source, { platform: 'win32', userDataDir, localAppData: path.join(blocker, 'blocked') });
    assert.equal(path.dirname(fallback), path.join(userDataDir, 'runtime'));
    assert.deepEqual(fs.readFileSync(fallback), Buffer.from('helper-bytes'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('native tray host reports registration, syncs menu state and accepts settings/refresh commands', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'tools', 'TrayHost.cs'), 'utf8');
  assert.match(source, /Emit\("ready"\)/);
  assert.match(source, /Emit\("error " \+ addError\)/);
  assert.match(source, /Emit\("toggle"\)/);
  assert.match(source, /Emit\("state-request"\)/);
  assert.match(source, /case|command == "state"/);
  assert.match(source, /command == "state"/);
  assert.match(source, /command == "notify"/);
  for (const label of ['隐藏到托盘', '显示小部件', '立即刷新', '连接与设置…', '窗口置顶', '锁定位置', '开机自动启动', '打开 FnCal 网页', '退出 FnCal Desktop']) {
    assert.ok(source.includes(label), `native tray menu must include ${label}`);
  }
  assert.match(source, /NIF_INFO/);
  assert.match(source, /ShowBalloon/);
  assert.match(source, /locked = value == "1"/);
  assert.match(source, /lockItem\.Checked = locked/);
  assert.match(source, /lockItem = AddItem\("锁定位置", \(sender, eventArgs\) => Emit\("lock"\)\)/);
});

test('native tray host declares PerMonitorV2 DPI awareness and scales its context menu per monitor', () => {
  const manifest = fs.readFileSync(path.join(__dirname, '..', 'tools', 'tray-host.manifest'), 'utf8');
  assert.match(manifest, /PerMonitorV2/);
  assert.match(manifest, /<dpiAware[^>]*>true\/pm<\/dpiAware>/);
  const source = fs.readFileSync(path.join(__dirname, '..', 'tools', 'TrayHost.cs'), 'utf8');
  assert.match(source, /GetDpiForMonitor/);
  assert.match(source, /WM_DPICHANGED/);
  assert.match(source, /ResetScaling/);
  assert.match(source, /DpiAwareMenuRenderer/);
  assert.match(source, /OnRenderItemCheck/);
  assert.match(source, /13f \* scale/);
  assert.doesNotMatch(source, /21f \* scale/);
  const build = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'build-portable.cjs'), 'utf8');
  assert.match(build, /tray-host\.manifest/);
});

test('main process only hides the window once the tray icon is really registered', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.cjs'), 'utf8');
  assert.match(main, /function trayReady\(\)/);
  assert.match(main, /trayReady: trayReady\(\)/);
  assert.match(main, /case 'ready':/);
  assert.match(main, /case 'error':/);
  assert.match(main, /case 'toggle': toggleWindowVisibility\(\);/);
  assert.match(main, /case 'settings': openSettingsFromTray\(\);/);
  assert.match(main, /case 'refresh': refreshFromTray\(\);/);
  assert.match(main, /case 'pin': if \(config\) setPinned\(!config\.pinned\);/);
  assert.match(main, /case 'lock': if \(config\) setLocked\(!config\.locked\);/);
  assert.match(main, /case 'startup': if \(config\) setLaunchAtStartup\(!config\.launchAtStartup\);/);
  assert.match(main, /case 'web': openFncalWebFromTray\(\);/);
  assert.match(main, /if \(!ensureTray\(\)\) \{\s*notifyRendererToast/);
  assert.match(main, /localAppData: process\.env\.LOCALAPPDATA/);
  assert.match(main, /sendNativeTrayCommand\(`state visible=/);
});

test('launcher hands Low-integrity launches off to the installed normal-integrity copy', () => {
  const launcher = fs.readFileSync(path.join(__dirname, '..', 'launcher', 'Program.cs'), 'utf8');
  assert.match(launcher, /TokenIntegrityLevel/);
  assert.match(launcher, /SecurityMandatoryMediumRid = 0x2000/);
  assert.match(launcher, /IsLowIntegrity\(\) && TryHandOffToInstalledCopy\(baseDir\)/);
  assert.match(launcher, /explorer\.exe/);
  assert.match(launcher, /LocalApplicationData/);
});

test('portable build installs a normal-integrity copy, migrates portable data and creates a shortcut', () => {
  const build = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'build-portable.cjs'), 'utf8');
  assert.match(build, /Programs', 'FnCal Desktop'\)/);
  assert.match(build, /function deployInstalledCopy\(\)/);
  assert.match(build, /function migratePortableDataToAppData\(dataDir\)/);
  assert.match(build, /function createDesktopShortcut\(\)/);
  assert.match(build, /FnCal Desktop\.lnk/);
  assert.match(build, /source !== dataDir/);
  assert.match(build, /Low Mandatory Level/i);
  // The sealed password decrypts only beside Electron's "Local State" key file.
  assert.match(build, /function osCryptKey\(file\)/);
  assert.match(build, /names\.push\('Local State'\)/);
  assert.match(build, /Migrated the Windows credential-store key \(Local State\)/);
  const storage = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'storage.cjs'), 'utf8');
  assert.match(storage, /legacyConfigured \? \['Local State', 'config\.json', 'cache\.json'\]/);
});

test('tray promotion retries cleanly when no own icon is registered yet', async () => {
  const calls = [];
  const fakeExec = (exe, args, options, callback) => {
    calls.push(args.join(' '));
    setImmediate(() => callback(null, 'HKEY_CURRENT_USER\\Control Panel\\NotifyIconSettings\r\n'));
  };
  const keys = await promoteOwnTrayIconInRegistry({ regExe: 'reg.exe', ownPaths: ['C:\\Apps\\FnCal Desktop.exe'], execFile: fakeExec });
  assert.deepEqual(keys, []);
  assert.deepEqual(calls, ['query HKCU\\Control Panel\\NotifyIconSettings']);
});
