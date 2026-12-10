// Temporary branch-only desktop proof driver. No real profile or provider keys.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const [phase, destination] = process.argv.slice(2);
// CI uses the real release fonts. The offline mock is explicit local opt-in,
// read before clearing the environment; the workflow never sets this flag.
const offlineFonts = process.env.LH_WCO_OFFLINE_FONTS === '1';
const fontModeFile = path.join(root, '.next/wco-proof-font-mode.json');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-wco-'));
const profile = path.join(scratch, 'profile');
const data = path.join(profile, 'data');
const auth = path.join(profile, 'auth.json');
fs.mkdirSync(data, { recursive: true });
fs.writeFileSync(auth, '{}');
// Keep only execution/platform essentials, not the runner's ambient environment.
const allowed = /^(PATH|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|SYSTEMDRIVE|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|DISPLAY|XAUTHORITY|LANG|LC_ALL)$/i;
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.test(key)));
Object.assign(env, {
  HOME: scratch, USERPROFILE: scratch, APPDATA: scratch, LOCALAPPDATA: scratch,
  XDG_CONFIG_HOME: scratch, XDG_CACHE_HOME: scratch, XDG_DATA_HOME: scratch,
  TMP: scratch, TEMP: scratch, TMPDIR: scratch, npm_config_cache: path.join(scratch, 'npm'),
  LH_DATA_DIR: data, LH_AUTH_FILE: auth, LH_IGNORE_ENV_KEYS: '1', NEXT_TELEMETRY_DISABLED: '1',
});
function run(command, args, timeout = 300_000) {
  const result = spawnSync(command, args, { cwd: root, env, timeout, stdio: 'inherit', shell: process.platform === 'win32' && command === 'npm.cmd' });
  assert.ifError(result.error);
  assert.equal(result.status, 0, `${command} ${args.join(' ')} failed: ${result.signal ?? result.status}`);
}
const npm = (...args) => run(process.platform === 'win32' ? 'npm.cmd' : 'npm', args);
let wm, electron, stagedResources;
const stop = async child => {
  if (!child?.pid) return;
  if (process.platform === 'win32') {
    if (child.exitCode === null && child.signalCode === null) {
      spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { env, timeout: 10_000, stdio: 'ignore' });
      if (child.exitCode === null && child.signalCode === null) child.kill();
    }
  } else {
    // Each child owns a separate process group; retire descendants too.
    try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already exited */ }
    await new Promise(resolve => setTimeout(resolve, 500));
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already exited */ }
  }
};
try {
  if (phase === 'install') {
    npm('ci');
    npm('run', 'plugins:setup');
    // Electron 44 lazily downloads the pinned binary on first require.
    run(process.execPath, ['-e', 'console.log(require("electron"))']);
  } else if (phase === 'build') {
    fs.rmSync(fontModeFile, { force: true });
    if (offlineFonts) {
      // Same offline font fixture as smoke-right-panel.mjs; font widths may
      // differ from release. CI instead uses next/font's normal Google fonts.
      const { getFontAxes } = require('next/dist/compiled/@next/font/dist/google/get-font-axes.js');
      const { getGoogleFontsUrl } = require('next/dist/compiled/@next/font/dist/google/get-google-fonts-url.js');
      const fonts = Object.fromEntries(['JetBrains Mono', 'Source Sans 3'].map(family => [getGoogleFontsUrl(family, getFontAxes(family, ['variable'], ['normal']), 'swap'), `@font-face { font-family:'${family}';src:local('Arial');font-weight:100 900; }`]));
      env.NEXT_FONT_GOOGLE_MOCKED_RESPONSES = path.join(scratch, 'fonts.cjs');
      fs.writeFileSync(env.NEXT_FONT_GOOGLE_MOCKED_RESPONSES, `module.exports=${JSON.stringify(fonts)};`);
    }
    npm('run', 'build');
    run(process.execPath, ['scripts/build-server.mjs']);
    npm('--prefix', 'plugins/ui-showcase', 'run', 'build');
    fs.writeFileSync(fontModeFile, JSON.stringify(offlineFonts ? 'offline-arial-mock' : 'release-google-fonts'));
  } else if (phase === 'run') {
    assert.ok(destination, 'Supply an artifact directory');
    const output = path.resolve(destination);
    fs.mkdirSync(output, { recursive: true });
    const standalone = path.join(root, '.next/standalone');
    assert.ok(fs.existsSync(path.join(standalone, 'server.js')), 'Run build first');
    const fontMode = JSON.parse(fs.readFileSync(fontModeFile, 'utf8'));
    assert.ok(['offline-arial-mock', 'release-google-fonts'].includes(fontMode), 'Unknown proof build font mode');
    // Refuse to trigger Electron's lazy downloader during measurement.
    const runtime = path.join(root, 'node_modules/electron');
    const executable = path.join(runtime, 'dist', fs.readFileSync(path.join(runtime, 'path.txt'), 'utf8').trim());
    assert.ok(fs.existsSync(executable), 'Run install first');
    const resources = process.platform === 'darwin' ? path.resolve(path.dirname(executable), '../Resources') : path.join(path.dirname(executable), 'resources');
    const server = path.join(resources, 'server');
    assert.ok(!fs.existsSync(server), 'Refusing to replace an existing Electron server payload');
    fs.mkdirSync(server);
    stagedResources = server;
    fs.symlinkSync(standalone, path.join(server, 'standalone'), process.platform === 'win32' ? 'junction' : 'dir');
    if (process.platform === 'darwin') {
      const guard = path.join(resources, 'server-title-guard.cjs');
      fs.copyFileSync(path.join(root, 'electron/server-title-guard.cjs'), guard, fs.constants.COPYFILE_EXCL);
      env.LH_WCO_STAGED_GUARD = guard;
    }
    if (process.platform === 'linux') {
      assert.ok(env.DISPLAY, 'Run under xvfb-run with a 1920x1080 screen');
      wm = spawn('openbox', [], { env, detached: true, stdio: 'ignore' });
      wm.on('error', error => console.error('Window manager:', error.message));
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    // Real Electron shell, with explicitly staged production server resources.
    // The entry seeds scratch data and requires electron/main.cjs unchanged.
    // Keep a bounded stderr artifact even when Chromium aborts before the
    // test entry executes (e.g. the Linux SUID sandbox launch failure).
    const stderrFile = path.join(output, 'electron-stderr.log');
    let stderrTail = Buffer.alloc(0);
    fs.writeFileSync(stderrFile, stderrTail);
    electron = spawn(executable, [path.join(root, 'scripts/wco-proof-main.cjs'), `--user-data-dir=${profile}`], {
      cwd: root, env: { ...env, LH_WCO_PROFILE: profile, LH_WCO_OUTPUT: output, LH_WCO_FONT_MODE: fontMode }, detached: process.platform !== 'win32', stdio: ['ignore', 'inherit', 'pipe'],
    });
    electron.stderr.on('data', chunk => {
      process.stderr.write(chunk);
      stderrTail = Buffer.concat([stderrTail, chunk]).subarray(-65_536);
      fs.writeFileSync(stderrFile, stderrTail);
    });
    electron.on('error', error => fs.appendFileSync(stderrFile, `\nElectron launch failed: ${error.message}\n`));
    // 12 min hard stop, within the 14 min step and 25 min job; the helper
    // separately bounds startup and each native operation.
    let timer;
    const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Desktop proof exceeded the 12 minute deadline')), 720_000); });
    try {
      const [status, signal] = await Promise.race([once(electron, 'close'), deadline]);
      assert.equal(status, 0, `Desktop proof failed (${signal ?? status}); see artifacts`);
      const report = JSON.parse(fs.readFileSync(path.join(output, 'results.json'), 'utf8'));
      assert.ok(report.finished, 'Desktop proof did not complete');
      assert.deepEqual(report.failures, [], 'Desktop proof assertion failures');
    } finally { clearTimeout(timer); }
  } else throw new Error('Usage: node scripts/wco-proof.mjs install|build|run [artifact directory]');
} finally {
  await stop(electron);
  electron?.stderr?.destroy();
  await stop(wm);
  if (stagedResources) fs.rmSync(stagedResources, { force: true, recursive: true });
  if (env.LH_WCO_STAGED_GUARD) fs.rmSync(env.LH_WCO_STAGED_GUARD, { force: true });
  fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
}
