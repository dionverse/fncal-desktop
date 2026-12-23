'use strict';

// Launch Electron from a per-user staged copy of the runtime. Some managed
// workspaces carry a Low Mandatory Label; binaries created there inherit it and
// Windows then rejects their notification-area registration with ERROR_ACCESS_DENIED.
// Newly written files under the user's LocalAppData inherit Medium integrity,
// just like a portable build extracted into a normal user folder.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const projectRoot = path.resolve(__dirname, '..');
const sourceDir = path.dirname(require('electron'));
const electronVersion = JSON.parse(fs.readFileSync(path.join(sourceDir, '..', 'package.json'), 'utf8')).version;
const runtimeRoot = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'FnCal Desktop', 'dev-runtime');
const runtimeDir = path.join(runtimeRoot, `electron-${electronVersion}-${process.arch}`);
const executable = path.join(runtimeDir, 'electron.exe');
const markerPath = path.join(runtimeDir, '.fncal-runtime.json');

function runtimeIsReady() {
  try {
    const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
    const source = fs.statSync(path.join(sourceDir, 'electron.exe'));
    return fs.existsSync(executable)
      && marker.version === electronVersion
      && marker.sourceSize === source.size
      && marker.sourceMtimeMs === source.mtimeMs;
  } catch {
    return false;
  }
}

if (!runtimeIsReady()) {
  fs.mkdirSync(runtimeRoot, { recursive: true });
  fs.rmSync(runtimeDir, { recursive: true, force: true });
  fs.cpSync(sourceDir, runtimeDir, { recursive: true });
  const source = fs.statSync(path.join(sourceDir, 'electron.exe'));
  fs.writeFileSync(markerPath, JSON.stringify({
    version: electronVersion,
    sourceSize: source.size,
    sourceMtimeMs: source.mtimeMs,
  }, null, 2));
}

const childEnv = { ...process.env };
// Some terminals/agent hosts export this to make electron.exe behave like
// plain Node. The real app must start in Electron mode even when launched from
// such an environment (otherwise require('electron') has no app API).
delete childEnv.ELECTRON_RUN_AS_NODE;
const child = spawn(executable, [projectRoot, ...process.argv.slice(2)], {
  cwd: projectRoot,
  env: childEnv,
  stdio: 'inherit',
});
child.on('error', (error) => {
  console.error(`FnCal Desktop 开发运行时启动失败: ${error.message}`);
  process.exitCode = 1;
});
child.on('exit', (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0);
});
