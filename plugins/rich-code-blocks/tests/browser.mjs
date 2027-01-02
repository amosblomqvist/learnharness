import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import puppeteer from "puppeteer-core";
import katex from "katex";

const root = fileURLToPath(new URL("../", import.meta.url));
const built = path.resolve(process.env.LH_RICH_FIXTURE_DIST ?? path.join(root, "dist"));
const baseline = process.env.LH_RICH_BASELINE_DIST && path.resolve(process.env.LH_RICH_BASELINE_DIST);
const issue1689Only = process.argv.includes('--issue-1689-only');
if (baseline) assert.ok(issue1689Only && baseline !== built, 'Compare two distinct bundles only in the #1689 fixture.');
const requestedPort = process.env.LH_RICH_FIXTURE_PORT;
const fixturePort = requestedPort === undefined ? 0 : Number(requestedPort);
if (requestedPort !== undefined && (!/^[0-9]{1,5}$/.test(requestedPort) || fixturePort < 1 || fixturePort > 65535)) {
  throw new Error("LH_RICH_FIXTURE_PORT must be a decimal port from 1 through 65535.");
}
// Test-only reference: the same pinned KaTeX version used by the app. None of
// these reference assets are included in the plugin's distributable build.
const katexAssets = path.dirname(fileURLToPath(import.meta.resolve("katex")));
assert.ok(fs.readFileSync(path.join(built, 'licenses/GPL-3.0.txt'), 'utf8').split('\n').length > 600, 'Ship the complete GPL text, not just an upstream MIT file.');
assert.ok(fs.readFileSync(path.join(built, 'licenses/Apache-2.0.txt'), 'utf8').split('\n').length > 190, 'Ship the complete Apache text for ColorBrewer.');
assert.match(fs.readFileSync(path.join(built, 'licenses/PyDvi-NOTICE.txt'), 'utf8'), /Fabrice Salvaire/);
const chrome = process.env.CHROME_PATH ?? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find(file => fs.existsSync(file));
if (!chrome) throw new Error("Set CHROME_PATH to a local Chrome/Chromium executable.");
const evidence = fs.mkdtempSync(path.join(os.tmpdir(), "lh-rich-browser-"));
console.log(`Disposable browser evidence: ${evidence}`);
const helper = await build({ absWorkingDir: root, stdin: { contents: 'export {sanitizeSvg} from "./src/svg.ts"; export {prepareInk} from "./src/appearance.ts";', resolveDir: root }, bundle: true, format: "esm", platform: "browser", write: false });
const html = `<!doctype html><html><head><meta charset="utf-8"><link rel="icon" href="data:,"><link rel="stylesheet" href="./styles.css"><link rel="stylesheet" href="./reference-katex/katex.css"><style>
html{color-scheme:dark;--foreground:#d8dee9;--lh-ink-code:#ff00ff}html.light{color-scheme:light}body{background:#141414;color:var(--foreground);font:16px system-ui;margin:24px}#cards{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}article{min-width:0}h2{font-size:15px}pre{white-space:pre-wrap}html.light body{background:#f7f7f7}
</style></head><body><h1>Rich code blocks — disposable fixture</h1><p id="reference-math">Chat LaTeX size: ${katex.renderToString("N+mg+R+x_1", { output: "html", throwOnError: true })}</p><div id="cards"></div><script type="module">
import {activate} from './main.js';
if (location.pathname === '/') {
 const {sanitizeSvg,prepareInk}=await import('/test-utils.js');
 window.sanitizeSvg=sanitizeSvg;window.prepareInk=prepareInk;
}
const renders=new Map(), mounts=new Map(), notifications=new Set(), reconnects=new Set();
let settings={version:1,revision:0,chemicalStructures:false,musicalNotation:false,technicalDiagrams:false,inkColor:'black'};let registration, ownedCleanup;
window.host={settings, schema:null, renders, mounts, calls:[],
async enable(family,enabled=true){const row=this.schema.rows.find(row=>row.key===family);await row.onChange(enabled)},
setTextColor(color){document.documentElement.style.setProperty('--foreground',color)},
abort(id){const mount=mounts.get(id);mount?.controller.abort();mount?.dispose?.();mounts.delete(id)},
async render(id,language,source,incomplete=false){this.abort(id);document.getElementById(id)?.remove();const card=document.createElement('article');card.id=id;const title=document.createElement('h2');title.textContent=id;const body=document.createElement('div');card.append(title,body);document.querySelector('#cards').append(card);
 const renderer=renders.get(language);if(!renderer){body.textContent=source;return {raw:true}};
 const controller=new AbortController(), mount={controller,language};mounts.set(id,mount);const started=performance.now();
 try{const dispose=await renderer.mount(body,Object.freeze({language,source,meta:'',incomplete,signal:controller.signal}));mount.dispose=dispose;if(controller.signal.aborted){dispose?.();return {aborted:true,ms:performance.now()-started}};
 const svg=body.querySelector('svg');return {ms:performance.now()-started,source:body.querySelector('pre')?.textContent,svg:!!svg,paths:svg?.querySelectorAll('path,line,rect,circle').length,text:svg?.textContent,viewBox:svg?.getAttribute('viewBox'),width:svg?.getBoundingClientRect().width,height:svg?.getBoundingClientRect().height};
 }catch(error){if(controller.signal.aborted)return {aborted:true};const message=document.createElement('p');message.setAttribute('role','alert');message.textContent=error.message;const raw=document.createElement('pre');raw.textContent=source;body.replaceChildren(message,raw);return {error:error.message,source:raw.textContent,ms:performance.now()-started}}},
disable(){ownedCleanup?.();for(const id of mounts.keys())this.abort(id)}
};
ownedCleanup=await activate({signal:new AbortController().signal,cleanup(fn){ownedCleanup=fn},
 registerCodeBlock(renderer){renders.set(renderer.language,renderer);return ()=>{renders.delete(renderer.language);for(const [id,mount] of mounts)if(mount.language===renderer.language)host.abort(id)}},
 registerSettings(schema){host.schema=schema;return {update(next){host.schema=next},dispose(){host.schema=null}}},
 async call(operation,input){host.calls.push(operation);if(operation==='get-settings')return {...settings};if(operation!=='set-family')throw Error('Unknown fixture operation');const {inkColor:_legacyInk,...current}=settings;settings={...current,revision:settings.revision+1,[input.family]:input.enabled};host.settings=settings;for(const listener of notifications)listener({pluginId:'rich-code-blocks',topic:'settings-changed',data:{...settings}});return {...settings}},
 onNotification(fn){notifications.add(fn);return ()=>notifications.delete(fn)},onResync(fn){reconnects.add(fn);return ()=>reconnects.delete(fn)}
});
window.ready=true;
</script></body></html>`;
const requests = [], baselineRequests = [];
const server = http.createServer((req, res) => {
  const pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
  const fromBaseline = baseline && pathname.startsWith('/baseline/');
  const localPath = fromBaseline ? pathname.slice('/baseline'.length) : pathname;
  (fromBaseline ? baselineRequests : requests).push(localPath);
  if (localPath === "/") { res.setHeader("content-type", "text/html"); res.end(html); return; }
  if (!fromBaseline && localPath === "/test-utils.js") { res.setHeader("content-type", "text/javascript"); res.end(helper.outputFiles[0].text); return; }
  const reference = localPath.startsWith('/reference-katex/');
  const directory = reference ? katexAssets : fromBaseline ? baseline : built;
  const assetPath = reference ? localPath.slice('/reference-katex'.length) : localPath;
  const file = path.resolve(directory, "." + assetPath);
  if (!file.startsWith(directory + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
  const mime = { ".js": "text/javascript", ".css": "text/css", ".gz": "application/octet-stream", ".ttf": "font/ttf", ".woff2": "font/woff2", ".woff": "font/woff" };
  res.setHeader("content-type", mime[path.extname(file)] ?? "application/octet-stream");
  res.end(fs.readFileSync(file));
});
await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(fixturePort, "127.0.0.1", resolve);
});
const { address, port } = server.address();
assert.equal(address, "127.0.0.1");
if (fixturePort !== 0) assert.equal(port, fixturePort);
const base = `http://${address}:${port}`;
console.log(`Disposable browser fixture: ${base}`);
const issueSource = String.raw`\usepackage{tikz}
\begin{document}
\begin{tikzpicture}
    \draw[fill=blue!15] (0,0) rectangle (3,1);
    \node at (1.5,0.5) {Process A};
    \node at (1.5,2) {Physical memory};
    \node[text=red] at (1.5,1.4) {Red};
    \draw[->,thick,blue!70!black]
        (1.5,-0.5) -- (1.5,-1.5);
\end{tikzpicture}
\end{document}`;
const darkThemeText = 'rgb(216, 222, 233)';
const explicitRed = 'rgb(255, 0, 0)';
const customLightText = 'rgb(18, 52, 86)';
async function readReportedIssue(page) {
  return page.evaluate(() => {
    const svg = document.getElementById('Issue 1689').querySelector('svg');
    const fill = node => getComputedStyle(node).fill;
    const box = [...svg.querySelectorAll('path')].find(p => fill(p) === 'rgb(217, 217, 255)');
    const labels = [...svg.querySelectorAll('text')];
    const inside = labels.filter(t => ['Pro', 'cess', 'A'].includes(t.textContent));
    const outside = labels.filter(t => ['Ph', 'ysical', 'memory'].includes(t.textContent));
    const red = labels.filter(t => !inside.includes(t) && !outside.includes(t));
    function matrixProof(matrix) {
      return { hasIs2D: 'is2D' in matrix, finite: ['a','b','c','d','e','f'].every(k => Number.isFinite(matrix[k])) };
    }
    const matrix = box.getScreenCTM();
    return {
      inside: inside.map(fill), outside: outside.map(fill),
      red: { text: red.map(t => t.textContent).join(''), fills: red.map(fill) },
      ctm: matrixProof(matrix), inverse: matrixProof(matrix.inverse()),
    };
  });
}
function assertLabels(sample, inside, outside) {
  assert.deepEqual(sample.inside, Array(3).fill(inside));
  assert.deepEqual(sample.outside, Array(3).fill(outside));
  assert.equal(sample.red.text, 'Red');
  assert.ok(sample.red.fills.length && sample.red.fills.every(fill => fill === explicitRed));
}
function assertBundledTex(requestPaths, variant) {
  for (const asset of ['tex-worker.js', 'tex/tex.wasm.gz']) {
    assert.ok(requestPaths.includes(`/assets/${asset}`), `No local ${variant} request for /assets/${asset}`);
  }
}
async function checkBaseline() {
  const context = await browser.createBrowserContext();
  try {
    const page = await context.newPage();
    await page.setViewport({ width: 1200, height: 1000 });
    const errors = [], network = [];
    page.on('pageerror', error => errors.push(String(error)));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    page.on('request', request => network.push(request.url()));
    await page.goto(base + '/baseline/'); await page.waitForFunction(() => window.ready);
    await page.evaluate(() => host.enable('technicalDiagrams'));
    const rendered = await page.evaluate(source => host.render('Issue 1689', 'tikz', source), issueSource);
    assert.ok(rendered.svg, `Baseline TeX render failed: ${JSON.stringify(rendered)}`);
    const dark = await readReportedIssue(page);
    await page.evaluate(() => { host.setTextColor('#123456'); document.documentElement.classList.add('light'); });
    const light = await readReportedIssue(page);
    assert.deepEqual(errors, [], 'A browser or worker error is not the expected old contrast failure.');
    assert.ok(network.every(url => url.startsWith(base + '/') || url.startsWith('data:')));
    assertBundledTex(baselineRequests, 'baseline');
    assert.deepEqual(dark.ctm, { hasIs2D: false, finite: true });
    assert.deepEqual(dark.inverse, dark.ctm);
    assertLabels(dark, darkThemeText, darkThemeText);
    assertLabels(light, customLightText, customLightText);
    console.log(`Issue #1689 baseline reproduced (not an exception): ${JSON.stringify({dark, light})}`);
  } finally { await context.close(); }
}
let browser;
async function runBrowserTests() {
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, pipe: true, userDataDir: path.join(evidence, "profile"), args: ["--no-sandbox"] });
  if (baseline) await checkBaseline();
  const page = await browser.newPage(); await page.setViewport({ width: 1200, height: 1000 });
  const errors = [], network = [], consoleErrors = [];
  page.on("pageerror", error => errors.push(String(error)));
  page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
  page.on("request", request => network.push(request.url()));
  await page.evaluateOnNewDocument(() => {
    window.texPosts = 0;
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      postMessage(data, ...rest) { if (typeof data?.source === 'string') window.texPosts++; return super.postMessage(data, ...rest); }
    };
    const parse = DOMParser.prototype.parseFromString;
    DOMParser.prototype.parseFromString = function(source, type) {
      const document = parse.call(this, source, type);
      if (type === 'image/svg+xml') window.lastSvgParse = { source, error: document.querySelector('parsererror')?.textContent };
      return document;
    };
  });
  await page.goto(base); await page.waitForFunction(() => window.ready);
  assert.equal(await page.evaluate(() => host.renders.size), 0);
  assert.deepEqual(await page.evaluate(() => host.schema.rows.map(row => row.key)), ['chemicalStructures','musicalNotation','technicalDiagrams'], 'The obsolete Ink color setting is absent, including for legacy saved preferences.');
  assert.ok(!requests.some(url => /tex-worker|core.dump|tex.wasm|smiles-drawer|abc_tunebook/.test(url)), "All-off activation must not load render engines.");
  const render = (id, language, source, incomplete = false) => page.evaluate((...args) => host.render(...args), id, language, source, incomplete);
  assert.equal((await render("disabled", "smiles", "CCO")).raw, true);
  for (const family of ["chemicalStructures", "musicalNotation", "technicalDiagrams"]) await page.evaluate(family => host.enable(family), family);
  assert.deepEqual(await page.evaluate(() => [...host.renders.keys()]), ["smiles", "abc", "tikz"]);
  const incomplete = await render("incomplete", "tikz", "\\begin{", true);
  assert.equal(incomplete.source, "\\begin{"); assert.equal(incomplete.svg, false);
  assert.ok(!requests.some(url => /tex-worker|core.dump|tex.wasm/.test(url)), "Incomplete TeX must not start the worker.");
  // Exercise actual TeX output and its live/cached appearance in the app modes.
  const blueSource = String.raw`\begin{document}\begin{tikzpicture}\draw[blue!70!black,->] (0,0)--(2,0) node[above,text=blue!70!black] {Highlight};\draw[red] (0,1)--(2,1);\fill[blue] (0,2) rectangle (1,3);\fill[white] (1,2) rectangle (2,3);\draw (0,0)--(0,3);\end{tikzpicture}\end{document}`;
  const selectedBlue = await render('Blue TikZ', 'tikz', blueSource);
  assert.ok(selectedBlue.svg, JSON.stringify(selectedBlue));
  await page.evaluate(() => { window.blueSvg = document.getElementById('Blue TikZ').querySelector('svg'); });
  const readBlue = (id = 'Blue TikZ') => page.evaluate(id => {
    const svg = document.getElementById(id).querySelector('svg');
    return {
      strokes: [...svg.querySelectorAll('path,line,polyline')].map(node => getComputedStyle(node).stroke),
      labels: [...svg.querySelectorAll('text,tspan')].map(node => getComputedStyle(node).fill),
      paints: [...svg.querySelectorAll('path,rect')].flatMap(node => [getComputedStyle(node).fill, getComputedStyle(node).stroke]),
      sameSvg: window.blueSvg.isConnected, posts: window.texPosts, calls: host.calls.length,
    };
  }, id);
  const darkBlue = 'rgb(130, 186, 255)', originalBlue = 'rgb(0, 0, 179)';
  function assertBlue(paints, expected) {
    assert.ok(paints.strokes.includes(expected), `Highlighted arrow stroke: ${JSON.stringify(paints)}`);
    assert.ok(paints.labels.includes(expected), `Highlighted label fill: ${JSON.stringify(paints)}`);
    for (const color of ['rgb(255, 0, 0)', 'rgb(0, 0, 255)', 'rgb(255, 255, 255)', 'rgb(216, 222, 233)']) {
      assert.ok(paints.paints.includes(color), `Unrelated paint ${color} is unchanged.`);
    }
  }
  const beforeBlue = await readBlue(); assertBlue(beforeBlue, darkBlue);
  await page.evaluate(() => { document.documentElement.classList.add('light'); });
  const lightBlue = await readBlue(); assertBlue(lightBlue, originalBlue);
  assert.ok((await render('Cached Blue TikZ', 'tikz', blueSource)).svg);
  assertBlue(await readBlue('Cached Blue TikZ'), originalBlue);
  await page.evaluate(() => { document.documentElement.classList.remove('light'); });
  const afterBlue = await readBlue(); assertBlue(afterBlue, darkBlue);
  const cachedBlue = await readBlue('Cached Blue TikZ'); assertBlue(cachedBlue, darkBlue);
  for (const paints of [lightBlue, afterBlue, cachedBlue]) {
    assert.equal(paints.posts, beforeBlue.posts, 'Theme switches and cache mounts require no new compilation.');
    assert.equal(paints.calls, beforeBlue.calls, 'Theme switches and cache mounts require no backend requests.');
    assert.ok(paints.sameSvg, 'The original mounted diagram stays connected.');
  }
  const protectedBlue = await page.evaluate(async () => {
    // Ordinary artwork with one visible definition also used as mask ink.
    // Sample actual SVG pixels, including inherited paint through local use.
    const doc = new DOMParser().parseFromString('<svg xmlns="http://www.w3.org/2000/svg" width="50" height="10" viewBox="0 0 50 10"><defs><rect id="blue-box" width="10" height="10" fill="#0000B3"/><mask id="blue-mask"><use href="#blue-box"/><rect x="10" width="10" height="10" fill="#0000b3"/></mask><pattern id="blue-pattern" width="10" height="10" patternUnits="userSpaceOnUse"><rect width="10" height="10" fill="#0000b3"/></pattern></defs><rect width="20" height="10" fill="white" mask="url(#blue-mask)"/><use href="#blue-box" x="20"/><rect x="30" width="10" height="10" fill="url(#blue-pattern)"/><rect x="40" width="10" height="10" fill="#0000b3"/></svg>', 'image/svg+xml');
    const svg = document.importNode(doc.documentElement, true);
    prepareInk(svg, 'tikz');
    const wrapper = document.createElement('div'); wrapper.className = 'rich-code-blocks rich-code-blocks--rendered'; wrapper.dataset.language = 'tikz';
    wrapper.append(svg); document.body.append(wrapper);
    const canvas = document.createElement('canvas'); canvas.width = 50; canvas.height = 10;
    const context = canvas.getContext('2d');
    async function sample(light) {
      document.documentElement.classList.toggle('light', light);
      // Standalone image rasterization needs the resolved outer CSS variables;
      // inner mask/paint-server variable overrides remain as authored by prepareInk.
      const clone = svg.cloneNode(true);
      for (const name of ['black', 'tikz-blue']) {
        const variable = '--rich-code-blocks-' + name;
        clone.style.setProperty(variable, getComputedStyle(svg).getPropertyValue(variable));
      }
      const image = new Image(); image.src = 'data:image/svg+xml,' + encodeURIComponent(new XMLSerializer().serializeToString(clone));
      await image.decode(); context.clearRect(0, 0, 50, 10); context.drawImage(image, 0, 0);
      return [5,15,25,35,45].map(x => [...context.getImageData(x,5,1,1).data]);
    }
    const dark = await sample(false), light = await sample(true);
    document.documentElement.classList.remove('light'); wrapper.remove();
    const otherSvg = document.importNode(doc.documentElement, true); prepareInk(otherSvg, 'abc');
    wrapper.dataset.language = 'abc'; wrapper.replaceChildren(otherSvg); document.body.append(wrapper);
    const other = getComputedStyle(otherSvg.lastElementChild).fill; wrapper.remove();
    return { dark, light, other };
  });
  assert.deepEqual(protectedBlue.dark.slice(0,2), protectedBlue.light.slice(0,2), 'Direct and shared-definition mask alpha must not change with theme.');
  assert.ok(protectedBlue.dark.slice(0,2).every(pixel => pixel[3] > 0 && pixel[3] < 24), 'The original dark-blue mask retains low luminance.');
  assert.deepEqual(protectedBlue.dark.slice(2), [[130,186,255,255],[0,0,179,255],[130,186,255,255]], 'Visible ink brightens but authored pattern paint stays original.');
  assert.deepEqual(protectedBlue.light.slice(2), [[0,0,179,255],[0,0,179,255],[0,0,179,255]]);
  assert.equal(protectedBlue.other, originalBlue, 'Other rendering families do not remap this blue.');
  await page.evaluate(() => { host.abort('Blue TikZ'); host.abort('Cached Blue TikZ'); document.getElementById('Blue TikZ').remove(); document.getElementById('Cached Blue TikZ').remove(); });
  if (process.argv.includes('--tikz-blue-only')) {
    assert.deepEqual(errors, []); assert.deepEqual(consoleErrors, []);
    assert.ok(network.every(url => url.startsWith(base + '/') || url.startsWith('data:')));
    console.log('TikZ blue contrast, live/cache switching and protected paint passed.');
    return;
  }
  // Regression for #1689: neutral black TikZ text and stroke-less shapes over
  // opaque light fills stay dark in dark mode and follow theme Text in light mode.
  const lightFillCases = [
    ['Issue 1689', issueSource],
    ['Light fill node', String.raw`\usepackage{tikz}\begin{document}\begin{tikzpicture}\node[fill=blue!15,draw] {Filled node};\end{tikzpicture}\end{document}`],
    ['Light fill fraction', String.raw`\usepackage{tikz}\begin{document}\begin{tikzpicture}\node[fill=blue!15,draw] {$\frac{a+b}{c}$};\end{tikzpicture}\end{document}`],
    ['Light fill translucent', String.raw`\usepackage{tikz}\begin{document}\begin{tikzpicture}\draw[fill=white,fill opacity=0.15] (0,0) rectangle (3,1);\node at (1.5,0.5) {Translucent};\end{tikzpicture}\end{document}`],
    ['Light fill outside clip', String.raw`\usepackage{tikz}\begin{document}\begin{tikzpicture}\begin{scope}\clip (0,0) rectangle (1,1);\fill[blue!15] (0,0) rectangle (3,1);\end{scope}\node at (2,0.5) {Outside};\end{tikzpicture}\end{document}`],
    ['Light fill straddle', String.raw`\usepackage{tikz}\begin{document}\begin{tikzpicture}\draw[fill=blue!15] (0,0) rectangle (3,1);\node at (3,0.5) {Straddle};\end{tikzpicture}\end{document}`],
    ['Light fill nested dark', String.raw`\usepackage{tikz}\begin{document}\begin{tikzpicture}\fill[blue!15] (0,0) rectangle (4,2);\fill[blue!40!black] (1,0.3) rectangle (3,1.7);\node at (2,1) {Dark};\end{tikzpicture}\end{document}`],
  ];
  for (const [id, source] of lightFillCases) {
    const rendered = await render(id, 'tikz', source);
    assert.ok(rendered.svg, `${id}: ${JSON.stringify(rendered)}`);
  }
  await page.evaluate(() => { window.issue1689Svg = document.getElementById('Issue 1689').querySelector('svg'); });
  const readLightFill = () => page.evaluate(() => {
    const parseRgb = str => {
      const m = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/.exec(str);
      return m ? { r: +m[1], g: +m[2], b: +m[3] } : null;
    };
    const lum = ({ r, g, b }) => {
      const lin = [r, g, b].map(v => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
      return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
    };
    const wcag = (a, b) => { const l1 = lum(a), l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
    const bodyBg = parseRgb(getComputedStyle(document.body).backgroundColor);
    const issueSvg = document.getElementById('Issue 1689').querySelector('svg');
    const issueBox = [...issueSvg.querySelectorAll('path')].find(p => getComputedStyle(p).fill === 'rgb(217, 217, 255)');
    const issueBoxFill = parseRgb(getComputedStyle(issueBox).fill);
    const issueTexts = [...issueSvg.querySelectorAll('text')];
    const inside = issueTexts.filter(t => ['Pro', 'cess', 'A'].includes(t.textContent)).map(t => ({
      text: t.textContent, fill: getComputedStyle(t).fill, contrast: wcag(parseRgb(getComputedStyle(t).fill), issueBoxFill),
    }));
    const outside = issueTexts.filter(t => ['Ph', 'ysical', 'memory'].includes(t.textContent)).map(t => ({
      text: t.textContent, fill: getComputedStyle(t).fill, contrast: wcag(parseRgb(getComputedStyle(t).fill), bodyBg),
    }));
    const arrow = [...issueSvg.querySelectorAll('path')].find(p => p.getAttribute('d')?.includes('-41.9691'));
    const nodeSvg = document.getElementById('Light fill node').querySelector('svg');
    const nodeBox = [...nodeSvg.querySelectorAll('path')].find(p => getComputedStyle(p).fill === 'rgb(217, 217, 255)');
    const fracSvg = document.getElementById('Light fill fraction').querySelector('svg');
    const fracBox = [...fracSvg.querySelectorAll('path')].find(p => getComputedStyle(p).fill === 'rgb(217, 217, 255)');
    const textFills = id => [...document.getElementById(id).querySelectorAll('svg text')].map(t => getComputedStyle(t).fill);
    return {
      inside, outside,
      boxStroke: getComputedStyle(issueBox).stroke,
      arrowStroke: getComputedStyle(arrow).stroke,
      arrowContrast: wcag(parseRgb(getComputedStyle(arrow).stroke), bodyBg),
      nodeTexts: textFills('Light fill node'),
      nodeStroke: getComputedStyle(nodeBox).stroke,
      fracTexts: textFills('Light fill fraction'),
      fracBars: [...fracSvg.querySelectorAll('rect')].map(r => getComputedStyle(r).fill),
      fracStroke: getComputedStyle(fracBox).stroke,
      translucent: textFills('Light fill translucent'),
      outsideClip: textFills('Light fill outside clip'),
      straddle: textFills('Light fill straddle'),
      nestedDark: textFills('Light fill nested dark'),
      sameSvg: window.issue1689Svg.isConnected,
      posts: window.texPosts,
      calls: host.calls.length,
    };
  });
  const dark1689 = await readLightFill();
  const reportedDark = await readReportedIssue(page);
  assertLabels(reportedDark, 'rgb(0, 0, 0)', darkThemeText);
  if (baseline) {
    assert.deepEqual(reportedDark.ctm, { hasIs2D: false, finite: true });
    assert.deepEqual(reportedDark.inverse, reportedDark.ctm);
    assertBundledTex(requests, 'candidate');
  }
  assert.ok(dark1689.inside.length === 3 && dark1689.outside.length === 3);
  for (const t of dark1689.inside) {
    assert.ok(t.contrast >= 4.5, `#1689 dark text "${t.text}" on blue!15 must have >= 4.5:1 contrast, got ${t.contrast.toFixed(2)}:1 (${t.fill})`);
    assert.equal(t.fill, 'rgb(0, 0, 0)', `"${t.text}" uses dark ink on light fill.`);
  }
  for (const t of dark1689.outside) {
    assert.equal(t.fill, darkThemeText, `Outside text "${t.text}" keeps theme Text.`);
    assert.ok(t.contrast >= 4.5);
  }
  assert.equal(dark1689.boxStroke, darkThemeText, 'Box border stroke keeps theme Text.');
  assert.equal(dark1689.arrowStroke, darkBlue);
  assert.ok(dark1689.arrowContrast >= 4.5);
  assert.ok(dark1689.nodeTexts.length > 0 && dark1689.nodeTexts.every(f => f === 'rgb(0, 0, 0)'), `Filled node text turns dark: ${JSON.stringify(dark1689.nodeTexts)}`);
  assert.equal(dark1689.nodeStroke, darkThemeText, 'Filled node border stroke keeps theme Text.');
  assert.ok(dark1689.fracTexts.length === 4 && dark1689.fracTexts.every(f => f === 'rgb(0, 0, 0)'), `Fraction text turns dark: ${JSON.stringify(dark1689.fracTexts)}`);
  assert.ok(dark1689.fracBars.length === 1 && dark1689.fracBars[0] === 'rgb(0, 0, 0)', `Fraction bar turns dark: ${JSON.stringify(dark1689.fracBars)}`);
  assert.equal(dark1689.fracStroke, darkThemeText, 'Fraction box border stroke keeps theme Text.');
  assert.ok(dark1689.translucent.length > 0 && dark1689.translucent.every(f => f === darkThemeText), 'White fill at 0.15 opacity keeps theme Text.');
  assert.ok(dark1689.outsideClip.length > 0 && dark1689.outsideClip.every(f => f === darkThemeText), 'Text outside a clip keeps theme Text.');
  assert.ok(dark1689.straddle.length > 0 && dark1689.straddle.every(f => f === darkThemeText), 'Label straddling a box edge keeps theme Text.');
  assert.ok(dark1689.nestedDark.length > 0 && dark1689.nestedDark.every(f => f === darkThemeText), 'Dark opaque fill nested on pale fill keeps theme Text.');
  // Custom text colour in dark mode still updates text outside boxes.
  await page.evaluate(() => { host.setTextColor('#aabbcc'); });
  const customDark1689 = await readLightFill();
  for (const t of customDark1689.outside) assert.equal(t.fill, 'rgb(170, 187, 204)', 'Custom dark text color reaches outside text.');
  for (const t of customDark1689.inside) assert.equal(t.fill, 'rgb(0, 0, 0)', 'Inside text stays dark on pale fill in dark mode.');
  // Light mode and custom light text color match today's theme Text everywhere.
  await page.evaluate(() => { host.setTextColor('#123456'); document.documentElement.classList.add('light'); });
  const light1689 = await readLightFill();
  const reportedLight = await readReportedIssue(page);
  assertLabels(reportedLight, customLightText, customLightText);
  if (baseline) console.log(`Issue #1689 candidate contrast: ${JSON.stringify({dark: reportedDark, light: reportedLight})}`);
  for (const t of [...light1689.inside, ...light1689.outside]) assert.equal(t.fill, 'rgb(18, 52, 86)', 'Light mode text follows theme Text.');
  assert.ok(light1689.nodeTexts.every(f => f === 'rgb(18, 52, 86)'));
  assert.ok(light1689.fracTexts.every(f => f === 'rgb(18, 52, 86)') && light1689.fracBars[0] === 'rgb(18, 52, 86)');
  assert.equal(light1689.arrowStroke, originalBlue);
  for (const state of [customDark1689, light1689]) {
    assert.equal(state.posts, dark1689.posts, 'Theme switching requires no TeX recompilation.');
    assert.equal(state.calls, dark1689.calls, 'Theme switching requires no backend requests.');
    assert.equal(state.sameSvg, true, 'Mounted SVG stays connected across theme switches.');
  }
  await page.evaluate(() => { host.setTextColor('#d8dee9'); document.documentElement.classList.remove('light'); });
  // Topmost uncertain/clipped/use/black fills over a pale fill must leave
  // ink alone, and no SVG or hidden probe should be left connected.
  const backdropGuards = await page.evaluate(() => {
    const bodyBefore = document.body.children.length;
    const svg = sanitizeSvg(
      '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="60" viewBox="0 0 200 60">' +
        '<defs><clipPath id="cp"><rect x="0" y="0" width="50" height="60"/></clipPath><rect id="u" x="0" y="0" width="40" height="40" fill="#111111"/></defs>' +
        '<rect x="0" y="0" width="200" height="60" fill="#d9d9ff"/>' +
        '<g clip-path="url(#cp)"><rect x="0" y="0" width="50" height="60" fill="#d9d9ff"/></g>' +
        '<use href="#u" x="60" y="10"/>' +
        '<rect x="110" y="10" width="40" height="40" fill="#000000"/>' +
        '<text id="t-clip" x="10" y="35" font-size="10">C</text>' +
        '<text id="t-use" x="70" y="35" font-size="10">U</text>' +
        '<text id="t-black" x="120" y="35" font-size="10">B</text>' +
        '<text id="t-clear" x="165" y="35" font-size="10">L</text>' +
      '</svg>',
      'Backdrop guard fixture', 'tikz',
    );
    const detached = svg.parentNode === null;
    const bodyAfterSanitize = document.body.children.length;
    const wrapper = document.createElement('div');
    wrapper.className = 'rich-code-blocks rich-code-blocks--rendered';
    wrapper.dataset.language = 'tikz';
    wrapper.append(svg);
    document.body.append(wrapper);
    const fills = [...svg.querySelectorAll('text')].map(t => getComputedStyle(t).fill);
    wrapper.remove();
    return { fills, detached, bodyClean: bodyBefore === bodyAfterSanitize };
  });
  assert.deepEqual(backdropGuards.fills, [darkThemeText, darkThemeText, darkThemeText, 'rgb(0, 0, 0)'], `Uncertain topmost fills leave text alone: ${JSON.stringify(backdropGuards.fills)}`);
  assert.equal(backdropGuards.detached, true, 'The sanitized SVG returns detached.');
  assert.equal(backdropGuards.bodyClean, true, 'Off-screen probe is always detached.');

  const paintProof = await page.evaluate(() => {
    const svg = sanitizeSvg(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 60">
      <g transform="translate(30 34) rotate(-30)"><rect x="-19" y="-11" width="38" height="22" fill="#d9d9ff"/></g>
      <rect x="58" y="3" width="64" height="45" fill="#d9d9ff"/>
      <rect x="130" y="3" width="39" height="45" fill="currentColor" color="#0000b3"/>
      <path d="M178 3H230V48H178Z M191 15H217V36H191Z" fill="#d9d9ff" fill-rule="evenodd"/>
      <text x="26" y="37" font-size="8">A</text>
      <text x="68" y="19" font-size="10" fill="#aa0033">B</text>
      <text x="81" y="19" font-size="10" fill="initial">C</text>
      <text x="94" y="19" font-size="10"><tspan fill="black">D</tspan><tspan fill="#aa0033">E</tspan></text>
      <text id="shared-label" x="68" y="36" font-size="10">F</text><use href="#shared-label" x="-63"/>
      <text x="141" y="24" font-size="10">G</text>
      <text x="198" y="28" font-size="10">H</text>
    </svg>`, 'Transformed and authored paints', 'tikz');
    const card = document.createElement('div');
    card.className = 'rich-code-blocks rich-code-blocks--rendered'; card.dataset.language = 'tikz';
    card.append(svg); document.body.append(card);
    const fills = () => Object.fromEntries([...svg.querySelectorAll('text:not(:has(tspan)),tspan')].map(node => [node.textContent, getComputedStyle(node).fill]));
    const dark = fills();
    const blue = getComputedStyle(svg.querySelector('rect[fill="currentColor"]')).fill;
    host.setTextColor('#123456'); document.documentElement.classList.add('light');
    const light = fills();
    document.documentElement.classList.remove('light'); host.setTextColor('#d8dee9'); card.remove();
    return { dark, light, blue };
  });
  const black = 'rgb(0, 0, 0)', red = 'rgb(170, 0, 51)', customLight = 'rgb(18, 52, 86)';
  assert.equal(paintProof.blue, originalBlue, 'Authored currentColor is not the explicit brightened blue fill.');
  assert.deepEqual(paintProof.dark, { A: black, B: red, C: black, D: black, E: red, F: darkThemeText, G: darkThemeText, H: darkThemeText });
  assert.deepEqual(paintProof.light, { A: customLight, B: red, C: black, D: customLight, E: red, F: customLight, G: customLight, H: customLight });

  const layoutProof = await page.evaluate(() => {
    const wrap = inside => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 60">${inside}</svg>`;
    const paleAndText = '<rect width="60" height="45" fill="#ffffff"/><text x="8" y="20" font-size="10">First</text>';
    function measure(source) {
      const observer = new MutationObserver(() => {});
      observer.observe(document.body, { childList: true });
      let svg, error;
      try { svg = sanitizeSvg(source, 'Layout budget', 'tikz'); }
      catch (reason) { error = reason.message; }
      const connected = observer.takeRecords().some(record => record.addedNodes.length > 0);
      observer.disconnect();
      if (!svg) return { error, connected };
      const wrapper = document.createElement('div');
      wrapper.className = 'rich-code-blocks rich-code-blocks--rendered'; wrapper.dataset.language = 'tikz';
      wrapper.append(svg); document.body.append(wrapper);
      const firstFill = getComputedStyle(svg.querySelector('text')).fill;
      wrapper.remove();
      return { connected, firstFill };
    }
    let defs = '<rect id="a0" width="1" height="1"/>';
    for (let i = 1; i <= 20; i++) defs += `<g id="a${i}"><use href="#a${i-1}"/><use href="#a${i-1}"/></g>`;
    // These are small, admitted SVGs. Many preceding shapes miss every late
    // label, so the pairwise work cap must discard even the first match.
    const misses = '<rect x="110" y="40" width="5" height="5" fill="#eee"/>'.repeat(500);
    const lateLabels = '<text x="160" y="24" font-size="8">Y</text>'.repeat(250);
    return {
      control: measure(wrap(paleAndText)),
      tooManyElements: measure(wrap(paleAndText + '<g/>'.repeat(2500))),
      tooMuchWork: measure(wrap(paleAndText + misses + lateLabels)),
      amplified: measure(wrap(paleAndText + `<defs>${defs}</defs><use href="#a20"/>`)),
      cyclic: measure(wrap(paleAndText + '<g id="cycle"><use href="#cycle"/></g>')),
    };
  });
  assert.deepEqual(layoutProof.control, { connected: true, firstFill: black }, 'The control qualifies for a live probe.');
  assert.deepEqual(layoutProof.tooManyElements, { connected: false, firstFill: darkThemeText }, 'Oversized layout falls back without connecting a probe.');
  assert.deepEqual(layoutProof.tooMuchWork, { connected: true, firstFill: darkThemeText }, 'An exhausted scan discards all overrides.');
  for (const rejection of [layoutProof.amplified, layoutProof.cyclic]) assert.equal(rejection.connected, false, 'Reference violations must be rejected before DOM connection.');
  assert.match(layoutProof.amplified.error, /2 MiB expanded/);
  assert.match(layoutProof.cyclic.error, /Cyclic/);
  await page.evaluate(ids => { for (const id of ids) { host.abort(id); document.getElementById(id)?.remove(); } }, lightFillCases.map(([id]) => id));
  if (issue1689Only) {
    assert.deepEqual(errors, []); assert.deepEqual(consoleErrors, []);
    assert.ok(network.every(url => url.startsWith(base + '/') || url.startsWith('data:')));
    console.log('Issue #1689 light-fill contrast regression passed.');
    return;
  }
  const examples = {
    "Chemical structure": ["smiles", "CC(=O)Oc1ccccc1C(=O)O"],
    "Musical notation": ["abc", "X:1\nT:Scale\nM:4/4\nL:1/4\nK:C\nC D E F | G A B c |]"],
    "Physics / geometry": ["tikz", String.raw`\begin{document}\begin{tikzpicture}\draw (0,0) rectangle (1,1);\draw[->] (0.5,0.5)--(0.5,2) node[above] {$N$};\draw[->] (0.5,0.5)--(0.5,-1) node[below] {$mg$};\end{tikzpicture}\end{document}`],
    "CircuitikZ": ["tikz", String.raw`\usepackage{circuitikz}\begin{document}\begin{circuitikz}\draw (0,0) to[R=$R$] (3,0);\end{circuitikz}\end{document}`],
    "Commutative diagram": ["tikz", String.raw`\usepackage{tikz-cd}\begin{document}\begin{tikzcd} A\arrow[r,"f"] & B\end{tikzcd}\end{document}`],
    "Analytic plot": ["tikz", String.raw`\usepackage{pgfplots}\pgfplotsset{compat=1.16}\begin{document}\begin{tikzpicture}\begin{axis}[xlabel={$x$},ylabel={$f(x)$}]\addplot[domain=-2:2,samples=25]{x^2};\end{axis}\end{tikzpicture}\end{document}`],
  };
  const timings = {};
  await page.evaluate(() => { document.querySelector('#cards').replaceChildren(); });
  for (const [id, [language, source]] of Object.entries(examples)) {
    const result = await render(id, language, source); timings[id] = result;
    if (!result.svg) fs.writeFileSync(path.join(evidence, 'failed-svg.json'), JSON.stringify(await page.evaluate(() => window.lastSvgParse), null, 2));
    assert.ok(result.svg, `${id}: ${JSON.stringify(result)}`); assert.ok(result.paths > 0, `${id} has geometry`);
    assert.ok(result.width > 0 && result.height > 0, `${id} has painted dimensions`);
    fs.writeFileSync(path.join(evidence, id.replaceAll(/[^a-z0-9]/gi, '-') + '.svg'), await page.evaluate(id => document.getElementById(id).querySelector('svg').outerHTML, id));
  }
  const chemicalLabels = await page.evaluate(() => {
    const svg = document.getElementById('Chemical structure').querySelector('svg');
    const bounds = svg.getBoundingClientRect();
    return [...svg.querySelectorAll('text')].map(text => {
      const box = text.getBoundingClientRect();
      return { text: text.textContent, visible: box.width > 0 && box.height > 0 && box.right > bounds.left && box.left < bounds.right && box.bottom > bounds.top && box.top < bounds.bottom };
    });
  });
  assert.ok(chemicalLabels.length > 0 && chemicalLabels.every(label => label.visible), `Chemical labels must retain their positioning: ${JSON.stringify(chemicalLabels)}`);
  await page.evaluate(async () => { await document.fonts.ready; });
  const fontProof = await page.evaluate(() => ({ requests: performance.getEntriesByType('resource').filter(entry => entry.name.includes('.ttf')).map(entry => entry.name), families: [...document.querySelectorAll('svg text[font-family]')].map(node => ({family:node.getAttribute('font-family'),computed:getComputedStyle(node).fontFamily})) }));
  assert.ok(fontProof.requests.length > 0, "Bundled TeX fonts must actually load.");
  const sizingProof = await page.evaluate(() => {
    function measure() {
      const reference = document.querySelector('#reference-math .katex');
      return { mathFontPx: parseFloat(getComputedStyle(reference).fontSize), posts: window.texPosts,
        diagrams: [...document.querySelectorAll('.rich-code-blocks--rendered[data-language="tikz"]')].map(root => {
          const svg = root.querySelector('svg'), label = [...svg.querySelectorAll('text')].find(text => Math.abs(parseFloat(text.getAttribute('font-size')) - 10) < 0.01);
          const matrix = label.getScreenCTM(), bounds = svg.getBoundingClientRect();
          return { id: root.closest('article').id, fontPx: parseFloat(getComputedStyle(label).fontSize) * Math.hypot(matrix.a, matrix.b),
            width: bounds.width, height: bounds.height, widthAttribute: svg.getAttribute('width'), viewBox: svg.getAttribute('viewBox'),
            padding: ['paddingTop','paddingRight','paddingBottom','paddingLeft'].map(property => getComputedStyle(root)[property]),
          };
        }), otherWidths: ['Chemical structure','Musical notation'].map(id => document.getElementById(id).querySelector('svg').getBoundingClientRect().width) };
    }
    const original = [...document.querySelectorAll('.rich-code-blocks--rendered > svg')];
    const normal = measure(); document.body.style.fontSize = '20px'; const larger = measure();
    const sameSvg = original.every(svg => svg.isConnected); document.body.style.fontSize = '';
    return { normal, larger, restored: measure(), sameSvg };
  });
  assert.equal(sizingProof.normal.diagrams.length, 4);
  for (const state of [sizingProof.normal, sizingProof.larger, sizingProof.restored]) for (const diagram of state.diagrams) {
    assert.ok(Math.abs(diagram.fontPx - state.mathFontPx) < 0.05, `${diagram.id} must match actual KaTeX: ${diagram.fontPx} vs ${state.mathFontPx}`);
    assert.match(diagram.widthAttribute, /em$/);
    assert.deepEqual(diagram.padding, ['12px','12px','12px','12px']);
    const [, , width, height] = diagram.viewBox.split(' ').map(Number);
    assert.ok(Math.abs(diagram.height / diagram.width - height / width) < 0.002, 'Diagram aspect ratio is preserved.');
  }
  assert.ok(sizingProof.larger.mathFontPx > sizingProof.normal.mathFontPx);
  assert.equal(sizingProof.normal.posts, sizingProof.larger.posts); assert.equal(sizingProof.sameSvg, true, 'Font-size changes resize existing SVGs without TeX work.');
  assert.deepEqual(sizingProof.normal.otherWidths, sizingProof.larger.otherWidths, 'Chemistry/music natural sizing stays unchanged.');
  const inkProof = await page.evaluate(() => {
    window.originalSvgs = [...document.querySelectorAll('.rich-code-blocks--rendered > svg')];
    return { posts: window.texPosts, calls: host.calls.length, roots: [...document.querySelectorAll('.rich-code-blocks--rendered')].map(root => ({
      background: getComputedStyle(root).backgroundColor, ink: getComputedStyle(root).color,
      svgBackground: getComputedStyle(root.querySelector('svg')).backgroundColor,
      paints: [...root.querySelectorAll('path,text,line,tspan')].filter(node => !node.closest('mask,defs')).map(node => ({ fill: getComputedStyle(node).fill, stroke: getComputedStyle(node).stroke })),
    })) };
  });
  assert.equal(inkProof.roots.length, 6);
  for (const root of inkProof.roots) {
    assert.equal(root.background, 'rgba(0, 0, 0, 0)'); assert.equal(root.svgBackground, 'rgba(0, 0, 0, 0)');
    assert.equal(root.ink, 'rgb(216, 222, 233)');
    assert.ok(root.paints.some(paint => paint.fill === 'rgb(216, 222, 233)' || paint.stroke === 'rgb(216, 222, 233)'), 'Each family follows theme Text, not legacy black ink or the inline-code token.');
  }
  await page.screenshot({ path: path.join(evidence, "dark-six-formats.png"), fullPage: true });
  await page.evaluate(() => { host.setTextColor('#123456'); document.documentElement.classList.add('light'); });
  const switchedInk = await page.evaluate(() => ({ posts: window.texPosts, calls: host.calls.length,
    sameSvg: window.originalSvgs.every(svg => svg.isConnected),
    roots: [...document.querySelectorAll('.rich-code-blocks--rendered')].map(root => ({ background: getComputedStyle(root).backgroundColor, ink: getComputedStyle(root).color,
      paints: [...root.querySelectorAll('path,text,line,tspan')].filter(node => !node.closest('mask,defs')).map(node => ({ fill: getComputedStyle(node).fill, stroke: getComputedStyle(node).stroke })),
    })) }));
  assert.equal(switchedInk.posts, inkProof.posts, 'Ink switches must not compile TeX.'); assert.equal(switchedInk.sameSvg, true);
  for (const root of switchedInk.roots) {
    assert.equal(root.background, 'rgba(0, 0, 0, 0)'); assert.equal(root.ink, 'rgb(18, 52, 86)');
    assert.ok(root.paints.some(paint => paint.fill === 'rgb(18, 52, 86)' || paint.stroke === 'rgb(18, 52, 86)'), 'Each family follows the new theme Text color.');
  }
  await page.screenshot({ path: path.join(evidence, "light-six-formats.png"), fullPage: true });
  assert.equal(switchedInk.calls, inkProof.calls, 'Theme changes require no backend request.');
  await page.evaluate(() => host.setTextColor('#7c3aed'));
  const overrideInk = await page.evaluate(() => ({ posts: window.texPosts, calls: host.calls.length,
    sameSvg: window.originalSvgs.every(svg => svg.isConnected),
    roots: [...document.querySelectorAll('.rich-code-blocks--rendered')].map(root => ({ ink: getComputedStyle(root).color,
      paints: [...root.querySelectorAll('path,text,line,tspan')].filter(node => !node.closest('mask,defs')).map(node => [getComputedStyle(node).fill,getComputedStyle(node).stroke]).flat(),
    })),
  }));
  assert.equal(overrideInk.posts, inkProof.posts); assert.equal(overrideInk.calls, inkProof.calls); assert.equal(overrideInk.sameSvg, true);
  for (const root of overrideInk.roots) {
    assert.equal(root.ink, 'rgb(124, 58, 237)'); assert.ok(root.paints.includes('rgb(124, 58, 237)'), 'Same-mode text overrides reach every rendering family.');
  }
  await page.screenshot({ path: path.join(evidence, 'text-override-six-formats.png'), fullPage: true });
  await page.evaluate(() => { host.setTextColor('#d8dee9'); document.documentElement.classList.remove('light'); });
  const wide = await render('Wide sizing probe', 'tikz', String.raw`\begin{document}\begin{tikzpicture}\draw[->] (0,0)--(20,0) node[right] {$x_1$};\end{tikzpicture}\end{document}`);
  assert.ok(wide.svg, JSON.stringify(wide));
  const wideProof = await page.evaluate(() => {
    const card = document.getElementById('Wide sizing probe'); card.style.width = '240px';
    const root = card.querySelector('.rich-code-blocks--rendered'), svg = root.querySelector('svg');
    root.scrollLeft = 120;
    return { width: svg.getBoundingClientRect().width, clientWidth: root.clientWidth, scrollWidth: root.scrollWidth, scrollLeft: root.scrollLeft,
      mathFontPx: parseFloat(getComputedStyle(document.querySelector('#reference-math .katex')).fontSize),
      labels: [...svg.querySelectorAll('text')].map(label => { const matrix = label.getScreenCTM(); return { texSize: parseFloat(label.getAttribute('font-size')), fontPx: parseFloat(getComputedStyle(label).fontSize) * Math.hypot(matrix.a, matrix.b) }; }),
      pageWidth: document.documentElement.scrollWidth, viewportWidth: innerWidth,
    };
  });
  assert.ok(wideProof.width > wideProof.clientWidth && wideProof.scrollWidth > wideProof.clientWidth && wideProof.scrollLeft > 0, 'Wide TikZ scrolls inside its own wrapper.');
  assert.ok(wideProof.pageWidth <= wideProof.viewportWidth, 'Wide diagrams must not widen the page.');
  for (const label of wideProof.labels) assert.ok(Math.abs(label.fontPx - wideProof.mathFontPx * label.texSize / 10) < 0.05, 'Wide-diagram labels and relative script sizes do not shrink.');
  await page.screenshot({ path: path.join(evidence, 'wide-diagram-scroll.png'), fullPage: true });
  const paletteProof = await page.evaluate(async () => {
    // Rasterize a small, sanitized vector fixture to verify actual mask alpha,
    // including a definition shared between visible ink and a mask, rather than
    // merely checking that the mask's XML still contains black/white attributes.
    const source = '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="20" viewBox="0 0 60 20"><defs><path id="box" d="M0 0H10V10H0Z" fill="black"/><linearGradient id="fade"><stop offset="0" stop-color="black"/><stop offset="1" stop-color="white"/></linearGradient><mask id="cut"><rect width="20" height="10" fill="white"/><use href="#box" x="10"/></mask><mask id="gradient"><rect y="10" width="20" height="10" fill="url(#fade)"/></mask></defs><rect width="20" height="10" fill="black" mask="url(#cut)"/><use href="#box" x="20"/><rect x="30" width="10" height="10" fill="red"/><rect x="40" width="10" height="10" fill="white"/><rect x="50" width="10" height="10" fill="blue"/><rect y="10" width="20" height="10" fill="black" mask="url(#gradient)"/></svg>';
    const svg = sanitizeSvg(source, 'Ink and mask fixture', 'tikz');
    // This paint/alpha test deliberately rasterizes at fixed pixel dimensions,
    // independently of the renderer's new text-relative TikZ display sizing.
    svg.setAttribute('width','60'); svg.setAttribute('height','20');
    const wrapper = document.createElement('div'); wrapper.className = 'rich-code-blocks rich-code-blocks--rendered';
    wrapper.append(svg); document.body.append(wrapper);
    const canvas = document.createElement('canvas'); canvas.width = 60; canvas.height = 20;
    const context = canvas.getContext('2d');
    async function sample(color) {
      host.setTextColor(color);
      // A data-URI image cannot inherit document CSS. Snapshot only the live
      // root's resolved ink for this raster assertion; keep nested mask/gradient
      // overrides intact. Production SVGs remain inline and need no snapshots.
      const clone = svg.cloneNode(true), computed = getComputedStyle(svg);
      for (const name of ['black','carbon','hydrogen']) {
        const variable = '--rich-code-blocks-' + name;
        clone.style.setProperty(variable, computed.getPropertyValue(variable));
      }
      clone.setAttribute('color', computed.color);
      const image = new Image(); image.src = 'data:image/svg+xml,' + encodeURIComponent(new XMLSerializer().serializeToString(clone));
      await image.decode(); context.clearRect(0, 0, 60, 20); context.drawImage(image, 0, 0);
      return [[5,5],[15,5],[25,5],[35,5],[45,5],[55,5],[5,15],[15,15]].map(([x,y]) => [...context.getImageData(x,y,1,1).data]);
    }
    const samples = { white: await sample('#fff'), black: await sample('#000'), themed: await sample('#123456') };
    wrapper.remove(); host.setTextColor('#d8dee9'); return samples;
  });
  assert.deepEqual(paletteProof.white.slice(0,6), [[255,255,255,255],[0,0,0,0],[255,255,255,255],[255,0,0,255],[255,255,255,255],[0,0,255,255]]);
  assert.deepEqual(paletteProof.black.slice(0,6), [[0,0,0,255],[0,0,0,0],[0,0,0,255],[255,0,0,255],[255,255,255,255],[0,0,255,255]]);
  assert.deepEqual(paletteProof.themed.slice(0,6), [[18,52,86,255],[0,0,0,0],[18,52,86,255],[255,0,0,255],[255,255,255,255],[0,0,255,255]]);
  for (const index of [6,7]) for (const color of ['black','themed']) assert.ok(Math.abs(paletteProof.white[index][3] - paletteProof[color][index][3]) <= 1, 'Authored gradient mask alpha must agree within one 8-bit raster rounding step.');
  assert.ok(paletteProof.white[6][3] > 0 && paletteProof.white[6][3] < paletteProof.white[7][3] && paletteProof.white[7][3] < 255);
  const colored = await render('Colored TikZ', 'tikz', String.raw`\begin{document}\begin{tikzpicture}\draw[red,thick] (0,0)--(2,0);\fill[blue] (0,1) rectangle (1,2);\fill[white] (1,1) rectangle (2,2);\draw (0,0)--(0,2);\end{tikzpicture}\end{document}`);
  assert.ok(colored.svg, JSON.stringify(colored));
  const readColors = () => page.evaluate(() => ({
    chemistry: [...document.getElementById('Chemical structure').querySelectorAll('tspan,stop')].filter(node => !node.closest('mask')).map(node => [getComputedStyle(node).fill, getComputedStyle(node).stopColor]),
    tikz: [...document.getElementById('Colored TikZ').querySelectorAll('path')].map(node => [getComputedStyle(node).fill, getComputedStyle(node).stroke]),
  }));
  const initialColors = await readColors(); const postsBeforeColors = await page.evaluate(() => window.texPosts);
  await page.evaluate(() => host.setTextColor('#123456')); const textColors = await readColors();
  for (const color of ['rgb(255, 0, 0)', 'rgb(0, 0, 255)', 'rgb(255, 255, 255)']) {
    assert.ok(initialColors.tikz.flat().includes(color) && textColors.tikz.flat().includes(color), `Authored ${color} must survive theme Text changes.`);
  }
  assert.ok(initialColors.chemistry.flat().includes('rgb(231, 76, 60)') && textColors.chemistry.flat().includes('rgb(231, 76, 60)'), 'Oxygen stays red.');
  assert.ok(initialColors.chemistry.map(paint => paint[1]).includes('rgb(216, 222, 233)'));
  assert.ok(textColors.chemistry.map(paint => paint[1]).includes('rgb(18, 52, 86)'), 'Neutral bond-gradient stops follow theme Text.');
  assert.equal(await page.evaluate(() => window.texPosts), postsBeforeColors);
  const cached = await render("cached", "tikz", examples["Analytic plot"][1]);
  assert.ok(cached.svg);
  assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('cached').querySelector('.rich-code-blocks--rendered')).color), 'rgb(18, 52, 86)', 'New cache mounts use the current theme Text color.');
  assert.equal(await page.evaluate(() => window.texPosts), postsBeforeColors, 'Ink-only changes retain the compiled SVG cache.');
  assert.equal(await page.evaluate(() => new Set([...document.querySelectorAll('svg [id]')].map(node => node.id)).size === document.querySelectorAll('svg [id]').length), true, "Repeated cached SVG must have mount-unique IDs.");
  // Genuine authoring errors still fail through the real worker/sanitizer,
  // with useful diagnostics and the original source kept readable.
  const authoringCases = [
    { id: 'commutative-authoring', source: String.raw`\usepackage{tikz-cd}
\begin{document}
\begin{tikzcd}
A \arrow[r,"f"] \arrow[d,"g"'] & B \arrow[d,"h"] \\
C \arrow[r,"k"'] & D
\end{tikzcd}
\end{document}`, invalid: source => source.replace('\\begin{document}', '\\begin{document}\\[').replace('\\end{document}', '\\]\\end{document}') },
    { id: 'free-body-authoring', source: String.raw`\usepackage{tikz}
\usepackage{amsmath}
\begin{document}
\begin{tikzpicture}[>=stealth,thick]
\draw (-0.6,-0.4) rectangle (0.6,0.4);
\node at (0,0) {block};
\draw[->] (0,0.4)--(0,1.4) node[above] {$N$};
\draw[->] (0,-0.4)--(0,-1.4) node[below] {$mg$};
\draw[->] (0.6,0)--(1.6,0) node[right] {$F_{\text{app}}$};
\draw[->] (-0.6,0)--(-1.6,0) node[left] {$f_k$};
\draw (-1.8,-0.55)--(1.8,-0.55);
\end{tikzpicture}
\end{document}`, invalid: source => source.replace('\\text{app}', '\\unknownForceLabel{app}') },
    { id: 'plot-authoring', source: String.raw`\usepackage{pgfplots}
\pgfplotsset{compat=1.16}
\begin{document}
\begin{tikzpicture}
\begin{axis}[axis lines=middle,xlabel={$x$},ylabel={$y$},xmin=-2.5,xmax=2.5,ymin=-0.5,ymax=5,domain=-2:2,samples=80]
\addplot[blue,thick] {x^2};
\end{axis}
\end{tikzpicture}
\end{document}`, invalid: source => source.replace('compat=1.16', 'compat=1.18') },
    { id: 'axis-circle-authoring', source: String.raw`\usepackage{pgfplots}
\pgfplotsset{compat=1.16}
\begin{document}
\begin{tikzpicture}
\begin{axis}[xmin=0,xmax=10,ymin=0,ymax=10]
\draw[thick] (1,8) -- (9,2);
\filldraw (5,5) circle[radius=2.5pt] node[above right] {$P$};
\end{axis}
\end{tikzpicture}
\end{document}`, invalid: source => source.replace('circle[radius=2.5pt]', 'circle (2.5pt)') },
  ];
  const authoringProof = [];
  for (const { id, source, invalid } of authoringCases) {
    const unsupported = invalid(source);
    const failure = await render(id + '-unsupported', 'tikz', unsupported);
    assert.match(failure.error, /TeX compilation failed:/, id);
    assert.doesNotMatch(failure.error, /showConsole|Emergency stop/);
    assert.equal(failure.source, unsupported, 'Failed source stays intact; genuine errors are not rewritten.');
    const corrected = await render(id, 'tikz', source);
    assert.ok(corrected.svg && corrected.paths > 0 && corrected.width > 0 && corrected.height > 0, `${id}: ${JSON.stringify(corrected)}`);
    authoringProof.push({ id, failure, corrected });
  }
  await page.screenshot({ path: path.join(evidence, 'tikz-authoring-regressions.png'), fullPage: true });
  // Exact human-supplied failure: missing amsmath in an otherwise valid diagram.
  const freeBody = String.raw`\usepackage{tikz}
\usetikzlibrary{arrows.meta}

\begin{document}
\begin{tikzpicture}[>=Stealth,thick]
  % Surface and block
  \draw (-2,0) -- (3,0);
  \draw[fill=gray!15] (-0.5,0) rectangle (1,1);

  % Forces
  \draw[->] (0.25,1) -- (0.25,2.2) node[above] {$N$};
  \draw[->] (0.25,0) -- (0.25,-1.2) node[below] {$mg$};
  \draw[->] (1,0.5) -- (2.3,0.5) node[right] {$F_{\text{applied}}$};
  \draw[->] (-0.5,0.5) -- (-1.6,0.5) node[left] {$f$};
\end{tikzpicture}
\end{document}`;
  const healingProof = [];
  for (const [id, source] of [
    ['free-body-missing-amsmath', freeBody],
    ['free-body-explicit-amsmath', '\\usepackage{amsmath}\n' + freeBody],
    ['free-body-package-options', '\\usepackage[fleqn]{amsmath}\n' + freeBody],
    ['free-body-package-list', freeBody.replace('\\usepackage{tikz}', '\\usepackage{tikz,amsmath}')],
    ['free-body-class', '\\documentclass[12pt]{standalone}\n' + freeBody],
    ['free-body-style', '\\documentstyle[12pt]{article}\n' + freeBody],
  ]) {
    const result = await render(id, 'tikz', source);
    assert.ok(result.svg && result.paths > 0, `${id}: ${JSON.stringify(result)}`);
    assert.match(result.text, /applied/);
    healingProof.push({ id, result });
  }
  const badSource = '\\documentclass[12pt]{article}\n' + freeBody.replace('\\draw (-2,0)', '\\unknownForceCommand % <script>window.pwned=100</script>\n  \\draw (-2,0)');
  const diagnostic = await render('free-body-genuine-error', 'tikz', badSource);
  assert.match(diagnostic.error, /Undefined control sequence/);
  const line = badSource.split('\n').findIndex(line => line.includes('\\unknownForceCommand')) + 1;
  assert.ok(diagnostic.error.includes(`Line ${line}: \\unknownForceCommand`), diagnostic.error);
  assert.equal(diagnostic.source, badSource, 'Class removal and package healing never change the raw-source fallback.');
  assert.ok(new TextEncoder().encode(diagnostic.error).length <= 2048);
  assert.equal(await page.$eval('#free-body-genuine-error', node => node.querySelector('script')), null);
  assert.equal(await page.evaluate(() => window.pwned), undefined);
  assert.ok((await render('after-genuine-error', 'tikz', freeBody + '\n% fresh worker')).svg);
  await page.screenshot({ path: path.join(evidence, 'tikz-healing-and-diagnostics.png'), fullPage: true });
  const dirty = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 100 100" onload="window.pwned=1"><script>window.pwned=2</script><style>@import url(https://example.invalid/a.css);</style><foreignObject><div xmlns="http://www.w3.org/1999/xhtml">bad</div></foreignObject><image href="https://example.invalid/x.png"/><a href="javascript:alert(1)"><text>link</text></a><animate attributeName="x"/><defs><path id="shape" d="M0 0L10 10"/></defs><use xlink:href="#shape"/><use href="https://example.invalid/a.svg#x"/><path d="M0 0L2 2" onclick="window.pwned=3" style="fill:url(https://example.invalid/f);stroke:red;filter:url(https://example.invalid/filter)"/><text font-family="cmr10" style="font-size:12px;position:fixed">safe &lt;script&gt;</text></svg>`;
  const sanitized = await page.evaluate(dirty => {
    const svg=sanitizeSvg(dirty,'Safety fixture');document.body.append(svg);
    return {html:svg.outerHTML,text:svg.textContent,pwned:window.pwned,local:svg.querySelector('use').getAttribute('href'),id:svg.querySelector('path[id]').id};
  }, dirty);
  assert.equal(sanitized.pwned, undefined); assert.match(sanitized.text, /safe <script>/);
  assert.ok(!/example\.invalid|onload|onclick|<script|<style|<foreignObject|<image|<a |<animate|position:|filter:/.test(sanitized.html));
  assert.equal(sanitized.local, '#' + sanitized.id);
  const declaration = await page.evaluate(() => { try { sanitizeSvg('<!DOCTYPE svg [<!ENTITY a "x">]><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>','Bad'); return false; } catch { return true; } });
  assert.equal(declaration, true);
  for (const [id, label, expected] of [['ampersand-label', String.raw`A\&B`, 'A&B'], ['less-than-label', String.raw`$x<y$`, '<']]) {
    const result = await render(id, 'tikz', String.raw`\begin{document}\begin{tikzpicture}\node {${label}};\end{tikzpicture}\end{document}`);
    assert.ok(result.svg && result.text.includes(expected), `${id}: ${JSON.stringify(result)}`);
  }
  const referenceProof = await page.evaluate(() => {
    const wrap = body => '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">'+body+'</svg>';
    let defs='<path id="a0" d="M0 0L1 1"/>';
    for(let i=1;i<=20;i++)defs+='<g id="a'+i+'"><use href="#a'+(i-1)+'"/><use href="#a'+(i-1)+'"/></g>';
    const sources=[wrap('<defs>'+defs+'</defs><use href="#a20"/>'),wrap('<g id="cycle"><use href="#cycle"/></g>'),'<svg xmlns="http://www.w3.org/2000/svg" id="root" viewBox="0 0 1 1"><use href="#root"/></svg>'];
    return sources.map(source=>{try{sanitizeSvg(source,'Reference safety');return 'unexpected admission'}catch(error){return error.message}});
  });
  assert.match(referenceProof[0], /2 MiB expanded/); assert.match(referenceProof[1], /Cyclic/); assert.match(referenceProof[2], /Cyclic/);
  let amplifiedDefs = '<path id="a0" d="M0 0L1 1"/>';
  for (let i=1;i<=20;i++) amplifiedDefs += `<g id="a${i}"><use href="\\string#a${i-1}"/><use href="\\string#a${i-1}"/></g>`;
  const amplified = await render('amplified-tex', 'tikz', String.raw`\begin{document}\begin{tikzpicture}\draw (0,0) rectangle (1,1);\special{dvisvgm:raw <defs>${amplifiedDefs}</defs><use href="\string#a20"/>}\end{tikzpicture}\end{document}`);
  assert.match(amplified.error, /2 MiB expanded/);
  const hostileTex = await render("hostile-tex", "tikz", String.raw`\begin{document}\begin{tikzpicture}\draw (0,0)--(1,1);\special{dvisvgm:raw <script>window.pwned=99</script><image href="https://example.invalid/tex.png" width="10" height="10"/>}\end{tikzpicture}\end{document}`);
  assert.ok(hostileTex.svg, JSON.stringify(hostileTex));
  assert.equal(await page.evaluate(() => window.pwned), undefined);
  assert.equal(await page.evaluate(() => document.getElementById('hostile-tex').querySelectorAll('script,image').length), 0);
  assert.equal(await page.evaluate(() => window.SmilesDrawer ?? window.SmiDrawer), undefined, "Module import must not leave vendor globals on the host window.");
  const badSmiles = await render("invalid-smiles", "smiles", "this is prose"); assert.ok(badSmiles.error); assert.equal(badSmiles.source, "this is prose");
  const badAbc = await render("invalid-abc", "abc", "C D E F"); assert.ok(badAbc.error); assert.equal(badAbc.source, "C D E F");
  const blankAbcHeader = await render('blank-abc-header', 'abc', 'X:\nM:4/4\nL:1/4\nK:C\nC D E F|');
  assert.ok(blankAbcHeader.error, 'An empty header cannot consume the next line as its value.');
  const capped = await render("oversize", "tikz", "x".repeat(32 * 1024 + 1)); assert.match(capped.error, /32 KiB/);
  // A genuinely nonterminating TeX macro must not block the page event loop.
  const endless = String.raw`\begin{document}\def\spin{\spin}\spin\end{document}`;
  await page.evaluate(source => { window.pending=host.render('cancelled','tikz',source); }, endless);
  await page.waitForFunction(() => document.querySelector('#cancelled pre'));
  await page.evaluate(() => host.abort('cancelled'));
  assert.equal((await page.evaluate(() => window.pending)).aborted, true);
  await page.evaluate(source => { window.ticks=0;window.tickTimer=setInterval(()=>window.ticks++,20);window.pending=host.render('timeout','tikz',source); }, endless);
  const timeout = await page.evaluate(() => window.pending);
  const ticks = await page.evaluate(() => { clearInterval(window.tickTimer);return window.ticks; });
  assert.match(timeout.error, /exceeded 10 seconds/); assert.ok(ticks > 100, `UI heartbeat continued (${ticks} ticks)`);
  const recovered = await render("after-timeout", "tikz", String.raw`\begin{document}\begin{tikzpicture}\draw (0,0) circle (1);\end{tikzpicture}\end{document}`);
  assert.ok(recovered.svg, JSON.stringify(recovered));
  await page.evaluate(() => host.enable('technicalDiagrams', false));
  assert.equal((await render("disabled-tikz", "tikz", examples.CircuitikZ[1])).raw, true);
  await page.evaluate(() => host.disable()); assert.equal(await page.evaluate(() => host.renders.size), 0);
  assert.equal(await page.evaluate(() => host.mounts.size), 0);
  assert.deepEqual(errors, []); assert.deepEqual(consoleErrors, []);
  assert.ok(network.every(url => url.startsWith(base + '/') || url.startsWith('data:')), `Unexpected network: ${network.filter(url => !url.startsWith(base + '/'))}`);
  const report = { timings, authoringProof, healingProof, diagnostic, chemicalLabels, sizingProof, wideProof, inkProof, switchedInk, overrideInk, paletteProof, initialColors, textColors, referenceProof, cachedMs: cached.ms, timeout, heartbeatTicks: ticks, recoveredMs: recovered.ms, fontProof, requests, network, errors, consoleErrors };
  fs.writeFileSync(path.join(evidence, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ evidence, timings: Object.fromEntries(Object.entries(timings).map(([name,result])=>[name,Math.round(result.ms)])), cachedMs: Math.round(cached.ms), timeoutMs: Math.round(timeout.ms), heartbeatTicks: ticks, recoveredMs: Math.round(recovered.ms), bundledFontRequests: fontProof.requests.length, requests: requests.length, pageErrors: errors.length }, null, 2));
}
try { await runBrowserTests(); }
finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
