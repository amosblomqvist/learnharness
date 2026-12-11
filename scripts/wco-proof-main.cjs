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
  if (run.error || run.status !== 0) throw new Error(`${exe} ${args.join(' ')}: ${run.error?.message ?? run.stderr?.trim() ?? run.status}`);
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
const panel = '[data-right-panel]', reveal = '[data-right-panel-reveal]', hide = '[aria-label="Hide right panel"]', action = '[aria-label="UI Showcase panel"]';
const multiCount = 5;
const evaluate = (win, fn, ...args) => win.webContents.executeJavaScript(`(${fn.toString()})(${args.map(arg => JSON.stringify(arg)).join(',')})`);
const visible = (win, selector) => evaluate(win, s => [...document.querySelectorAll(s)].some(e => e.getClientRects().length && !e.closest('[hidden]')), selector);
const settleMotion = win => until(() => evaluate(win, () => !document.querySelector('[data-right-panel][data-right-panel-motion], [data-right-panel-reveal][data-right-panel-motion]')), 'Panel motion settled');
const tabCount = win => evaluate(win, () => document.querySelectorAll('[data-right-panel-tab]').length);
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
    const selector = '[data-right-panel-reveal], [data-right-panel-header] button, [aria-label="Resize right panel"]';
    const rect = e => e?.getBoundingClientRect().toJSON();
    const control = e => {
      const r = rect(e), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2), style = getComputedStyle(e);
      return { label: e.getAttribute('aria-label') ?? e.textContent, tab: e.dataset.rightPanelTab ?? e.dataset.rightPanelTabClose, role: e.getAttribute('role'), selected: e.getAttribute('aria-selected') === 'true', header: !!e.closest('[data-right-panel-header]'), rect: r, visible: !!e.getClientRects().length && !e.closest('[hidden]') && style.visibility !== 'hidden' && r.width > 0 && r.height > 0, pointerEvents: style.pointerEvents, opacity: Number(style.opacity), hit: e.contains(hit), hitLabel: hit?.closest('button')?.getAttribute('aria-label') ?? hit?.tagName };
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
    const chromeMinimum = Math.max(0, gutter) + 14 * rem;
    const minimumFrame = 320 + Math.max(240, chromeMinimum);
    return { viewport: { width: innerWidth, height: innerHeight, devicePixelRatio, screenX, screenY }, rendererZoom: getComputedStyle(document.documentElement).getPropertyValue('--lh-zoom'), wco: { visible: overlay?.visible ?? false, rect: overlay?.getTitlebarAreaRect().toJSON() ?? null, env, rightGutter: gutter }, rem, frameWidth, chromeMinimum, minimumFrame, suppressedByGeometry: frameWidth < minimumFrame, panel: { open: !!region && !region.hidden, inert: region?.inert, motion: region?.hasAttribute('data-right-panel-motion'), rect: rect(region), header: rect(region?.querySelector('[data-right-panel-header]')), strip: rect(region?.querySelector('[data-right-panel-tab-strip]')), entries: region?.querySelectorAll('[data-right-panel-entry]').length, tabs: region?.querySelectorAll('[data-right-panel-tab]').length, overflowTabs: [...(region?.querySelectorAll('[data-right-panel-tab-slot][hidden] [data-right-panel-tab]') ?? [])].map(e => ({ id: e.dataset.rightPanelTab, title: e.textContent })), activeTab: region?.querySelector('[data-right-panel-tab][aria-selected="true"]')?.textContent }, controls: [...document.querySelectorAll(selector)].map(control) };
  });
  return { ...dom, bounds: win.getBounds(), contentBounds: win.getContentBounds(), osBounds: nativeBounds, zoom: win.webContents.getZoomFactor(), display: screen.getDisplayMatching(win.getBounds()).workArea, scaleFactor: screen.getDisplayMatching(win.getBounds()).scaleFactor };
}
function overlayLeft(snapshot) {
  // Independent native rectangle is authoritative, not just the app's gutter.
  const { visible, rect } = snapshot.wco;
  return visible && rect ? rect.x + rect.width : snapshot.viewport.width;
}
function verifyClear(snapshot, control) {
  const { rect, label } = control;
  assert.ok(rect.width > 0 && rect.height > 0 && rect.left >= -0.5 && rect.right <= Math.min(overlayLeft(snapshot), snapshot.viewport.width - snapshot.wco.rightGutter) + 0.5, `${label}: rect intersects native controls or viewport edge`);
}
function verifyReveal(snapshot) {
  const control = snapshot.controls.find(c => c.label === 'Show right panel' && c.visible);
  assert.ok(control, 'Reveal control missing');
  assert.ok(control.hit, 'Reveal center does not hit its DOM button');
  verifyClear(snapshot, control);
  return control.rect;
}
async function verifyPanel(win, snapshot, multiple) {
  assert.ok(snapshot.panel.open && !snapshot.panel.motion, 'Panel is not open and settled');
  assert.equal(snapshot.panel.tabs, multiple ? multiCount : 1, 'Unexpected tab layout');
  assert.equal(snapshot.panel.entries, snapshot.panel.tabs, 'Each retained entry has its own tab');
  assert.equal(snapshot.panel.header?.height, 60, 'Native-height header even for a single tab');
  const header = snapshot.controls.filter(c => c.header && c.visible);
  const hideControl = header.find(c => c.label === 'Hide right panel');
  assert.ok(hideControl, 'Missing hide');
  assert.equal(hideControl.rect.width, 36, 'Full-size Hide width');
  assert.equal(hideControl.rect.height, 36, 'Full-size Hide height');
  assert.ok(hideControl.rect.right <= snapshot.panel.strip.left + 0.5, 'Hide must precede tab strip');
  const tabs = header.filter(c => c.role === 'tab');
  assert.equal(tabs.length + snapshot.panel.overflowTabs.length, snapshot.panel.tabs, 'Visible and overflow tabs cover all entries');
  assert.equal(tabs.filter(c => c.selected).length, 1, 'Active tab is always visible');
  for (const tab of snapshot.controls.filter(c => c.role === 'tab')) assert.ok(snapshot.controls.some(c => c.tab === tab.tab && c.label.startsWith('Close ')), `${tab.label}: missing per-tab close`);
  assert.equal(header.some(c => c.label === 'More right panel tabs'), snapshot.panel.overflowTabs.length > 0, 'More appears exactly for overflow');
  assert.equal(header.some(c => c.label === 'Float side conversation'), snapshot.panel.activeTab === 'Side question', 'Native pin belongs to active native tab');
  const splitter = snapshot.controls.find(c => c.visible && c.label === 'Resize right panel');
  assert.ok(splitter?.hit, 'Missing or unreachable splitter');
  verifyClear(snapshot, splitter);
  for (const c of header) {
    verifyClear(snapshot, c);
    assert.ok(c.rect.left >= snapshot.panel.header.left - 0.5 && c.rect.top >= snapshot.panel.header.top - 0.5 && c.rect.bottom <= snapshot.panel.header.bottom + 0.5, `${c.label}: control leaves panel header`);
    const inactiveClose = c.label.startsWith('Close ') && tabs.some(tab => tab.tab === c.tab && !tab.selected);
    if (!inactiveClose || (c.pointerEvents !== 'none' && c.opacity > 0)) assert.ok(c.pointerEvents !== 'none' && c.opacity > 0 && c.hit, `${c.label}: center not reachable in open header`);
  }
  // Inactive X is intentionally pointer-inert until hover/focus. Expose it
  // by focusing its own visible tab (renderer setup, not native input) and
  // measure each exact hit rect. No scrolling/clipping workaround.
  snapshot.reachableControls = await evaluate(win, async () => {
    const oldFocus = document.activeElement;
    const controls = [];
    for (const slot of document.querySelectorAll('[data-right-panel-tab-slot]:not([hidden])')) {
      const tab = slot.querySelector('[data-right-panel-tab]');
      const close = slot.querySelector('[data-right-panel-tab-close]');
      tab.focus({ preventScroll: true });
      await new Promise(resolve => requestAnimationFrame(resolve));
      for (const e of [tab, close]) {
        const r = e.getBoundingClientRect();
        controls.push({ label: e.getAttribute('aria-label') ?? e.textContent, tab: e.dataset.rightPanelTab ?? e.dataset.rightPanelTabClose, rect: r.toJSON(), hit: e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) });
      }
    }
    if (oldFocus?.isConnected) oldFocus.focus({ preventScroll: true });
    return controls;
  });
  for (const c of snapshot.reachableControls) {
    verifyClear(snapshot, c);
    assert.ok(c.hit, `${c.label}: focused tab or close center is not reachable`);
  }
}
function screenPoint(snapshot, x, y) {
  // CSS viewport -> DIP content origin -> actual OS screen coordinate.
  const dip = { x: Math.round(snapshot.contentBounds.x + x * snapshot.zoom), y: Math.round(snapshot.contentBounds.y + y * snapshot.zoom) };
  const point = windows ? screen.dipToScreenPoint(dip) : { x: Math.round(dip.x * snapshot.scaleFactor), y: Math.round(dip.y * snapshot.scaleFactor) };
  return { dip, point };
}
async function input(win, snapshot, x, y, fallbackSelector, dragTo) {
  const { dip, point } = screenPoint(snapshot, x, y);
  const end = dragTo && screenPoint(snapshot, dragTo.x, dragTo.y).point;
  win.focus();
  try {
    if (windows) return { ...await powershell(win, end ? 'drag' : 'click', { x: point.x, y: point.y, ...(end && { endX: end.x, endY: end.y }) }), dip, css: { x, y }, real: true };
    if (linux) {
      // --sync can wait forever for a move when the preceding case already
      // left the cursor at the identical button center. Send once, then
      // verify the actual active window and pointer with bounded polling.
      const active = () => command('xdotool', ['getactivewindow']) === handle(win);
      let alreadyActive = false;
      try { alreadyActive = active(); } catch { /* activation may be needed */ }
      if (!alreadyActive) command('xdotool', ['windowactivate', handle(win)]);
      await until(active, 'Owned X11 window active', 2000);
      const move = async (x, y) => {
        command('xdotool', ['mousemove', String(x), String(y)]);
        return until(() => {
          const pointer = command('xdotool', ['getmouselocation', '--shell']);
          return pointer.split('\n').includes(`X=${x}`) && pointer.split('\n').includes(`Y=${y}`) && pointer;
        }, `X11 pointer reached ${x},${y}`, 2000);
      };
      // Openbox may report the enclosing frame rather than the client XID.
      // This is a dedicated Xvfb display; verify position and active client,
      // and retain the actual pointer window ID for diagnosis.
      const pointer = await move(point.x, point.y);
      if (end) {
        command('xdotool', ['mousedown', '1']);
        try {
          for (let i = 1; i <= 5; i++) {
            await delay(60);
            await move(Math.round(point.x + (end.x - point.x) * i / 5), Math.round(point.y + (end.y - point.y) * i / 5));
          }
        } finally { command('xdotool', ['mouseup', '1']); }
      } else command('xdotool', ['click', '1']);
      const finalPointer = end && command('xdotool', ['getmouselocation', '--shell']);
      return { method: end ? 'X11 xdotool mousedown/move/mouseup' : 'X11 xdotool mousemove/click', point, end, dip, css: { x, y }, pointer, finalPointer, real: true };
    }
    throw new Error('No OS input on local macOS');
  } catch (error) {
    if (!fallbackSelector) return { real: false, unavailable: error.message, point, end, dip, css: { x, y } };
    // A fallback proves renderer behavior only, never native hit delivery.
    const delivered = await evaluate(win, (x, y, selector) => { const e = document.elementFromPoint(x, y)?.closest(selector); if (!e) return false; e.click(); return true; }, x, y, fallbackSelector);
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
  drag.input = await input(win, snapshot, target.start.x, target.start.y, null, target.end);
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
async function explicitHideShow(win, snapshot, record, check) {
  const proof = record.explicitHideShow = { initialBounds: win.getBounds() };
  const hideControl = snapshot.controls.find(c => c.label === 'Hide right panel' && c.visible);
  if (!hideControl) { await check(() => assert.fail('Explicit Hide target missing')); return; }
  await events(win);
  const h = hideControl.rect;
  proof.hideInput = await input(win, snapshot, h.x + h.width / 2, h.y + h.height / 2, hide);
  await delay(350);
  await settleMotion(win);
  proof.hideInput.rendererEvents = await readEvents(win);
  proof.hidden = await measure(win);
  await screenshot(win, `${record.id}-explicit-hide-settled`, proof.hidden);
  if (proof.hideInput.real) await check(() => assert.ok(proof.hideInput.rendererEvents.some(e => e.type === 'click' && e.isTrusted && e.target === 'Hide right panel'), 'Native Hide click not delivered'));
  await check(() => assert.ok(!proof.hidden.panel.open && proof.hidden.panel.inert, 'Explicit Hide did not settle hidden/inert'));
  await check(() => assert.deepEqual(proof.hidden.bounds, proof.initialBounds, 'Explicit Hide altered window size'));
  await check(() => verifyReveal(proof.hidden));
  const show = proof.hidden.controls.find(c => c.label === 'Show right panel' && c.visible)?.rect;
  if (!show) return;
  await events(win);
  proof.showInput = await input(win, proof.hidden, show.x + show.width / 2, show.y + show.height / 2, reveal);
  await delay(350);
  await settleMotion(win);
  proof.showInput.rendererEvents = await readEvents(win);
  proof.shown = await measure(win);
  await screenshot(win, `${record.id}-explicit-show-settled`, proof.shown);
  if (proof.showInput.real) await check(() => assert.ok(proof.showInput.rendererEvents.some(e => e.type === 'click' && e.isTrusted && e.target === 'Show right panel'), 'Native explicit Show click not delivered'));
  await check(() => assert.deepEqual(proof.shown.bounds, proof.initialBounds, 'Explicit Show altered ample window size'));
  await check(() => verifyPanel(win, proof.shown, false));
}
async function scenario(win, origin, route, zoom, multiple, record) {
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
  const area = screen.getPrimaryDisplay().workArea;
  const height = Math.max(600, Math.min(900, area.height - 40));
  setZoom(win, 1);
  win.setBounds({ x: area.x + 10, y: area.y + 10, width: Math.min(1440, area.width - 40), height });
  await win.loadURL(origin + route);
  await openShowcase(win);
  await until(() => visible(win, `${panel}:not([hidden])`), 'Panel open at broad frame');
  await until(async () => await tabCount(win) === 1, 'Single entry tab mounted');
  if (multiple) {
    // Five actual mounts exercise the More overflow. The session also has
    // a native docked side question selected so its unpin control is measured.
    const showcaseCount = record.page === 'session' ? multiCount - 1 : multiCount;
    for (let n = 2; n <= showcaseCount; n++) {
      await openShowcase(win);
      await until(async () => await tabCount(win) === n, `${n} Showcase tabs`);
    }
    if (record.page === 'session') {
      await click(win, '[data-testid="side-conversation-button"]');
      await click(win, '[aria-label="Dock side conversation"]');
      await until(async () => await tabCount(win) === multiCount && await visible(win, '[data-right-panel-native-pin]'), 'Native side question docked and active');
    }
  }
  await settleMotion(win);
  await delay(250);
  record.broad = await measure(win);
  await screenshot(win, `${record.id}-broad-header`, record.broad);
  await check(() => verifyPanel(win, record.broad, multiple));
  if (multiple) await check(() => assert.ok(record.broad.panel.overflowTabs.length > 0, 'Many tabs must exercise More overflow'));
  setZoom(win, zoom);
  await until(() => Math.abs(win.webContents.getZoomFactor() - zoom) < 0.001, 'Real menu zoom');
  win.setBounds({ x: area.x + 10, y: area.y + 10, width: 640, height });
  await delay(700);
  record.minimum = await measure(win);
  await screenshot(win, `${record.id}-minimum`, record.minimum);
  await check(() => assert.ok(Math.abs(record.minimum.bounds.width - 640) <= 1, 'Window did not settle at native minimum 640 DIP'));
  await check(() => assert.ok(Math.abs(Number(record.minimum.rendererZoom) - zoom) < 0.001, 'Renderer zoom differs from menu zoom'));
  await check(() => assert.equal(record.minimum.panel.open, !record.minimum.suppressedByGeometry, 'Automatic Q227 suppression differs from measured frame minimum'));
  if (windows && zoom === 1) await check(() => assert.ok(record.minimum.suppressedByGeometry && !record.minimum.panel.open, 'Windows 640 DIP at zoom 1 must suppress the WCO + 14rem header minimum'));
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
    await click(win, hide);
  }
  await settleMotion(win);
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
  record.revealInput = await input(win, record.beforeReveal, r.x + r.width / 2, r.y + r.height / 2, reveal);
  await delay(900);
  await settleMotion(win);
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
  if (after.panel.open) {
    await check(() => verifyPanel(win, after, multiple));
    if (record.id === 'session-zoom-1-compact') await explicitHideShow(win, after, record, check);
  }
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
    result.overlayEdge.input = await input(win, before, before.wco.rect.x + before.wco.rect.width + 3, before.wco.rect.y + before.wco.rect.height / 2, null);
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
