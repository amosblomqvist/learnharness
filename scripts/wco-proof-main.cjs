// Electron test entry: seed only the scratch profile, then run the actual
// desktop entry. No BrowserWindow, preload, zoom, or expansion substitutions.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { app, BrowserWindow, Menu, screen, session } = require('electron');
const root = path.resolve(__dirname, '..');
const profile = process.env.LH_WCO_PROFILE;
const output = process.env.LH_WCO_OUTPUT;
assert.ok(profile && output && process.env.LH_DATA_DIR === path.join(profile, 'data') && process.env.LH_IGNORE_ENV_KEYS === '1');
const data = process.env.LH_DATA_DIR;
assert.equal(fs.readFileSync(process.env.LH_AUTH_FILE, 'utf8'), '{}');
app.setPath('home', path.dirname(profile));
app.setPath('userData', profile);
app.setPath('sessionData', profile);
app.setPath('appData', path.dirname(profile));
app.setPath('logs', path.dirname(profile));
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-sync');
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('no-first-run');
// This read-only proof makes no model requests or external renderer requests.
const blocked = [];
app.whenReady().then(() => session.defaultSession.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
  const url = new URL(details.url);
  const loopback = url.protocol === 'http:' && url.hostname === '127.0.0.1';
  const local = ['data:', 'blob:', 'about:'].includes(url.protocol);
  const model = details.method === 'POST' && /\/api\/(chat$|chats\/[^/]+\/side-chats|stt)/.test(url.pathname);
  if ((!loopback && !local) || model) blocked.push({ protocol: url.protocol, host: url.hostname, path: url.pathname, method: details.method });
  callback({ cancel: (!loopback && !local) || model });
}));
fs.mkdirSync(path.join(data, 'plugins/ui-showcase'), { recursive: true });
fs.cpSync(path.join(root, 'plugins/ui-showcase/dist'), path.join(data, 'plugins/ui-showcase/dist'), { recursive: true });
fs.writeFileSync(path.join(data, 'plugins-state.json'), JSON.stringify({ version: 1, enabled: { 'ui-showcase': true }, communityEnabled: true }));
fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ version: 1, graph: { rendering: true }, general: { autoUpdate: false } }));
fs.mkdirSync(path.join(data, 'chats'));
const at = '2026-11-01T00:00:00.000Z';
const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const tree = { nodes: [{ id: 'a', title: 'Alpha' }, { id: 'b', title: 'Beta' }], edges: [{ from: 'a', to: 'b' }], version: 1 };
fs.writeFileSync(path.join(data, 'chats/chat_panel_teach_plan.json'), JSON.stringify({ version: 1, id: 'chat_panel_teach_plan', title: 'Synthetic lesson with plan', kind: 'teach', createdAt: at, updatedAt: at, tree, messages: [
  { id: 'u', role: 'user', content: 'Synthetic lesson', timestamp: 1 },
  { id: 'm_plan', role: 'assistant', api: 'openai-completions', provider: 'custom', model: 'synthetic', usage, content: [{ type: 'toolCall', id: 'call_plan', name: 'plan_init', arguments: { tree } }], stopReason: 'toolUse', timestamp: 1 },
  { id: 'r_plan', role: 'toolResult', toolCallId: 'call_plan', toolName: 'plan_init', content: [{ type: 'text', text: 'ok' }], details: { ok: true, tree }, isError: false, timestamp: 1 },
  { id: 'a', role: 'assistant', api: 'openai-completions', provider: 'custom', model: 'synthetic', usage, content: [{ type: 'text', text: 'Synthetic explanation.' }], stopReason: 'stop', timestamp: 2 },
] }));
require('../electron/main.cjs');

const fontMode = process.env.LH_WCO_FONT_MODE;
assert.ok(['offline-arial-mock', 'release-google-fonts'].includes(fontMode), 'Expected proof build font mode');
const result = { platform: process.platform, electron: process.versions.electron, packaged: app.isPackaged, fonts: fontMode, fontLimitation: fontMode === 'offline-arial-mock' ? 'Font-dependent sizes are not release-font evidence' : null, blocked, cases: [], failures: [] };
const save = () => fs.writeFileSync(path.join(output, 'results.json'), JSON.stringify(result, null, 2));
save();
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, label, timeout = 20_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { const value = await fn(); if (value) return value; await delay(100); }
  assert.fail(`Timed out: ${label}`);
}
function command(exe, args) {
  const run = spawnSync(exe, args, { timeout: 10_000, encoding: 'utf8', windowsHide: true });
  if (run.error || run.status !== 0) throw new Error(`${exe}: ${run.error?.message ?? run.stderr?.trim() ?? run.status}`);
  return run.stdout.trim();
}
const windows = process.platform === 'win32', linux = process.platform === 'linux';
let nativeHelper;
function handle(win) {
  const buffer = win.getNativeWindowHandle();
  return windows ? buffer.readBigUInt64LE().toString() : String(buffer.readUInt32LE());
}
const powershell = (win, mode, args) => nativeHelper.call(handle(win), mode, args);
async function osBounds(win) {
  try {
    if (windows) return await powershell(win, 'inspect');
    if (linux) return { source: 'X11 xdotool getwindowgeometry', raw: command('xdotool', ['getwindowgeometry', '--shell', handle(win)]) };
    return { source: 'Electron getBounds (native DIP; no separate OS helper on local macOS)' };
  } catch (error) { return { unavailable: error.message }; }
}
async function screenshot(win, label, record) {
  const file = path.join(output, `${label}.png`);
  try {
    if (windows) await powershell(win, 'capture', { output: file });
    else if (linux) command('import', ['-window', handle(win), file]);
    else throw new Error('Local macOS does not capture the desktop');
    record.screenshot = { file: path.basename(file), source: windows ? 'Win32 CopyFromScreen' : 'X11 ImageMagick window capture' };
  } catch (error) {
    fs.writeFileSync(file, (await win.webContents.capturePage()).toPNG());
    record.screenshot = { file: path.basename(file), source: 'Electron capturePage (renderer only, not native overlay)', fallbackReason: error.message };
  }
}
const panel = '[data-right-panel]', reveal = '[data-right-panel-reveal]', action = '[aria-label="UI Showcase panel"]';
const evaluate = (win, fn, ...args) => win.webContents.executeJavaScript(`(${fn.toString()})(${args.map(arg => JSON.stringify(arg)).join(',')})`);
const visible = (win, selector) => evaluate(win, s => [...document.querySelectorAll(s)].some(e => e.getClientRects().length && !e.closest('[hidden]')), selector);
const click = (win, selector) => until(() => evaluate(win, s => {
  const button = [...document.querySelectorAll(s)].find(e => e.getClientRects().length && !e.closest('[hidden]'));
  if (!button) return false;
  button.click();
  return true;
}, selector), selector);
async function openShowcase(win) {
  // The action can move into overflow during the same resize/hydration
  // turn. Resolve and click atomically rather than racing a second query.
  await until(() => evaluate(win, s => {
    const find = selector => [...document.querySelectorAll(selector)].find(e => e.getClientRects().length && !e.closest('[hidden]'));
    const button = find(s);
    if (button) { button.click(); return true; }
    const overflow = find('[aria-label="More plugin actions"]');
    if (overflow && overflow.getAttribute('aria-expanded') !== 'true') overflow.click();
    return false;
  }, action), 'Showcase action or action overflow');
}
function setZoom(win, zoom) {
  const view = Menu.getApplicationMenu().items.find(item => item.label === 'View').submenu.items;
  view.find(item => item.label === 'Actual Size').click();
  const steps = [1, 1.1, 1.25, 1.5, 1.75, 2].indexOf(zoom);
  for (let index = 0; index < steps; index++) view.find(item => item.label === 'Zoom In').click();
}
async function measure(win) {
  const nativeBounds = await osBounds(win);
  const dom = await evaluate(win, () => {
    const selector = '[data-right-panel-reveal], [aria-label="Hide right panel"], [data-right-panel-tab], [data-right-panel-tab-close], [data-right-panel-utility] button, [aria-label="Resize right panel"], [data-right-panel] [aria-label^="Close "]';
    const rect = e => e?.getBoundingClientRect().toJSON();
    const control = e => {
      const r = rect(e), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return { label: e.getAttribute('aria-label') ?? e.textContent, tab: e.dataset.rightPanelTab ?? e.dataset.rightPanelTabClose, rect: r, visible: !!e.getClientRects().length && !e.closest('[hidden]'), hit: e.contains(hit), hitLabel: hit?.closest('button')?.getAttribute('aria-label') ?? hit?.tagName };
    };
    // Read the real resolved CSS env values independently of the app's probe.
    const envProbe = document.createElement('div');
    envProbe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;left:env(titlebar-area-x, 0px);top:env(titlebar-area-y, 0px);width:env(titlebar-area-width, 0px);height:env(titlebar-area-height, 0px)';
    document.body.append(envProbe);
    const style = getComputedStyle(envProbe);
    const env = Object.fromEntries(['left', 'top', 'width', 'height'].map(k => [k, parseFloat(style[k])]));
    envProbe.remove();
    const overlay = navigator.windowControlsOverlay;
    const region = document.querySelector('[data-right-panel]');
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    const gutter = document.querySelector('[data-right-panel-wco-probe]')?.getBoundingClientRect().width ?? 0;
    const frameWidth = region?.parentElement.clientWidth;
    const minimumFrame = 320 + Math.max(240, gutter > 0 ? gutter + 11 * rem : 0);
    return { viewport: { width: innerWidth, height: innerHeight, devicePixelRatio, screenX, screenY }, rendererZoom: getComputedStyle(document.documentElement).getPropertyValue('--lh-zoom'), wco: { visible: overlay?.visible ?? false, rect: overlay?.getTitlebarAreaRect().toJSON() ?? null, env, rightGutter: gutter }, frameWidth, minimumFrame, suppressedByGeometry: frameWidth < minimumFrame, panel: { open: !!region && !region.hidden, rect: rect(region), entries: region?.querySelectorAll('[data-right-panel-entry]').length, tabs: region?.querySelectorAll('[data-right-panel-tab]').length }, controls: [...document.querySelectorAll(selector)].map(control) };
  });
  return { ...dom, bounds: win.getBounds(), contentBounds: win.getContentBounds(), osBounds: nativeBounds, zoom: win.webContents.getZoomFactor(), display: screen.getDisplayMatching(win.getBounds()).workArea, scaleFactor: screen.getDisplayMatching(win.getBounds()).scaleFactor };
}
function verifyReveal(snapshot) {
  const control = snapshot.controls.find(c => c.label === 'Show right panel' && c.visible);
  assert.ok(control, 'Reveal control missing');
  assert.ok(control.hit, 'Reveal center does not hit its DOM button');
  assert.ok(control.rect.left >= -0.5 && control.rect.right <= snapshot.viewport.width - snapshot.wco.rightGutter + 0.5, 'Reveal rect overlaps window controls or viewport edge');
  return control.rect;
}
async function verifyPanel(win, snapshot, multiple) {
  assert.ok(snapshot.panel.open, 'Panel is not open');
  assert.equal(snapshot.panel.tabs, multiple ? 2 : 0, 'Unexpected tab layout');
  assert.ok(snapshot.controls.some(c => c.visible && c.label === 'Hide right panel'), 'Missing hide');
  assert.ok(snapshot.controls.some(c => c.visible && c.label === 'Resize right panel'), 'Missing splitter');
  assert.ok(snapshot.controls.some(c => c.visible && c.label?.startsWith('Close ')), 'Missing close');
  // Tablist may deliberately scroll. Record each individual target after it
  // is scrolled into view, not just the nominal offscreen rect.
  snapshot.reachableControls = await evaluate(win, () => {
    const nodes = [...document.querySelectorAll('[data-right-panel]:not([hidden]) [data-right-panel-tab], [data-right-panel]:not([hidden]) [data-right-panel-tab-close], [data-right-panel]:not([hidden]) [aria-label="Hide right panel"], [data-right-panel]:not([hidden]) [data-right-panel-utility] [aria-label^="Close "], [data-right-panel]:not([hidden]) [aria-label="Resize right panel"]')];
    return nodes.map(e => {
      if (e.closest('[role="tablist"]')) e.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const r = e.getBoundingClientRect();
      return { label: e.getAttribute('aria-label') ?? e.textContent, rect: r.toJSON(), hit: e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) };
    });
  });
  for (const c of snapshot.reachableControls) {
    assert.ok(c.rect.width > 0 && c.hit, `${c.label}: center not reachable in open panel`);
    assert.ok(c.rect.left >= 0 && c.rect.right <= snapshot.viewport.width - snapshot.wco.rightGutter + 0.5, `${c.label}: intersects native controls or viewport edge`);
  }
}
function screenPoint(snapshot, x, y) {
  // CSS viewport -> DIP content origin -> actual OS screen coordinate.
  const dip = { x: Math.round(snapshot.contentBounds.x + x * snapshot.zoom), y: Math.round(snapshot.contentBounds.y + y * snapshot.zoom) };
  const point = windows ? screen.dipToScreenPoint(dip) : { x: Math.round(dip.x * snapshot.scaleFactor), y: Math.round(dip.y * snapshot.scaleFactor) };
  return { dip, point };
}
async function input(win, snapshot, x, y, allowFallback, dragTo) {
  const { dip, point } = screenPoint(snapshot, x, y);
  const end = dragTo && screenPoint(snapshot, dragTo.x, dragTo.y).point;
  win.focus();
  try {
    if (windows) return { ...await powershell(win, end ? 'drag' : 'click', { x: point.x, y: point.y, ...(end && { endX: end.x, endY: end.y }) }), dip, css: { x, y }, real: true };
    if (linux) {
      command('xdotool', ['windowactivate', '--sync', handle(win)]);
      assert.equal(command('xdotool', ['getactivewindow']), handle(win), 'Owned window not active');
      command('xdotool', ['mousemove', '--sync', String(point.x), String(point.y)]);
      const pointer = command('xdotool', ['getmouselocation', '--shell']);
      // Openbox may report the enclosing frame rather than the client XID.
      // This is a dedicated Xvfb display; verify position and active client,
      // and retain the actual pointer window ID for diagnosis.
      if (!pointer.split('\n').includes(`X=${point.x}`) || !pointer.split('\n').includes(`Y=${point.y}`)) throw new Error(`Pointer did not reach requested screen position: ${pointer}`);
      if (end) {
        command('xdotool', ['mousedown', '1']);
        try {
          for (let i = 1; i <= 5; i++) {
            await delay(60);
            command('xdotool', ['mousemove', '--sync', String(Math.round(point.x + (end.x - point.x) * i / 5)), String(Math.round(point.y + (end.y - point.y) * i / 5))]);
          }
        } finally { command('xdotool', ['mouseup', '1']); }
      } else command('xdotool', ['click', '1']);
      const finalPointer = end && command('xdotool', ['getmouselocation', '--shell']);
      return { method: end ? 'X11 xdotool mousedown/move/mouseup' : 'X11 xdotool mousemove/click', point, end, dip, css: { x, y }, pointer, finalPointer, real: true };
    }
    throw new Error('No OS input on local macOS');
  } catch (error) {
    if (!allowFallback) return { real: false, unavailable: error.message, point, end, dip, css: { x, y } };
    // A fallback proves renderer behavior only, never native hit delivery.
    const delivered = await evaluate(win, (x, y) => { const e = document.elementFromPoint(x, y)?.closest('[data-right-panel-reveal]'); if (!e) return false; e.click(); return true; }, x, y);
    return { real: false, method: 'DOM click fallback (renderer only)', unavailable: error.message, point, dip, css: { x, y }, delivered };
  }
}
async function events(win) {
  await evaluate(win, () => {
    window.__wcoProofEvents = [];
    if (!window.__wcoProofListening) {
      window.__wcoProofListening = true;
      for (const type of ['pointerdown', 'click']) document.addEventListener(type, event => {
        window.__wcoProofEvents.push({ type, isTrusted: event.isTrusted, target: event.target.closest('button')?.getAttribute('aria-label') ?? event.target.tagName, x: event.clientX, y: event.clientY });
      }, true);
    }
  });
}
const readEvents = win => evaluate(win, () => window.__wcoProofEvents);
async function railDrag(win, snapshot, record, check) {
  // The fixture's plan/action chrome intentionally overflows at zoom 2.
  // Measure the actual native scrollbar track, not a DOM pointer imitation.
  const target = await evaluate(win, () => {
    const rail = document.querySelector('header:has(> [data-right-panel-reveal]:not([hidden])) > [data-top-bar-flow]');
    if (!rail) return { unavailable: 'No overflowing top-bar rail' };
    rail.scrollLeft = 0;
    const rect = rail.getBoundingClientRect();
    const style = getComputedStyle(rail);
    const height = rail.offsetHeight - rail.clientHeight - rail.clientTop - parseFloat(style.borderBottomWidth);
    const metrics = { rect: rect.toJSON(), scrollbarHeight: height, clientWidth: rail.clientWidth, scrollWidth: rail.scrollWidth, scrollLeft: rail.scrollLeft };
    if (rail.scrollWidth <= rail.clientWidth || height <= 0 || rail.clientWidth < 30) return { ...metrics, unavailable: 'No measurable horizontal scrollbar track or overflow' };
    const thumbWidth = rail.clientWidth ** 2 / rail.scrollWidth;
    const x = rect.left + rail.clientLeft + Math.max(4, thumbWidth / 2);
    const y = rect.bottom - parseFloat(style.borderBottomWidth) - height / 2;
    const end = { x: Math.min(rect.right - 4, x + Math.max(15, rail.clientWidth / 3)), y };
    return { ...metrics, start: { x, y }, end };
  });
  const drag = record.railDrag = { target, beforeBounds: win.getBounds() };
  if (target.unavailable) return;
  await screenshot(win, `${record.id}-rail-drag-before`, drag);
  await events(win);
  drag.input = await input(win, snapshot, target.start.x, target.start.y, false, target.end);
  await delay(350);
  drag.afterBounds = win.getBounds();
  drag.rendererEvents = await readEvents(win);
  drag.afterScrollLeft = await evaluate(win, () => document.querySelector('header:has(> [data-right-panel-reveal]:not([hidden])) > [data-top-bar-flow]')?.scrollLeft);
  drag.scrolled = drag.afterScrollLeft > target.scrollLeft;
  drag.after = {};
  await screenshot(win, `${record.id}-rail-drag-after`, drag.after);
  if (drag.input.real) {
    if (windows) await check(() => assert.ok(drag.input.actualEndX === drag.input.endX && drag.input.actualEndY === drag.input.endY, 'Native scrollbar drag did not reach the requested endpoint'));
    if (linux) await check(() => assert.ok(drag.input.finalPointer.split('\n').includes(`X=${drag.input.end.x}`) && drag.input.finalPointer.split('\n').includes(`Y=${drag.input.end.y}`), 'Native scrollbar drag did not reach the requested endpoint'));
    await check(() => assert.deepEqual(drag.afterBounds, drag.beforeBounds, 'Native drag on overflowing rail scrollbar moved the app window'));
    await check(() => assert.ok(drag.scrolled, 'Native rail scrollbar drag did not scroll the overflowing rail'));
  }
  // If the regression moved the window, restore fixture geometry before
  // the independent reveal click; preserve the failed before/after evidence.
  if (JSON.stringify(drag.afterBounds) !== JSON.stringify(drag.beforeBounds)) {
    win.setBounds(drag.beforeBounds);
    await delay(350);
  }
}
async function scenario(win, origin, route, zoom, multiple, record) {
  const area = screen.getPrimaryDisplay().workArea;
  const height = Math.max(600, Math.min(900, area.height - 40));
  setZoom(win, 1);
  win.setBounds({ x: area.x + 10, y: area.y + 10, width: Math.min(1440, area.width - 40), height });
  await win.loadURL(origin + route);
  await openShowcase(win);
  await until(() => visible(win, `${panel}:not([hidden])`), 'Panel open at broad frame');
  if (multiple) {
    await openShowcase(win);
    await until(() => visible(win, '[data-right-panel-tab]'), 'Multiple tabs');
  }
  record.broad = await measure(win);
  setZoom(win, zoom);
  await until(() => Math.abs(win.webContents.getZoomFactor() - zoom) < 0.001, 'Real menu zoom');
  win.setBounds({ x: area.x + 10, y: area.y + 10, width: 640, height });
  await delay(700);
  record.minimum = await measure(win);
  await screenshot(win, `${record.id}-minimum`, record.minimum);
  // Keep collecting native input and screenshots even when a geometry
  // assertion fails. Infrastructure errors still stop this individual case.
  const check = async fn => {
    try { await fn(); }
    catch (error) {
      if (!(error instanceof assert.AssertionError)) throw error;
      (record.assertions ??= []).push(error.message);
      result.failures.push(`${record.id}: ${error.message}`);
      console.error(record.id, error.message);
    }
  };
  await check(() => assert.ok(Math.abs(record.minimum.bounds.width - 640) <= 1, 'Window did not settle at native minimum 640 DIP'));
  await check(() => assert.ok(Math.abs(Number(record.minimum.rendererZoom) - zoom) < 0.001, 'Renderer zoom differs from menu zoom'));
  await check(() => assert.equal(record.minimum.panel.open, !record.minimum.suppressedByGeometry, 'Automatic Q227 suppression differs from measured frame minimum'));
  if (windows || linux) {
    await check(() => assert.ok(record.minimum.wco.visible && record.minimum.wco.rect?.width > 0 && record.minimum.wco.rightGutter > 0, 'Real window-controls overlay unavailable'));
    const { rect, env, rightGutter } = record.minimum.wco;
    if (record.minimum.wco.visible && rect) {
      for (const [css, api] of [['left', 'x'], ['top', 'y'], ['width', 'width'], ['height', 'height']]) {
        await check(() => assert.ok(Math.abs(env[css] - rect[api]) < 2, `CSS env titlebar ${css} disagrees with WCO API`));
      }
      await check(() => assert.ok(Math.abs(rightGutter - (record.minimum.viewport.width - rect.x - rect.width)) < 2, 'App gutter disagrees with real WCO API'));
    }
  }
  if (record.minimum.panel.open) {
    await check(() => verifyPanel(win, record.minimum, multiple));
    await click(win, '[aria-label="Hide right panel"]');
  }
  await until(() => visible(win, reveal), 'Reveal visible while hidden');
  record.beforeReveal = await measure(win);
  if (record.id === 'session-zoom-2-compact') {
    await railDrag(win, record.beforeReveal, record, check);
    record.beforeReveal = await measure(win);
  }
  await screenshot(win, `${record.id}-before-reveal`, record.beforeReveal);
  await check(() => verifyReveal(record.beforeReveal));
  const r = record.beforeReveal.controls.find(c => c.label === 'Show right panel' && c.visible)?.rect;
  assert.ok(r, 'Cannot attempt native input: reveal rect missing');
  await events(win);
  record.revealInput = await input(win, record.beforeReveal, r.x + r.width / 2, r.y + r.height / 2, true);
  await delay(900);
  record.afterReveal = await measure(win);
  record.revealInput.rendererEvents = await readEvents(win);
  await screenshot(win, `${record.id}-after-reveal`, record.afterReveal);
  if (record.revealInput.real) await check(() => assert.ok(record.revealInput.rendererEvents.some(e => e.type === 'click' && e.isTrusted && e.target === 'Show right panel'), 'Native click did not deliver a trusted click to reveal'));
  const after = record.afterReveal;
  const widened = after.bounds.width > record.beforeReveal.bounds.width;
  // Include the remaining real measured CSS deficit at the achieved zoom.
  // The previous Windows run had 881 DIP / frame 587, minimum 587.32:
  // 882 DIP would fit the 1024-DIP work area, so widening alone is a failure.
  const remainingCss = Math.max(0, after.minimumFrame - after.frameWidth);
  const requiredWidthDip = Math.ceil(after.bounds.width + remainingCss * after.zoom);
  const workAreaWidthDip = after.display.width;
  const fitsWorkArea = requiredWidthDip <= workAreaWidthDip;
  record.revealOutcome = { state: after.panel.open ? 'opened' : !fitsWorkArea && remainingCss > 0 ? 'screen-too-small' : 'failed-to-open', widened, remainingCss, requiredWidthDip, workAreaWidthDip, fitsWorkArea };
  if (record.beforeReveal.suppressedByGeometry) await check(() => assert.ok(widened, 'Q227 reveal did not widen suppressed frame'));
  if (record.revealOutcome.state === 'screen-too-small') {
    await check(() => assert.ok(widened && Math.abs(after.bounds.width - workAreaWidthDip) <= 1, 'Screen too small, but reveal did not widen to the available work-area cap'));
  } else {
    await check(() => assert.ok(after.panel.open, `Reveal must open the panel when the work area can fit it (requires ${requiredWidthDip} DIP, available ${workAreaWidthDip} DIP)`));
  }
  if (after.panel.open) await check(() => verifyPanel(win, after, multiple));
}
async function main() {
  if (windows) {
    nativeHelper = require('./wco-proof-win-client.cjs').startWindowsHelper();
    result.windowsHelper = nativeHelper.diagnostics;
    save();
  }
  const win = await until(() => BrowserWindow.getAllWindows().find(w => w.isVisible() && /^http:\/\/127\.0\.0\.1:/.test(w.webContents.getURL())), 'Real desktop window boot', 60_000);
  const origin = new URL(win.webContents.getURL()).origin;
  await until(() => !win.webContents.isLoadingMainFrame(), 'Initial main navigation settled');
  await until(() => visible(win, action), 'Initial Home hydrated');
  result.initialBounds = win.getBounds();
  result.minimumSize = win.getMinimumSize();
  for (const [page, route] of [['session', '/chat/chat_panel_teach_plan'], ['home', '/']]) {
    for (const zoom of [1, 1.5, 2]) {
      for (const multiple of [false, true]) {
        const record = { id: `${page}-zoom-${zoom}-${multiple ? 'multi' : 'compact'}`, page, zoom, multiple };
        result.cases.push(record);
        try { await scenario(win, origin, route, zoom, multiple, record); }
        catch (error) { record.failure = error.message; result.failures.push(`${record.id}: ${error.message}`); console.error(record.id, error); }
        save();
      }
    }
  }
  // Last, since this click may minimize the window. No synthetic fallback
  // and no claim about native delivery unless the OS helper actually runs.
  const before = await measure(win);
  result.overlayEdge = { before };
  await screenshot(win, 'overlay-edge-before', before);
  if (before.wco.visible && before.wco.rect && before.wco.rightGutter > 0) {
    await events(win);
    result.overlayEdge.input = await input(win, before, before.wco.rect.x + before.wco.rect.width + 3, before.wco.rect.y + before.wco.rect.height / 2, false);
    await delay(500);
    result.overlayEdge.minimized = win.isMinimized();
    result.overlayEdge.maximized = win.isMaximized();
    if (win.isMinimized()) win.restore();
    result.overlayEdge.rendererEvents = await readEvents(win);
    result.overlayEdge.noTrustedRendererPointer = result.overlayEdge.input.real && !result.overlayEdge.rendererEvents.some(e => e.type === 'pointerdown' && e.isTrusted);
    result.overlayEdge.after = await measure(win);
    await screenshot(win, 'overlay-edge-after', result.overlayEdge.after);
  } else result.overlayEdge.unavailable = 'No real WCO rectangle on this platform';
  assert.equal(blocked.filter(entry => entry.method === 'POST' && /\/api\/(chat|stt)/.test(entry.path)).length, 0, 'Unexpected attempted model or microphone request');
  result.nativeRevealAttempts = result.cases.filter(c => c.revealInput?.real).length;
  result.nativeRevealTrustedClicks = result.cases.filter(c => c.revealInput?.real && c.revealInput.rendererEvents?.some(e => e.type === 'click' && e.isTrusted && e.target === 'Show right panel')).length;
  result.rendererOnlyRevealAttempts = result.cases.filter(c => c.revealInput && !c.revealInput.real).length;
  result.revealOutcomes = Object.fromEntries(['opened', 'screen-too-small', 'failed-to-open'].map(state => [state, result.cases.filter(c => c.revealOutcome?.state === state).length]));
  console.log(`Native reveal attempts: ${result.nativeRevealAttempts}, trusted reveal clicks: ${result.nativeRevealTrustedClicks}, renderer-only fallbacks: ${result.rendererOnlyRevealAttempts}`);
  console.log('Reveal outcomes:', result.revealOutcomes);
}
app.whenReady().then(main).catch(error => {
  result.failures.push(error.message); console.error(error);
}).finally(async () => {
  try { await nativeHelper?.close(); }
  catch (error) { result.failures.push(`Native helper cleanup: ${error.message}`); }
  result.finished = true;
  save();
  console.log('Desktop proof results:', result.failures.length ? result.failures : 'all assertions passed');
  app.quit(); // actual main's before-quit server cleanup runs
});
