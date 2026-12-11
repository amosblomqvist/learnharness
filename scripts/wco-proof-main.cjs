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
const phase = process.env.LH_WCO_PHASE;
assert.ok(['matrix', 'open', 'hide', 'close', 'read'].includes(phase));
assert.ok(profile && output && path.dirname(profile) === process.env.TMPDIR && process.env.LH_DATA_DIR === path.join(profile, 'data') && process.env.LH_IGNORE_ENV_KEYS === '1');
const data = process.env.LH_DATA_DIR;
assert.equal(fs.readFileSync(process.env.LH_AUTH_FILE, 'utf8'), '{}');
app.setPath('home', path.dirname(profile));
app.setPath('userData', profile);
app.setPath('sessionData', profile);
app.setPath('appData', path.dirname(profile));
app.setPath('logs', path.dirname(profile));
app.setPath('crashDumps', path.dirname(profile));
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
function seed() {
  fs.mkdirSync(path.join(data, 'plugins/ui-showcase'), { recursive: true });
  fs.cpSync(path.join(root, 'plugins/ui-showcase/dist'), path.join(data, 'plugins/ui-showcase/dist'), { recursive: true });
  // The integrated Showcase Reader is a singleton. Use distinct real host
  // mounts from a scratch-only plugin for the existing multi-tab matrix.
  const fixture = path.join(data, 'plugins/wco-proof/dist');
  fs.mkdirSync(fixture, { recursive: true });
  fs.writeFileSync(path.join(fixture, 'manifest.json'), JSON.stringify({ apiVersion: 1, id: 'wco-proof', name: 'WCO proof', version: '0.1.0', minAppVersion: '0.4.1', main: 'main.js' }));
  fs.writeFileSync(path.join(fixture, 'main.js'), `export function activate(ctx) {
  let n = 0;
  ctx.registerAction({id:'panel',name:'Temporary reference panel for the desktop proof',run(context){
    const title = 'Proof reference ' + ++n;
    ctx.ui.openSidePanel({title,content(container){container.textContent=title}}, {signal:ctx.signal, target:context.surfaceTarget});
  }});
  ctx.placeAction({id:'session-panel',actionId:'panel',location:'top-bar',sessions:['teaching']});
  ctx.placeAction({id:'graph-panel',actionId:'panel',location:'graph'});
  ctx.registerAction({id:'cover',name:'WCO proof cover',run(){ctx.ui.openSurface({title:'WCO proof cover',content(container){container.textContent='Synthetic page cover'}},{signal:ctx.signal})}});
  ctx.placeAction({id:'cover',actionId:'cover',location:'graph'});
}`);
  fs.writeFileSync(path.join(data, 'plugins-state.json'), JSON.stringify({ version: 1, enabled: { 'ui-showcase': true, 'wco-proof': true }, communityEnabled: true }));
  fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ version: 1, graph: { rendering: true }, general: { autoUpdate: false } }));
  fs.mkdirSync(path.join(data, 'chats'));
  const at = '2026-11-01T00:00:00.000Z';
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  const tree = { nodes: [{ id: 'a', title: 'Alpha' }, { id: 'b', title: 'Beta' }], edges: [{ from: 'a', to: 'b' }], version: 1 };
  for (const suffix of ['restart', 'calculator', ...[1, 1.5, 2].flatMap(zoom => ['compact', 'multi'].map(size => `${zoom}-${size}`))]) {
    const id = 'chat_panel_teach_plan_' + suffix.replace('.', '_');
    fs.writeFileSync(path.join(data, 'chats', id + '.json'), JSON.stringify({ version: 1, id, title: 'Synthetic lesson with plan', kind: 'teach', createdAt: at, updatedAt: at, tree, messages: [
      { id: 'u', role: 'user', content: 'Synthetic lesson', timestamp: 1 },
      { id: 'm_plan', role: 'assistant', api: 'openai-completions', provider: 'custom', model: 'synthetic', usage, content: [{ type: 'toolCall', id: 'call_plan', name: 'plan_init', arguments: { tree } }], stopReason: 'toolUse', timestamp: 1 },
      { id: 'r_plan', role: 'toolResult', toolCallId: 'call_plan', toolName: 'plan_init', content: [{ type: 'text', text: 'ok' }], details: { ok: true, tree }, isError: false, timestamp: 1 },
      { id: 'a', role: 'assistant', api: 'openai-completions', provider: 'custom', model: 'synthetic', usage, content: [{ type: 'text', text: 'Synthetic explanation.' }], stopReason: 'stop', timestamp: 2 },
    ] }));
  }
}
if (phase === 'matrix' || phase === 'open') seed();
require('../electron/main.cjs');
assert.equal(app.getPath('userData'), profile, 'Real main changed the scratch userData path');

const fontMode = process.env.LH_WCO_FONT_MODE;
assert.ok(['offline-arial-mock', 'release-google-fonts'].includes(fontMode), 'Expected proof build font mode');
const result = { platform: process.platform, electron: process.versions.electron, packaged: app.isPackaged, fonts: fontMode, fontLimitation: fontMode === 'offline-arial-mock' ? 'Font-dependent sizes are not release-font evidence' : null, blocked, cases: [], failures: [] };
const save = () => fs.writeFileSync(path.join(output, 'results.json'), JSON.stringify(result, null, 2));
if (phase === 'matrix') save();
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
const temporary = '[aria-label="Temporary reference panel for the desktop proof"]';
const moreActions = '[data-testid="plugin-top-bar-actions"] button[aria-label="More plugin actions"]';
const calculator = '[data-plugin-top-bar-item="ui-showcase/calculator"] button';
const calcPopup = '[data-testid="plugin-popover"][aria-label="Showcase calculator"]';
const mixedMore = '[data-testid="plugin-top-bar-popover"]';
const coverClose = '[data-page-surface-frame][aria-label="WCO proof cover"] [data-page-surface-corner-close]';
const sessionRoute = suffix => `/chat/chat_panel_teach_plan_${suffix.replace('.', '_')}`;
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
async function openAction(win, selector) {
  // The action can move into overflow during the same resize/hydration.
  await until(() => evaluate(win, (s, more) => {
    const find = selector => [...document.querySelectorAll(selector)].find(e => e.getClientRects().length && !e.closest('[hidden]'));
    const button = find(s);
    if (button) { button.click(); return true; }
    const overflow = find(more);
    if (overflow && overflow.getAttribute('aria-expanded') !== 'true') overflow.click();
    return false;
  }, selector, moreActions), `${selector} or action overflow`);
}
const closeSidebar = win => evaluate(win, () => {
  const close = document.querySelector('[aria-label="Close sidebar"]');
  if (close && !close.closest('[inert], [hidden]') && close.getBoundingClientRect().right > 0) close.click();
});
function setZoom(win, zoom) {
  const view = Menu.getApplicationMenu().items.find(item => item.label === 'View').submenu.items;
  view.find(item => item.label === 'Actual Size').click();
  const steps = [1, 1.1, 1.25, 1.5, 1.75, 2].indexOf(zoom);
  for (let index = 0; index < steps; index++) view.find(item => item.label === 'Zoom In').click();
}
function windowGeometry(win) {
  const bounds = win.getBounds(), display = screen.getDisplayMatching(bounds);
  return { bounds, contentBounds: win.getContentBounds(), zoom: win.webContents.getZoomFactor(), display: display.workArea, scaleFactor: display.scaleFactor };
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
  return { ...dom, ...windowGeometry(win), osBounds: nativeBounds };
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
async function events(win, selector) {
  await evaluate(win, selector => {
    window.__wcoProofEvents = [];
    window.__wcoProofTarget = selector;
    if (!window.__wcoProofListening) {
      window.__wcoProofListening = true;
      for (const type of ['pointerdown', 'click']) document.addEventListener(type, event => {
        window.__wcoProofEvents.push({ type, isTrusted: event.isTrusted, target: event.target.closest('button')?.getAttribute('aria-label') ?? event.target.tagName, matchesTarget: !!window.__wcoProofTarget && !!event.target.closest(window.__wcoProofTarget), x: event.clientX, y: event.clientY });
      }, true);
    }
  }, selector ?? null);
}
const readEvents = win => evaluate(win, () => window.__wcoProofEvents);
// Use the runtime Window Controls Overlay API; unlike elementFromPoint it
// knows the bounds of the titlebar's native caption controls.
function assertTarget(s, label) {
  const { rect: r, viewport: { width, height }, wco, hit } = s;
  assert.ok(r.width > 0 && r.height > 0 && r.left >= -0.5 && r.top >= -0.5 && r.right <= width + 0.5 && r.bottom <= height + 0.5, `${label} outside viewport`);
  if (windows || linux) assert.ok(wco.visible && wco.rect.width > 0 && wco.rect.height > 0, `${label}: real WCO unavailable`);
  const title = wco.rect;
  if (wco.visible) assert.ok(r.top >= title.bottom - 0.5 || r.bottom <= title.top + 0.5 || (r.left >= title.left - 0.5 && r.right <= title.right + 0.5), `${label} intersects native caption controls`);
  assert.ok(hit, `${label} center fails renderer hit test`);
}
// Serializable sampler shared by settled inspections and animation frames.
function targetSampler(selector, watchMotion = false) {
  const node = document.querySelector(selector);
  if (!node || !node.getClientRects().length || node.closest('[hidden]')) return null;
  const rect = () => node.getBoundingClientRect().toJSON();
  const panel = document.querySelector('[data-right-panel]');
  const sample = () => {
    const r = rect(), overlay = navigator.windowControlsOverlay;
    return { rect: r, hit: node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)),
      viewport: { width: innerWidth, height: innerHeight }, wco: { visible: overlay?.visible ?? false, rect: overlay?.getTitlebarAreaRect().toJSON() ?? null },
      frame: node.closest('[data-page-surface-frame]')?.getBoundingClientRect().toJSON(),
      motion: panel?.hasAttribute('data-right-panel-motion'), hidden: panel?.hidden, panelWidth: panel?.getBoundingClientRect().width };
  };
  const first = sample();
  if (watchMotion) {
    // Arm before the sole input attempt. Capture every rendered frame until
    // the transition settles, with a bounded timer even if frames stop.
    const start = performance.now(), samples = [first];
    let raf, seen = false;
    window.__wcoProofMotion = new Promise(resolve => {
      const finish = () => { cancelAnimationFrame(raf); clearTimeout(timer); resolve(samples); };
      const timer = setTimeout(finish, 4000);
      function frame() {
        const value = { ...sample(), ms: Math.round(performance.now() - start) };
        samples.push(value);
        seen ||= value.motion;
        if (seen && !value.motion) finish();
        else raf = requestAnimationFrame(frame);
      }
      raf = requestAnimationFrame(frame);
    });
  }
  return first;
}
async function painted(win, selector) {
  return until(async () => {
    const s = await evaluate(win, targetSampler, selector);
    return s?.hit && s;
  }, `Painted target ${selector}`, 7000);
}
async function proofClick(win, selector, target, record) {
  assertTarget(target, selector);
  const snapshot = windowGeometry(win);
  const r = target.rect;
  await events(win, selector);
  const clickResult = record.input = await input(win, snapshot, r.x + r.width / 2, r.y + r.height / 2, windows || linux ? null : selector);
  if (windows || linux) assert.ok(clickResult.real, `Native input unavailable: ${clickResult.unavailable}`);
  clickResult.rendererEvents = await until(async () => {
    const e = await readEvents(win);
    return e.some(event => event.matchesTarget && event.type === 'click') && e;
  }, `Single click delivered to ${selector}`, 2500);
  const clicks = clickResult.rendererEvents.filter(e => e.type === 'click');
  assert.equal(clicks.length, 1, 'Expected one click, without retries');
  assert.ok(clicks[0].matchesTarget && clicks[0].isTrusted === clickResult.real, 'Wrong click target or input trust');
}
function verifyCover(s) {
  assertTarget(s, 'Page-cover corner X');
  const { rect: r, frame: f } = s;
  assert.ok(f && r.left >= f.left - 0.5 && r.top >= f.top - 0.5 && r.right <= f.right + 0.5 && r.bottom <= f.bottom + 0.5, 'Corner X leaves the main-frame cover');
}
async function coverProof(win, record, check) {
  await openAction(win, '[aria-label="WCO proof cover"]');
  const proof = record.cover = { initial: await painted(win, coverClose) };
  await check(() => verifyCover(proof.initial));
  await screenshot(win, `${record.id}-cover-open`, proof.initial);
  for (const [name, selector, hidden] of [['hide', hide, true], ['show', reveal, false]]) {
    const step = proof[name] = { target: await painted(win, selector) };
    const before = await evaluate(win, targetSampler, coverClose, true);
    await proofClick(win, selector, step.target, step);
    step.frames = await evaluate(win, () => window.__wcoProofMotion);
    await check(() => verifyCover(before));
    await check(() => {
      assert.ok(step.frames.some(s => s.motion && s.hidden === hidden), `${name} did not sample real motion`);
      assert.equal(step.frames.at(-1).hidden, hidden, `${name} final visibility`);
      const widths = [step.frames[0].panelWidth, step.frames.at(-1).panelWidth];
      assert.ok(!step.frames.at(-1).motion && step.frames.some(s => s.motion && s.panelWidth > Math.min(...widths) + 1 && s.panelWidth < Math.max(...widths) - 1), `${name} did not sample intermediate split widths`);
      for (const sample of step.frames) verifyCover(sample);
    });
    await screenshot(win, `${record.id}-cover-${name}-settled`, step);
  }
  proof.close = { target: await painted(win, coverClose) };
  await proofClick(win, coverClose, proof.close.target, proof.close);
  await until(async () => !await visible(win, coverClose), 'Corner X dismisses page cover');
}
async function calculatorProof(win, origin, zoom, proof) {
  const area = screen.getPrimaryDisplay().workArea;
  const bounds = { x: area.x + 10, y: area.y + 10, width: Math.min(1440, area.width - 40), height: Math.max(600, Math.min(900, area.height - 40)) };
  for (const mode of ['broad', 'narrow']) {
    setZoom(win, 1);
    win.setBounds(bounds);
    await win.loadURL(origin + (mode === 'broad' ? '/plugins/ui-showcase/gallery' : sessionRoute('calculator')));
    const step = proof[mode] = {};
    if (mode === 'broad') {
      // At high zoom a sidebar can consume the whole broad gallery header
      // on a 1024-DIP work area. Use the ordinary close control as setup.
      await until(() => visible(win, '[data-testid="plugin-top-bar-actions"]'), 'Gallery chrome hydrated');
      await closeSidebar(win);
    } else {
      await openAction(win, action);
      await until(() => visible(win, `${panel}:not([hidden])`), 'Calculator session panel open');
      await click(win, hide);
      await settleMotion(win);
      win.setBounds({ ...bounds, width: 640 });
    }
    setZoom(win, zoom);
    await until(() => win.webContents.getZoomFactor() === zoom, 'Calculator real menu zoom');
    await delay(350);
    step.geometry = windowGeometry(win);
    if (mode === 'narrow') assert.ok(Math.abs(step.geometry.bounds.width - 640) <= 1, 'Calculator narrow frame did not settle at 640 DIP');
    const direct = await visible(win, calculator);
    if (mode === 'broad' && zoom === 1) assert.ok(direct, 'Broad gallery at 1× must exercise the direct Calculator');
    if (mode === 'narrow') assert.ok(!direct, 'Narrow Calculator must move into mixed More');
    // Do not assume the OS work area can make the broad 2× header wide
    // enough for a direct slot. If it overflows, prove that real placement,
    // too—not a hidden clone, resize outside the work area, or skipped zoom.
    step.placement = direct ? 'direct' : 'mixed More';
    if (!direct) {
      // At 2× the real header rail can scroll. Expose More without
      // activating it; the trigger and the shown Calculator each get one
      // physical click below, not a renderer activation or hidden duplicate.
      await until(() => visible(win, moreActions), 'Overflow trigger');
      step.railScroll = await evaluate(win, selector => {
        const button = document.querySelector(selector);
        const rail = button.closest('[data-top-bar-flow]');
        const before = rail?.scrollLeft;
        button.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
        return { before, after: rail?.scrollLeft };
      }, moreActions);
      step.more = { target: await painted(win, moreActions) };
      assert.equal(await visible(win, calculator), false, 'Overflowed Calculator must not retain a direct duplicate');
      await proofClick(win, moreActions, step.more.target, step.more);
      step.mixed = await painted(win, mixedMore);
      assertTarget(step.mixed, 'Mixed More popover');
      if (mode === 'narrow') assert.ok(await evaluate(win, s => !!document.querySelector(`${s} [data-plugin-overflow-actions] button`), mixedMore), 'Narrow mixed More must contain actions and widgets');
    }
    const selector = direct ? calculator : `${mixedMore} ${calculator}`;
    step.trigger = { target: await painted(win, selector) };
    await proofClick(win, selector, step.trigger.target, step.trigger);
    step.popup = await painted(win, calcPopup);
    await screenshot(win, `calculator-${zoom}-${mode}`, step.popup);
    assertTarget(step.popup, 'Calculator popup');
    await until(() => evaluate(win, s => document.querySelector(s)?.contains(document.activeElement), calcPopup), 'Calculator popup takes focus', 2500);
  }
}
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
  await check(() => assert.deepEqual(proof.shown.panel, snapshot.panel, 'Explicit Hide/Show did not restore the exact settled panel state'));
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
  await openAction(win, action);
  await until(() => visible(win, `${panel}:not([hidden])`), 'Panel open at broad frame');
  await until(async () => await tabCount(win) === 1, 'Single entry tab mounted');
  if (multiple) {
    // Five actual mounts exercise the More overflow. The session also has
    // a native docked side question selected so its unpin control is measured.
    const showcaseCount = record.page === 'session' ? multiCount - 1 : multiCount;
    for (let n = 2; n <= showcaseCount; n++) {
      await openAction(win, temporary);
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
    if (record.id === 'home-zoom-1-compact') await coverProof(win, record, check);
  }
}
const firstWindow = () => until(() => BrowserWindow.getAllWindows().find(w => w.isVisible() && /^http:\/\/127\.0\.0\.1:/.test(w.webContents.getURL())), 'Real desktop window boot', 60_000);
const readerTab = '[data-right-panel-tab][title="Showcase reader"]';
const readerClose = `[data-right-panel-tab-slot]:has(> ${readerTab}[aria-selected="true"]) > [aria-label="Close Showcase reader"]`;
async function selectReaderForReorder(win) {
  // Use the ordinary host controls: an inactive tab can be in More when
  // the native WCO takes room from the strip. Never click its hidden X.
  const via = await until(() => evaluate(win, selector => {
    const hit = node => {
      if (!node || node.closest('[hidden], [inert]')) return false;
      const r = node.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    };
    const tab = document.querySelector(selector);
    if (hit(tab)) { tab.click(); return 'visible-tab'; }
    const more = tab?.closest('[data-right-panel]')?.querySelector('[data-right-panel-more]');
    if (tab?.closest('[data-right-panel-tab-slot][hidden]') && hit(more)) { more.click(); return 'more-menu'; }
    return false;
  }, readerTab), 'Showcase reader tab or its visible More trigger');
  if (via === 'more-menu') {
    const entry = '[data-testid="right-panel-more-menu"] [role="menuitem"][title="Showcase reader"]';
    await painted(win, entry);
    await click(win, entry);
  }
  return via;
}
const restartView = win => evaluate(win, () => {
  const panel = document.querySelector('[data-right-panel]');
  if (!panel) return { order: [] };
  return { order: [...panel.querySelectorAll('[data-right-panel-tab]')].map(tab => tab.textContent),
    selected: panel.querySelector('[data-right-panel-tab][aria-selected="true"]')?.textContent,
    shown: !panel.hidden, width: parseFloat(panel.style.getPropertyValue('--lh-panel-width')),
    nativeMounted: !!panel.querySelector('[data-testid="side-thread-input"]') };
});
async function restartPhase() {
  const win = await firstWindow();
  const origin = new URL(win.webContents.getURL()).origin;
  assert.equal(app.getPath('userData'), profile);
  assert.equal(app.getPath('sessionData'), profile);
  const report = { phase, origin, pid: process.pid, scratchProfile: true, blocked, action: { source: 'Renderer DOM action for immediate-quit timing, not native input' } };
  const area = screen.getPrimaryDisplay().workArea;
  win.setBounds({ x: area.x + 10, y: area.y + 10, width: Math.min(1440, area.width - 40), height: Math.max(600, Math.min(900, area.height - 40)) });
  // A valid but conflicting browser record must not become desktop state.
  const reader = ['plugin', 'ui-showcase', 'reader'];
  const poison = JSON.stringify({ version: 1, views: [{ key: ['session', 'chat_panel_teach_plan_restart'],
    layout: { entries: [{ id: reader }], active: reader, recent: [reader], visible: true, width: 519 } }] });
  const setPoison = () => evaluate(win, value => localStorage.setItem('lh:right-panel-layout', value), poison);
  const checkPoison = async () => assert.equal(await evaluate(win, () => localStorage.getItem('lh:right-panel-layout')), poison);
  await until(() => !win.webContents.isLoadingMainFrame(), 'Initial main navigation settled');
  await setPoison();
  if (phase === 'open') {
    await openAction(win, action);
    await click(win, hide);
    await settleMotion(win);
  } else {
    await until(async () => (await restartView(win)).order.length === 1, 'Hidden Home view restored');
  }
  report.home = await restartView(win);
  assert.deepEqual(report.home.order, ['Showcase reader']);
  assert.equal(report.home.shown, false);
  await checkPoison();
  await win.loadURL(origin + sessionRoute('restart'));
  // Viewport geometry must match across different origins. Close the
  // sidebar through its ordinary control if this origin defaults to open.
  await until(() => visible(win, '[data-testid="plugin-top-bar-actions"]'), 'Session chrome hydrated');
  await closeSidebar(win);
  const resizeSelector = '[aria-label="Resize right panel"]';
  let final;
  if (phase === 'open') {
    await openAction(win, action);
    await click(win, '[data-testid="side-conversation-button"]');
    await click(win, '[aria-label="Dock side conversation"]');
    await until(async () => (await restartView(win)).selected === 'Side question', 'Native Side Question docked');
    report.beforeReorder = await restartView(win);
    assert.deepEqual(report.beforeReorder.order, ['Showcase reader', 'Side question']);
    // Select, close, then reopen the first tab to move it after the native
    // tab. Selection only changes the active tab, not the ordered entries.
    const beforeSelectionBounds = win.getBounds();
    const via = await selectReaderForReorder(win);
    const close = await painted(win, readerClose);
    const selected = await restartView(win);
    assert.ok(selected.shown && selected.selected === 'Showcase reader', 'Reader must be active in the exposed panel before closing');
    assert.deepEqual(selected.order, report.beforeReorder.order, 'Selection must not change tab order');
    assert.deepEqual(win.getBounds(), beforeSelectionBounds, 'Selecting an overflowed tab must not widen the window');
    report.reorder = { via, selected, closeRect: close.rect };
    await click(win, readerClose);
    const remaining = await until(async () => {
      const view = await restartView(win);
      return view.order.length === 1 && view;
    }, 'Reader closed before reordering');
    assert.deepEqual(remaining.order, ['Side question']);
    assert.equal(remaining.selected, 'Side question');
    await settleMotion(win);
    await delay(350);
    const widthBefore = (await restartView(win)).width;
    await evaluate(win, selector => {
      document.querySelector(selector).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    }, resizeSelector);
    report.before = await until(async () => {
      const view = await restartView(win);
      return view.width > widthBefore && view;
    }, 'Nondefault resized panel width');
    assert.ok(report.before.width > 352);
    // Resolve overflow as setup only. The final Reader click is separate.
    if (!await visible(win, action)) await click(win, moreActions);
    await until(() => visible(win, action), 'Reader action ready to reopen');
    final = action;
  } else {
    const order = phase === 'read' ? ['Side question'] : ['Side question', 'Showcase reader'];
    await delay(350); // Allow the ordinary sidebar layout to settle before measuring width.
    report.before = await until(async () => {
      const view = await restartView(win);
      return view.nativeMounted && view.order.length === order.length && view;
    }, 'Desktop restored exact native/registered tab mounts');
    assert.deepEqual(report.before.order, order);
    assert.equal(report.before.selected, order.at(-1));
    assert.equal(report.before.shown, phase !== 'close');
    if (phase === 'hide') final = hide;
    if (phase === 'close') {
      await click(win, reveal);
      await settleMotion(win);
      const revealed = await restartView(win);
      assert.deepEqual(revealed.order, order);
      assert.ok(revealed.shown && revealed.selected === 'Showcase reader', 'Reveal keeps the restored non-first Reader active');
      final = readerClose;
    }
  }
  await checkPoison();
  assert.deepEqual(blocked, [], 'Unexpected blocked renderer request during restart setup');
  if (final) {
    report.action.readyRect = (await painted(win, final)).rect;
    // Last operation: send the DOM action and quit as soon as the action
    // returns. No layout-readiness, write acknowledgement, wait, disk read,
    // shutdown hook, or extra renderer round trip between these statements.
    assert.equal(await evaluate(win, selector => {
      const target = document.querySelector(selector);
      if (!target || target.closest('[hidden]')) return false;
      target.click();
      return true;
    }, final), true, `Final ${phase} action not dispatched`);
  }
  app.quit();
  report.action.selector = final ?? null;
  fs.writeFileSync(path.join(output, `restart-${phase}.json`), JSON.stringify(report, null, 2));
}
async function main() {
  if (windows) {
    nativeHelper = require('./wco-proof-win-client.cjs').startWindowsHelper();
    result.windowsHelper = nativeHelper.diagnostics;
    save();
  }
  const win = await firstWindow();
  const origin = new URL(win.webContents.getURL()).origin;
  await until(() => !win.webContents.isLoadingMainFrame(), 'Initial main navigation settled');
  await until(() => visible(win, action), 'Initial Home hydrated');
  result.initialBounds = win.getBounds();
  result.minimumSize = win.getMinimumSize();
  for (const page of ['session', 'home']) {
    for (const zoom of [1, 1.5, 2]) {
      for (const multiple of [false, true]) {
        const record = { id: `${page}-zoom-${zoom}-${multiple ? 'multi' : 'compact'}`, page, zoom, multiple };
        result.cases.push(record);
        const route = page === 'session' ? sessionRoute(`${zoom}-${multiple ? 'multi' : 'compact'}`) : '/';
        try { await scenario(win, origin, route, zoom, multiple, record); }
        catch (error) { record.failure = error.message; result.failures.push(`${record.id}: ${error.message}`); console.error(record.id, error); }
        save();
      }
    }
  }
  if (!result.cases.some(c => c.cover?.close?.input)) result.failures.push('Did not exercise the page-cover corner X');
  result.calculator = [];
  for (const zoom of [1, 1.5, 2]) {
    const proof = { zoom };
    result.calculator.push(proof);
    try { await calculatorProof(win, origin, zoom, proof); }
    catch (error) { proof.failure = error.message; result.failures.push(`Calculator at ${zoom}×: ${error.message}`); console.error(error); }
    save();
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
  assert.deepEqual(blocked, [], 'Unexpected external, model or microphone request');
  result.nativeRevealAttempts = result.cases.filter(c => c.revealInput?.real).length;
  result.nativeRevealTrustedClicks = result.cases.filter(c => c.revealInput?.real && c.revealInput.rendererEvents?.some(e => e.type === 'click' && e.isTrusted && e.target === 'Show right panel')).length;
  result.rendererOnlyRevealAttempts = result.cases.filter(c => c.revealInput && !c.revealInput.real).length;
  result.revealOutcomes = Object.fromEntries(['opened', 'screen-too-small', 'failed-to-open'].map(state => [state, result.cases.filter(c => c.revealOutcome?.state === state).length]));
  console.log(`Native reveal attempts: ${result.nativeRevealAttempts}, trusted reveal clicks: ${result.nativeRevealTrustedClicks}, renderer-only fallbacks: ${result.rendererOnlyRevealAttempts}`);
  console.log('Reveal outcomes:', result.revealOutcomes);
}
if (phase !== 'matrix') {
  app.whenReady().then(restartPhase).catch(error => { console.error(error); app.exit(1); });
} else app.whenReady().then(main).catch(error => {
  result.failures.push(error.message); console.error(error);
}).finally(async () => {
  try { await nativeHelper?.close(); }
  catch (error) { result.failures.push(`Native helper cleanup: ${error.message}`); }
  result.finished = true;
  save();
  console.log('Desktop proof results:', result.failures.length ? result.failures : 'all assertions passed');
  app.quit(); // actual main's before-quit server cleanup runs
});
