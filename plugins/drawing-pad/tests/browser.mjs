import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import puppeteer from "puppeteer-core";

const root = fileURLToPath(new URL("../", import.meta.url)), repo = path.resolve(root, "../..");
const evidence = fs.mkdtempSync(path.join(os.tmpdir(), "lh-drawing-pad-browser-"));
const chrome = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const errors = [], denied = [], groups = [], requests = [];
let browser, server, page;
function group(label) { groups.push(label); console.log(`PASS ${label}`); }
try {
  await build({ absWorkingDir: root, entryPoints: ["tests/browser-fixture.mjs"], outfile: path.join(evidence, "fixture.js"), bundle: true,
    format: "esm", platform: "browser", target: "es2022", jsx: "automatic", alias: { "@": repo },
    define: { "process.env.NODE_ENV": '"production"' }, logLevel: "warning",
    banner: { js: 'globalThis.process ??= { env: { NODE_ENV: "production" } };' },
    plugins: [{ name: "discard-unused-node-only-barrel-import", setup(builder) {
      // Inject only the React hook's manager context; keep the actual host
      // dispatcher, shortcut resolver and Keyboard settings component intact.
      builder.onResolve({ filter: /^\.\/plugins$/ }, args => args.importer === path.join(repo, "components/plugin-shortcuts.tsx")
        ? { path: path.join(root, "tests/keyboard-context.mjs") } : undefined);
      if (process.argv.includes("--built")) builder.onResolve({ filter: /^\.\.\/src\/main\.ts$/ }, args =>
        args.importer === path.join(root, "tests/browser-fixture.mjs") ? { path: path.join(root, "dist/main.js") } : undefined);
      builder.onResolve({ filter: /^node:crypto$/ }, args => ({ path: args.path, external: true, sideEffects: false }));
    } }] });
  assert.doesNotMatch(fs.readFileSync(path.join(evidence, "fixture.js"), "utf8"), /(?:from\s*|import\s*)["']node:/, "the fixture must not retain any Node runtime import");
  const html = `<!doctype html><html class="dark"><head><meta charset="utf-8"><link rel="stylesheet" href="/plugin.css"><link rel="stylesheet" href="/katex/katex.min.css"><link rel="stylesheet" href="/app-math.css"><link rel="stylesheet" href="/styles/capture-parent.css"><style>
    html.dark{color-scheme:dark}html.light{color-scheme:light}
    *{box-sizing:border-box} body{margin:0;background:var(--background);color:var(--foreground);font-family:monospace} #bar{height:48px;display:flex;gap:12px;padding:8px 240px;background:var(--card)} button{font:inherit;font-size:12px;padding:6px 10px;background:var(--card);color:var(--foreground);border:1px solid var(--border);border-radius:6px;cursor:pointer} button[data-variant=secondary]{background:var(--border)}button:disabled{opacity:.4}button svg{display:block;width:16px;height:16px}input{background:var(--background);color:var(--foreground);border:1px solid var(--border)}
    #sidebar{position:fixed;left:0;top:48px;width:220px;bottom:0;background:var(--card)}#pad{position:fixed;left:220px;top:48px;right:0;bottom:0;background:var(--background)}#close-pad{position:absolute;right:12px;top:10px;z-index:10}#settings{position:fixed;inset:150px 300px;background:var(--card);z-index:50;padding:24px}.lh-prose{font-family:serif;font-size:16px;line-height:1.5}.lh-prose p{margin:0 0 8px}#settings[hidden]{display:none}
    /* Match Streamdown's code line layout without loading the host Tailwind stylesheet. */
    [data-streamdown="code-block-body"] code > span { display: block; }
    /* The session page's prose font split into unicode-range subsets as next/font serves it. */
    @font-face { font-family: "Fixture Prose"; src: url("/fonts/cmunbx.ttf") format("truetype"); unicode-range: U+0000-00FF; }
    @font-face { font-family: "Fixture Prose"; src: url("/fonts/cmunbx.ttf?subset=latin-ext") format("truetype"); unicode-range: U+0100-024F; }
    [data-session-surface] .lh-prose { font-family: "Fixture Prose", serif; }
    #registered-frame { position:fixed; inset:48px 0 0 220px; display:flex }
    #registered-frame main { position:relative; flex:1 }
    #registered-frame [data-right-panel] { position:relative; width:440px }
    #registered-frame [data-right-panel-mounts], #registered-frame [data-right-panel-entry], #registered-frame [data-page-surface-frame] { position:absolute; inset:0 }
    #registered-frame [data-page-widget-pin], #registered-frame [data-page-surface-corner-close] { position:absolute; top:8px; right:8px; z-index:2 }
    #registered-frame [data-page-widget-pin] { right:56px }
    #registered-frame [data-interaction-popup-host] { pointer-events:none }
    </style></head><body><div id="bar"><button id="draw">Loading</button><button id="settings-open">Settings</button></div><aside id="sidebar">Fixture sidebar</aside><div id="settings" hidden><label>Dark mode ink color <input id="dark-ink"></label><label>Light mode ink color <input id="light-ink"></label><label>Image scale (%) <input id="image-scale" type="number"></label><p id="setting-error"></p><button id="blur-target">Done editing</button></div><script type="module" src="/fixture.js"></script></body></html>`;
  server = http.createServer((request, response) => {
    const url = new URL(request.url, "http://fixture");
    let file, type;
    if (url.pathname === "/") { response.setHeader("content-type", "text/html"); response.end(html); return; }
    if (url.pathname === "/favicon.ico") { response.writeHead(204).end(); return; }
    if (url.pathname === "/app-math.css") {
      const css = fs.readFileSync(path.join(repo, "app/globals.css"), "utf8");
      const from = css.indexOf("/* Display math:"), to = css.indexOf("/* The adaptive question probe");
      if (from < 0 || to < from) { response.writeHead(500).end(); return; }
      response.setHeader("content-type", "text/css"); response.end(css.slice(from, to)); return;
    }
    if (url.pathname === "/styles/capture-parent.css") { response.setHeader("content-type", "text/css"); response.end('@import url("./nested/fonts.css");'); return; }
    if (url.pathname === "/styles/nested/fonts.css") { response.setHeader("content-type", "text/css"); response.end('@import url("./deeper.css"); .drawing-pad-reference{font-family:"Drawing Fixture, Nested",serif} @font-face{font-family:UnusedReference;src:url(../../forbidden-unused-font.woff2)}'); return; }
    if (url.pathname === "/styles/nested/deeper.css") { response.setHeader("content-type", "text/css"); response.end('@supports (font-family:serif){@media screen{@font-face{font-family:"Drawing Fixture, Nested";font-display:swap;src:url("../../fonts/cmunbx.ttf") format("truetype")}}}'); return; }
    if (url.pathname === "/fixture.js") { file = path.join(evidence, "fixture.js"); type = "text/javascript"; }
    else if (url.pathname === "/plugin.css") { file = path.join(root, "src/styles.css"); type = "text/css"; }
    else if (url.pathname === "/fonts/cmunbx.ttf") { file = path.join(repo, "public/fonts/cmunbx.ttf"); type = "font/ttf"; }
    else if (url.pathname.startsWith("/katex/")) {
      const suffix = decodeURIComponent(url.pathname.slice(7));
      file = path.resolve(repo, "node_modules/katex/dist", suffix);
      if (!file.startsWith(path.join(repo, "node_modules/katex/dist") + path.sep)) { response.writeHead(403).end(); return; }
      type = file.endsWith(".css") ? "text/css" : "font/woff2";
    }
    if (!file || !fs.existsSync(file)) { response.writeHead(404).end(); return; }
    response.setHeader("content-type", type); response.end(fs.readFileSync(file));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  if (process.argv.includes("--serve")) {
    console.log(`Drawing Pad interactive fixture: ${origin}`);
    await new Promise(resolve => { process.once("SIGINT", resolve); process.once("SIGTERM", resolve); });
  } else {
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, userDataDir: path.join(evidence, "profile"), args: ["--no-sandbox"],
    // Headless Chrome hides scrollbars, which would keep one out of the question pictures checked here.
    ignoreDefaultArgs: ["--hide-scrollbars"] });
  page = await browser.newPage(); await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "dark" }]);
  page.on("pageerror", error => errors.push(error.stack ?? String(error)));
  page.on("console", message => { if (message.type() === "error" && !message.text().includes("favicon.ico")) errors.push(message.text()); });
  await page.setRequestInterception(true);
  page.on("request", request => {
    const url = request.url(); requests.push(url);
    if (/^(data:|blob:)/.test(url) || (url.startsWith(origin + "/") && !url.includes("/api/"))) void request.continue();
    else { denied.push(url); void request.abort(); }
  });
  await page.goto(origin, { waitUntil: "networkidle0" });
  await page.waitForFunction(() => window.fixtureReady);
  const run = fn => page.evaluate(fn);
  const call = (method, ...args) => page.evaluate((method, args) => window.fixture[method](...args), method, args);
  const button = label => page.evaluate(label => [...document.querySelectorAll(".drawing-pad-tools button")].find(button => (button.getAttribute("aria-label") ?? button.textContent) === label)?.click(), label);
  const waitForSheet = () => page.waitForFunction(() => {
    const paper = document.querySelector(".drawing-pad-paper"), status = document.querySelector(".drawing-pad-status");
    if (status?.getAttribute("role") === "alert") throw new Error(status.textContent);
    return paper && !paper.hidden && status.hidden;
  }, { timeout: 30000 });
  const open = async () => { await page.click("#draw"); await waitForSheet(); };
  const close = () => page.keyboard.press("Escape");
  const ink = () => run(() => {
    const canvas = document.querySelector(".drawing-pad-ink"); if (!canvas) return 0;
    return canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data.filter((value, index) => index % 4 === 3 && value > 0).length;
  });
  const bg = () => run(() => document.querySelector(".drawing-pad-background")?.src);
  const stroke = async (offset = 0) => {
    const box = await (await page.$(".drawing-pad-ink")).boundingBox();
    await page.mouse.move(box.x + box.width * .3, box.y + box.height * (.7 + offset)); await page.mouse.down();
    await page.mouse.move(box.x + box.width * .5, box.y + box.height * (.75 + offset), { steps: 8 }); await page.mouse.up();
  };
  const label = () => run(() => document.querySelector("#draw").textContent);
  const selectedTool = () => run(() => document.querySelector('.drawing-pad-tools button[data-variant="secondary"]')?.getAttribute("aria-label"));
  const editButtons = () => run(() => ["Undo", "Clear"].map(name => {
    const button = [...document.querySelectorAll(".drawing-pad-tools button")]
      .find(button => (button.getAttribute("aria-label") ?? button.textContent) === name);
    return [button.disabled, getComputedStyle(button).opacity];
  }));
  const chord = async (key, shift = false, modifier = "Meta", commands) => {
    await page.keyboard.down(modifier); if (shift) await page.keyboard.down("Shift");
    await page.keyboard.press(key, commands ? { commands } : {}); if (shift) await page.keyboard.up("Shift"); await page.keyboard.up(modifier);
  };
  const setScale = async value => {
    await call("showSettings"); await page.$eval("#image-scale", field => { field.focus(); field.select(); });
    await page.keyboard.type(String(value)); await page.click("#blur-target");
    await page.waitForFunction(value => window.fixture.saved().imageScale === value, {}, value); await page.keyboard.press("Escape");
  };
  const setInk = async (mode, value) => {
    const selector = `#${mode}-ink`, key = `${mode}InkColor`;
    await call("showSettings"); await page.$eval(selector, field => { field.focus(); field.select(); });
    await page.keyboard.type(value); await page.click("#blur-target");
    await page.waitForFunction((key, value) => window.fixture.saved()[key] === value, {}, key, value.toLowerCase()); await page.keyboard.press("Escape");
  };
  const inkRGB = () => run(() => {
    const canvas = document.querySelector(".drawing-pad-ink"), pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i + 3] === 255) return [...pixels.slice(i, i + 3)];
    return [];
  });
  const images = result => result?.content?.images ?? result?.answer?.images ?? result?.answerImages ?? result?.submissionImages ?? [];
  const pngSize = data => page.evaluate(async data => { const image = new Image(); image.src = `data:image/png;base64,${data}`; await image.decode(); return [image.naturalWidth, image.naturalHeight]; }, data);
  const pose = (id, custom = false) => [{ role: "assistant", id: `m-${id}`, content: [{ type: "toolCall", id, name: custom ? "code_problem" : "problem", arguments: { modelSolution: "NEVER CAPTURE SOLUTION" } }] },
    { role: "toolResult", toolCallId: id, toolName: custom ? "code_problem" : "problem", ...(custom ? { details: { pluginProblem: { protocolVersion: 1, problemId: id, pluginId: "code", typeId: "example" } } } : {}) }];
  const occurrence = (id, custom = false) => ({ messageId: `m-${id}`, contentIndex: 0, toolCallId: id, toolName: custom ? "code_problem" : "problem" });
  const question = { type: "answer", available: true, revealed: true, expanded: true,
    question: { id: "q", kind: "quiz", question: "Find $x^2$ when $x=3$.", context: "A **read-only** reference.", mode: "single-select",
      options: [{ value: "b", label: "$9$" }, { value: "a", label: "$6$" }], occurrence: { messageId: "mq", contentIndex: 0, toolCallId: "q", toolName: "quiz" } },
    draft: { text: "NEVER CAPTURE LEARNER DRAFT", values: ["a"], thinking: "private thinking" } };
  assert.deepEqual((await call("actions")).map(action => [action.id, action.shortcut?.defaultBinding]),
    [["draw", "mod+shift+d"], ["undo", "mod+z"], ["toggle-pen-eraser", "mod+shift+e"], ["pen", undefined], ["eraser", undefined], ["hand", "mod+shift+h"],
    ["zoom-out", "-"], ["zoom-in", "="], ["zoom-reset", "0"]]);
  assert.deepEqual(await run(() => window.fixture.placement.sessions), ["teaching", "practice"]); assert.equal(await label(), "Draw");
  assert.equal(await run(() => window.fixture.saved().imageScale), 50);
  await setScale(100);

  const shown = () => page.$eval(".drawing-pad-background", image => !image.hidden && image.getBoundingClientRect().height > 0);
  const inkPixels = () => page.$eval(".drawing-pad-ink", canvas => canvas.toDataURL());
  const exported = async () => images(await call("submit", { accept: false }))[0].data;
  const toggle = async on => { await call("showQuestion", on); await waitForSheet(); };
  const noQuestionControl = async name => assert.deepEqual(await run(() => [...document.querySelectorAll(
    '.drawing-pad-root :is(button, input, label, [role="switch"])')].filter(control => control.getAttribute("role") === "switch" ||
    /question/i.test(`${control.getAttribute("aria-label")} ${control.title} ${control.textContent}`)).length), 0, `${name}: the pad has no Question control`);
  await call("navigate", "blank-by-default", "teaching", question); await open();
  assert.equal(await shown(), false, "the question is hidden until asked for");
  await noQuestionControl("question off");
  const far = await (await page.$(".drawing-pad-ink")).boundingBox();
  await page.mouse.move(far.x + far.width / 2, far.y + far.height / 2);
  for (let i = 0; i < 2; i++) {
    await page.mouse.down({ button: "right" }); await page.mouse.move(far.x + far.width / 2, far.y + far.height / 2 - 400, { steps: 6 });
    await page.mouse.up({ button: "right" }); await page.mouse.move(far.x + far.width / 2, far.y + far.height / 2);
  }
  await stroke();
  const inkAlone = await exported(), inkShown = await inkPixels();
  const inkAloneSize = await pngSize(inkAlone);
  assert.ok(inkAloneSize[0] < 500 && inkAloneSize[1] < 500, `a hidden question adds nothing to the image: ${inkAloneSize}`);
  await toggle(true);
  assert.equal(await run(() => window.fixture.saved().showQuestion), true);
  assert.equal(await inkPixels(), inkShown, "showing the question does not move the ink");
  const withQuestion = await pngSize(await exported());
  assert.ok(withQuestion[1] > 800, `a shown question is part of the image: ${withQuestion}`);
  await toggle(false);
  assert.equal(await inkPixels(), inkShown); assert.equal(await shown(), false); assert.equal(await exported(), inkAlone);
  await toggle(true); assert.equal(await shown(), true); await noQuestionControl("question on");
  group("the question is off by default with no control on the pad, and the Show question setting updates an open pad, moves no ink, and controls the submitted image");

  const waitForError = () => page.waitForFunction(() => document.querySelector('.drawing-pad-status[role="alert"]:not([hidden])'), { timeout: 30000 });
  const sendsNoQuestion = async message => { const size = await pngSize(await exported()); assert.ok(size[0] < 500 && size[1] < 500, `${message}: ${size}`); };
  const fail = value => page.evaluate(value => { window.fixture.failMarkdown = value; }, value);
  for (const shownAtOpen of [false, true]) {
    await call("showQuestion", shownAtOpen); await fail(true);
    await call("navigate", `unrenderable-${shownAtOpen}`, "teaching", question);
    const attempts = await run(() => window.fixture.markdownLog.length);
    await page.click("#draw"); if (shownAtOpen) await waitForError(); else await waitForSheet();
    await stroke(); assert.ok(await ink() > 100, "the pad draws without its question");
    const drawn = await inkPixels();
    await sendsNoQuestion("an unrendered question adds nothing");
    if (shownAtOpen) await toggle(false);
    else {
      assert.equal(await run(() => window.fixture.markdownLog.length), attempts, "a hidden question is not even rendered");
      await call("showQuestion", true); await waitForError();
      assert.equal(await inkPixels(), drawn); await sendsNoQuestion("a failed render adds nothing");
      await toggle(false);
    }
    await fail(false); await toggle(true);
    assert.equal(await shown(), true, "turning the question on again retries it"); assert.equal(await inkPixels(), drawn);
    assert.ok((await pngSize(await exported()))[0] > 600, "the recovered question is sent");
  }
  group("a question that cannot be rendered leaves a working pad, with it off or on, and can be retried without moving ink");

  await run(() => { window.fixture.holdMarkdown = true; });
  await call("navigate", "late-question", "teaching", question); await page.click("#draw");
  await page.waitForFunction(() => document.querySelector('.drawing-pad-reference [aria-busy="true"]'));
  await stroke(); const early = await inkPixels(); assert.equal(await shown(), false);
  await run(() => { window.fixture.holdMarkdown = false; window.fixture.releaseMarkdown(); }); await waitForSheet();
  assert.equal(await shown(), true); assert.equal(await inkPixels(), early);
  group("ink drawn while the question is still rendering stays put when it arrives");

  await call("navigate", "repaint-failure", "teaching", question); await open(); await stroke();
  await fail(true); await call("setTheme", "light"); await waitForError();
  await sendsNoQuestion("a question that failed to repaint is left out, and the ink still sends");
  await fail(false); await call("setTheme", "dark");
  group("a failed theme repaint of the question never blocks sending ink");

  await call("navigate", "dismissed-elsewhere", "teaching", question); await open(); await stroke();
  // Dismissed from another window: nothing runs in this pad, and the next send is a plain message.
  await call("setInput", { type: "text" });
  assert.equal(await shown(), true);
  await sendsNoQuestion("a teaching message never carries a question left on the sheet");
  group("after a question is dismissed elsewhere, a plain message carries no question picture");

  const practiceProblem = { type: "thinking", available: true, expanded: true, draft: { thinking: "" },
    problem: { statement: "Practice problem $3+3$.", occurrence: occurrence("concluded") } };
  await call("setHistory", "concluded-practice", pose("concluded"));
  await call("navigate", "concluded-practice", "practice", practiceProblem); await open(); await stroke(); await call("submit");
  await call("setHistory", "concluded-practice", [...pose("concluded"),
    { role: "assistant", id: "m-end", content: [{ type: "toolCall", id: "end", name: "conclude", arguments: {} }] },
    { role: "toolResult", toolCallId: "end", toolName: "conclude" }]);
  await call("setInput", { type: "text" }); await call("event", "turn-settled"); await stroke(-.1);
  assert.ok((await pngSize(await exported()))[0] > 600, "the practice problem stays with follow-up messages");
  group("after a practice problem concludes, a plain message with new ink still includes the problem");

  // Every later load has the question turned on, as the remaining checks are about it.
  await page.evaluateOnNewDocument(() => { window.fixtureShowQuestion = true; });
  await page.reload({ waitUntil: "networkidle0" }); await page.waitForFunction(() => window.fixtureReady);
  await setScale(100);
  group("public action placement, default 50 percent scale, and accepted scale preference changes");
  const pageStyles = () => run(() => {
    const seen = new Set(), sheets = [];
    const visit = sheet => {
      if (seen.has(sheet)) return; seen.add(sheet);
      sheets.push({ href: sheet.href, rules: [...sheet.cssRules].map(rule => rule.cssText) });
      for (const rule of sheet.cssRules) if (rule.type === CSSRule.IMPORT_RULE && rule.styleSheet) visit(rule.styleSheet);
    };
    for (const sheet of document.styleSheets) visit(sheet);
    return { sheets, body: getComputedStyle(document.body).backgroundColor, bar: getComputedStyle(document.querySelector("#bar")).backgroundColor };
  });
  const stylesBefore = await pageStyles();

  await call("navigate", "teach", "teaching", question); await open();
  assert.equal(await run(() => window.fixture.mathSeen), true); assert.equal(await ink(), 0);
  const texts = await run(() => window.fixture.markdownLog);
  assert.deepEqual(texts.slice(-4), [question.question.question, question.question.context, "$9$", "$6$"]);
  assert.equal(texts.join(" ").includes("NEVER CAPTURE"), false);
  const initialBackground = await bg(); assert.ok(initialBackground.startsWith("data:image/png;base64,"));
  const referenceMetrics = () => run(() => {
    const image = document.querySelector(".drawing-pad-background").getBoundingClientRect(), view = document.querySelector(".drawing-pad-ink").getBoundingClientRect();
    return { width: image.width, height: image.height, centerOffset: image.x + image.width / 2 - view.x - view.width / 2, bottomGap: view.bottom - image.bottom };
  });
  const initialReference = await referenceMetrics();
  assert.equal(initialReference.width, 670); assert.equal(initialReference.centerOffset, 0); assert.equal(initialReference.bottomGap, 56);
  group("normal native question-content width in a wide pad and a bottom-center anchor clear of the zoom buttons");
  await page.screenshot({ path: path.join(evidence, "question-sheet.png") });
  group("real host Markdown/KaTeX reference, exact option order, no learner drafts");
  assert.deepEqual(await pageStyles(), stylesBefore);
  const embeddedFonts = await call("fontCssProbe");
  assert.match(embeddedFonts, /Drawing Fixture, Nested/); assert.match(embeddedFonts, /data:font\/ttf;base64,/);
  assert.match(embeddedFonts, /font-display: swap/); assert.doesNotMatch(embeddedFonts, /UnusedReference|https?:|\.\.\//);
  assert.equal(requests.some(url => url.endsWith("/nested/fonts.css") && !url.includes("/styles/")), false);
  assert.equal(requests.some(url => url.endsWith("/forbidden-unused-font.woff2")), false);
  assert.deepEqual(await pageStyles(), stylesBefore);
  group("nested relative imports embed only used fonts without changing live CSS or dark page colors");
  const iconButtons = await run(() => [...document.querySelectorAll(".drawing-pad-tools button[aria-label]")].map(button => ({ name: button.getAttribute("aria-label"), title: button.title, text: button.textContent, svg: !!button.querySelector("svg") })));
  for (const name of ["Pen", "Eraser", "Hand", "Undo"]) assert.deepEqual(iconButtons.find(button => button.name === name), { name, title: name, text: "", svg: true });
  assert.equal(await run(() => [...document.querySelectorAll(".drawing-pad-tools button")].find(button => button.textContent === "Clear")?.querySelector("svg") === null), true);
  group("Pen/Eraser/Hand/Undo are accessible icon-only controls; Clear remains text");

  const toolbarLayout = await run(() => {
    const root = document.querySelector(".drawing-pad-root").getBoundingClientRect(), tools = document.querySelector(".drawing-pad-tools").getBoundingClientRect(), canvas = document.querySelector(".drawing-pad-ink"), rect = canvas.getBoundingClientRect();
    return { root: [root.x, root.y, root.width, root.height], canvas: [rect.x, rect.y, rect.width, rect.height], toolsWidth: tools.width,
      topFree: document.elementFromPoint(rect.right - 100, rect.top + 16) === canvas,
      paddingFree: document.elementFromPoint(tools.left + 2, tools.top + 2) === canvas };
  });
  assert.deepEqual(toolbarLayout.canvas, toolbarLayout.root); assert.ok(toolbarLayout.toolsWidth < toolbarLayout.canvas[2] / 2);
  assert.equal(toolbarLayout.topFree, true); assert.equal(toolbarLayout.paddingFree, true);
  const topCanvas = await (await page.$(".drawing-pad-ink")).boundingBox();
  await page.mouse.move(topCanvas.x + topCanvas.width - 220, topCanvas.y + 16); await page.mouse.down();
  await page.mouse.move(topCanvas.x + topCanvas.width - 100, topCanvas.y + 16, { steps: 6 }); await page.mouse.up();
  assert.ok(await ink() > 100, "the top strip outside the controls is drawable");
  await page.click('.drawing-pad-tools button[aria-label="Undo"]'); assert.equal(await ink(), 0);
  await page.mouse.click(topCanvas.x + 2, topCanvas.y + 2); assert.ok(await ink() > 0, "transparent toolbar padding passes pointer input through");
  await page.click('.drawing-pad-tools button[aria-label="Undo"]'); assert.equal(await ink(), 0);
  await page.click('.drawing-pad-tools button[aria-label="Hand"]'); assert.equal(await run(() => document.querySelector('.drawing-pad-tools button[aria-label="Hand"]').dataset.variant), "secondary");
  assert.equal(await ink(), 0, "clicking a tool does not also draw beneath it"); await page.click('.drawing-pad-tools button[aria-label="Pen"]');
  group("compact top-left controls reserve no row: full-surface top strip/padding draw while buttons remain clickable");

  await stroke(); const inkBefore = await ink(); assert.ok(inkBefore > 100); assert.equal(await label(), "Draw (unsent)");
  await close(); assert.equal(await page.$("#pad"), null); assert.equal(await run(() => window.fixture.attempts.length), 0);
  await open(); assert.equal(await bg(), initialBackground); assert.equal(await ink(), inkBefore);
  await page.click("#draw"); assert.equal(await page.$("#pad"), null); await open();
  group("mouse ink and button/Escape close preserve work without sending");

  const refused = await call("submit", { accept: false }); assert.equal(images(refused).length, 1); assert.equal(await ink(), inkBefore);
  assert.equal(await label(), "Draw (unsent)");
  const cancelled = await call("submit", { cancel: true }); assert.match(cancelled.error, /cancel/i); assert.equal(await ink(), inkBefore);
  const accepted = await call("submit"); assert.equal(images(accepted).length, 1); assert.equal(accepted.answer.text, "fixture answer");
  assert.match(images(accepted)[0].data, /^iVBORw0KGgo/); assert.equal(await ink(), 0); assert.equal(await label(), "Draw");
  const bitmap = await page.evaluate(async data => {
    const image = new Image(); image.src = `data:image/png;base64,${data}`; await image.decode();
    const canvas = document.createElement("canvas"); canvas.width = image.width; canvas.height = image.height;
    const c = canvas.getContext("2d"); c.drawImage(image, 0, 0); const p = c.getImageData(0, 0, canvas.width, canvas.height).data;
    let referencePixels = 0, whitePixels = 0, toolbarPixels = 0;
    for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
      const i = (y * canvas.width + x) * 4, nonBackground = p[i] !== 20 || p[i + 1] !== 20 || p[i + 2] !== 20;
      if (y < 24 && nonBackground) toolbarPixels++;
      if (y >= 24 && nonBackground && !(p[i] === 255 && p[i + 1] === 255 && p[i + 2] === 255)) referencePixels++;
      if (p[i] === 255 && p[i + 1] === 255 && p[i + 2] === 255 && p[i + 3] === 255) whitePixels++;
    }
    return { referencePixels, whitePixels, toolbarPixels };
  }, images(accepted)[0].data);
  assert.ok(bitmap.referencePixels > 100); assert.ok(bitmap.whitePixels > 100); assert.equal(bitmap.toolbarPixels, 0);
  group("teaching refusal/cancel retention, real PNG export, acceptance clears");

  await stroke(); await call("submit", { defer: true }); await stroke(-.2); const newer = await ink(); await call("ack");
  assert.equal(await ink(), newer); assert.equal(await label(), "Draw (unsent)");
  await call("navigate", "other", "teaching"); assert.equal(await label(), "Draw"); await open(); assert.equal(await ink(), 0); await stroke();
  await call("navigate", "teach", "teaching", question); assert.equal(await label(), "Draw (unsent)"); await open(); assert.equal(await ink(), newer);
  group("late acknowledgments cannot erase newer work; navigation isolates sessions");

  await button("Clear"); assert.equal(await ink(), 0); await stroke();
  await button("Eraser"); await stroke(); assert.equal(await ink(), 0); assert.equal(await label(), "Draw");
  const empty = await call("submit", { accept: false }); assert.equal(images(empty).length, 0);
  await button("Undo"); assert.ok(await ink() > 0);
  await page.focus(".drawing-pad-viewport"); await page.keyboard.down("Control"); await page.keyboard.press("z"); await page.keyboard.up("Control"); assert.equal(await ink(), 0);
  group("whole-stroke erase, full erasure sends nothing, Undo and local keyboard Undo");

  await button("Pen"); const beforeTouch = await ink();
  await run(() => { const canvas = document.querySelector(".drawing-pad-ink"), rect = canvas.getBoundingClientRect();
    canvas.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 900, pointerType: "touch", button: 0, buttons: 1, pressure: .8, clientX: rect.x + 100, clientY: rect.y + 100 })); });
  assert.equal(await ink(), beforeTouch);
  await page.mouse.click(700, 700, { button: "right" }); assert.equal(await ink(), beforeTouch);
  const cdp = await page.createCDPSession(); const box = await (await page.$(".drawing-pad-ink")).boundingBox();
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x + 150, y: box.y + 300, pointerType: "pen", force: 0 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: box.x + 150, y: box.y + 300, button: "left", buttons: 1, pointerType: "pen", force: .8 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x + 350, y: box.y + 350, buttons: 1, pointerType: "pen", force: .8 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: box.x + 350, y: box.y + 350, button: "left", pointerType: "pen", force: 0 });
  assert.ok(await ink() > beforeTouch); await cdp.detach();
  group("touch and stationary right-click add no ink; browser-generated pressure-pen input draws");

  await button("Clear"); await stroke(); const originalPen = await ink();
  await run(() => document.querySelector(".drawing-pad-ink").addEventListener("pointerdown", event => { window.fixture.lastPenId = event.pointerId; }, { once: true }));
  const stylus = await page.createCDPSession(), penBox = await (await page.$(".drawing-pad-ink")).boundingBox();
  await stylus.send("Input.dispatchMouseEvent", { type: "mousePressed", x: penBox.x + penBox.width * .3, y: penBox.y + penBox.height * .7, button: "left", buttons: 1, pointerType: "pen", force: 0 });
  assert.equal(await ink(), originalPen, "zero-pressure contact is hover");
  assert.deepEqual(await editButtons(), [[true, "1"], [true, "1"]], "buttons lock as soon as the pen owns the pointer, even before ink starts");
  await run(() => {
    const canvas = document.querySelector(".drawing-pad-ink"), r = canvas.getBoundingClientRect(), pointerId = window.fixture.lastPenId;
    canvas.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId, pointerType: "pen", pressure: .8, buttons: 32, button: 5, clientX: r.x + r.width * .4, clientY: r.y + r.height * .725 }));
  });
  // Live eraser previews repaint once per animation frame.
  await run(() => new Promise(resolve => requestAnimationFrame(() => resolve())));
  assert.equal(await ink(), 0, "held eraser bit removes the entire intersected stroke");
  await run(() => {
    const canvas = document.querySelector(".drawing-pad-ink"), r = canvas.getBoundingClientRect(), pointerId = window.fixture.lastPenId;
    canvas.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId, pointerType: "pen", pressure: .8, buttons: 1, button: 5, clientX: r.x + r.width * .7, clientY: r.y + r.height * .3 }));
  });
  assert.ok(await ink() > 0, "releasing the held eraser returns to Pen despite button=5");
  const beforeHover = await ink();
  await run(() => {
    const canvas = document.querySelector(".drawing-pad-ink"), r = canvas.getBoundingClientRect(), pointerId = window.fixture.lastPenId;
    canvas.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId, pointerType: "pen", pressure: 0, buttons: 1, clientX: r.x + r.width * .9, clientY: r.y + r.height * .3 }));
  });
  assert.equal(await ink(), beforeHover, "hover never joins distant pen points");
  await stylus.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: penBox.x + penBox.width * .9, y: penBox.y + penBox.height * .3, button: "left", pointerType: "pen", force: 0 });
  await stylus.detach(); await button("Undo"); assert.equal(await ink(), 0); await button("Undo"); assert.equal(await ink(), originalPen);
  group("zero-pressure hover and held/released stylus eraser preserve complete-stroke Undo");

  await call("setHistory", "practice", pose("p1"));
  const problem = { type: "thinking", expanded: true, problem: { statement: "Compute $\\frac{1}{2}+\\frac{1}{2}$.", occurrence: occurrence("p1") }, draft: { thinking: "" } };
  await call("navigate", "practice", "practice", problem); await open(); await stroke(); const practiceInk = await ink();
  let result = await call("submit"); assert.equal(images(result).length, 1); assert.equal(await ink(), practiceInk); assert.equal(await label(), "Draw");
  result = await call("submit"); assert.equal(images(result).length, 0); assert.equal(await ink(), practiceInk);
  await button("Clear"); assert.equal(await ink(), 0); assert.equal(await label(), "Draw");
  assert.equal(images(await call("submit")).length, 0, "a cleared board has no image");
  await button("Undo"); assert.equal(await ink(), practiceInk); assert.equal(await label(), "Draw");
  assert.equal(images(await call("submit")).length, 0, "Undo restores the acknowledged board without resending");
  await stroke(-.2); result = await call("submit"); assert.equal(images(result).length, 1); assert.ok(await ink() > practiceInk);
  result = await call("submit"); assert.equal(images(result).length, 0);
  group("practice retains board/undo across submissions and sends only changed images");

  const retained = await ink(), history = [...pose("p1"), { role: "assistant", id: "mc", content: [{ type: "toolCall", id: "c", name: "conclude", arguments: { outcome: "correct" } }] },
    { role: "toolResult", toolCallId: "c", toolName: "conclude" }];
  await call("setHistory", "practice", history); await call("setInput", { type: "text" }); await call("event", "turn-settled");
  await page.waitForNetworkIdle(); assert.equal(await ink(), retained); assert.ok(await page.$("#pad"));
  history.push({ role: "custom", customType: "problem-dismissed" }); await call("setHistory", "practice", history); await call("event", "record-changed");
  await page.waitForNetworkIdle(); assert.equal(await ink(), retained);
  await stroke(-.4); result = await call("submit"); assert.equal(images(result).length, 1); assert.ok(await ink() > retained);
  await call("event", "turn-settled"); await page.waitForNetworkIdle(); assert.ok(await page.$("#pad"));
  group("conclusion/dismissal/settlement retain the sheet; post-problem chat can send changes");

  const failed = [...history, ...pose("bad")]; failed.at(-1).isError = true;
  await call("setHistory", "practice", failed); await call("event", "turn-settled"); await page.waitForNetworkIdle(); assert.ok(await page.$("#pad"));
  const p2 = { ...problem, problem: { statement: "A genuinely new problem $2+2$.", occurrence: occurrence("p2") } };
  await call("setHistory", "practice", [...history, ...pose("p2")]); await call("setInput", p2); await call("event", "turn-settled");
  await page.waitForFunction(() => !document.querySelector("#pad")); assert.equal(await label(), "Draw");
  await open(); assert.equal(await ink(), 0); assert.ok((await run(() => window.fixture.markdownLog)).includes(p2.problem.statement));
  group("failed poses retain work; an accepted new problem closes/resets and reopens fresh");

  await stroke(); await call("submit"); await setInk("dark", "#12AB34");
  assert.equal(await label(), "Draw (unsent)");
  assert.deepEqual(await inkRGB(), [18, 171, 52]);
  await call("showSettings"); await page.$eval("#dark-ink", field => { field.focus(); field.select(); }); await page.keyboard.type("#abc"); await page.click("#blur-target");
  assert.equal(await run(() => window.fixture.saved().darkInkColor), "#12ab34"); assert.match(await run(() => document.querySelector("#setting-error").textContent), /six-digit/);
  await call("notifySettings", { revision: 0, darkInkColor: "#ffffff", lightInkColor: "#000000", imageScale: 50 });
  assert.deepEqual(await inkRGB(), [18, 171, 52]); assert.equal(await run(() => window.fixture.saved().darkInkColor), "#12ab34");
  await page.keyboard.press("Escape");
  group("hex setting validates, normalizes and recolors retained ink as a new practice change");

  const bgBeforeResize = await bg();
  const referenceSize = () => run(() => { const r = document.querySelector(".drawing-pad-background").getBoundingClientRect(); return [r.width, r.height]; });
  const referenceDimensions = await referenceSize();
  await page.setViewport({ width: 1000, height: 700, deviceScaleFactor: 1 });
  await page.waitForFunction(() => document.querySelector(".drawing-pad-ink").width === document.querySelector(".drawing-pad-viewport").clientWidth);
  assert.equal(await bg(), bgBeforeResize); assert.deepEqual(await referenceSize(), referenceDimensions);
  assert.equal((await referenceMetrics()).bottomGap, 56); assert.equal((await referenceMetrics()).centerOffset, 0);
  assert.deepEqual(await run(() => { const c = document.querySelector(".drawing-pad-ink"), r = c.getBoundingClientRect(), v = document.querySelector(".drawing-pad-viewport"); return [r.width / c.width, r.height / c.height, r.width === v.clientWidth, r.height === v.clientHeight]; }), [1, 1, true, true]);
  await stroke(-.2);
  await page.setViewport({ width: 1600, height: 900, deviceScaleFactor: 1 });
  await page.waitForFunction(() => document.querySelector(".drawing-pad-ink").width === document.querySelector(".drawing-pad-viewport").clientWidth);
  assert.deepEqual(await referenceSize(), referenceDimensions); assert.equal(await bg(), bgBeforeResize);
  assert.equal((await referenceMetrics()).bottomGap, 56);
  group("narrowing and widening resize only the viewport bitmap, retaining the bottom anchor without scaling");

  await page.setViewport({ width: 700, height: 650, deviceScaleFactor: 1 });
  await call("navigate", "fixed-width-narrow", "teaching", question); await open();
  const narrowReference = await referenceMetrics();
  assert.equal(narrowReference.width, 456, "a new sheet in a narrow pad wraps the question to it"); assert.equal(narrowReference.centerOffset, 0);
  assert.equal(narrowReference.bottomGap, 56);
  await page.setViewport({ width: 1600, height: 900, deviceScaleFactor: 1 });
  await page.waitForFunction(() => document.querySelector(".drawing-pad-background").getBoundingClientRect().width === 670);
  assert.equal(await bg(), initialBackground, "an untouched sheet is wrapped again when its pad changes width");
  await call("navigate", "practice", "practice", p2); await open();
  group("a question wraps to its pad, up to the native content width, and re-wraps while there is no ink");

  await close();
  const p3 = { ...problem, problem: { statement: "New after a missed notification $3+3$.", occurrence: occurrence("p3") } };
  await call("setHistory", "practice", [...history, ...pose("p2"), { role: "assistant", id: "mc2", content: [{ type: "toolCall", id: "c2", name: "conclude", arguments: {} }] },
    { role: "toolResult", toolCallId: "c2", toolName: "conclude" }, ...pose("p3")]);
  await call("setInput", p3); await call("resync"); await page.waitForNetworkIdle(); await open(); assert.equal(await ink(), 0);
  assert.ok((await run(() => window.fixture.markdownLog)).includes(p3.problem.statement));
  group("resync observes new accepted problems while the pad is closed");

  await call("navigate", "hidden", "teaching", { ...question, revealed: false }); const logBefore = (await run(() => window.fixture.markdownLog)).length;
  await open(); assert.equal((await run(() => window.fixture.markdownLog)).length, logBefore); await stroke();
  const blankBackground = await bg(); await close(); await call("setInput", question); await open(); assert.equal(await bg(), blankBackground);
  await button("Clear"); await close(); await open(); assert.ok((await run(() => window.fixture.markdownLog)).length > logBefore);
  assert.notEqual(await bg(), blankBackground, "closing after Clear captures the newly revealed reference");
  assert.equal(await ink(), 0); assert.deepEqual(await editButtons(), [[true, "0.4"], [true, "0.4"]], "a fresh sheet cannot Undo the old Clear");
  group("unrevealed checks start blank; existing ink freezes the original blank reference until close after Clear");

  await call("navigate", "custom", "teaching", { type: "plugin-question-answer", question: { occurrence: occurrence("q-custom"), questionId: "custom" } });
  await open(); await stroke(); result = await call("submit"); assert.equal(result.answer, false); assert.equal(result.answerImages.length, 1); assert.equal(await ink(), 0);
  const customPose = pose("pc", true); await call("setHistory", "custom-practice", customPose);
  await call("navigate", "custom-practice", "practice", { type: "plugin-problem-submission", problem: { problemId: "pc", occurrence: occurrence("pc", true) } });
  await open(); await stroke(); result = await call("submit"); assert.equal(result.submission, 0); assert.equal(result.submissionImages.length, 1); assert.ok(await ink() > 0);
  result = await call("submit"); assert.equal(result.submissionImages.length, 0);
  group("custom questions/problems stay blank and preserve falsy JSON with native image channels");

  await stroke(-.2); await run(() => { window.fixture.failLifecycle = true; });
  const syncFailure = await call("submit"); assert.match(syncFailure.error, /lifecycle/); assert.equal(await label(), "Draw (unsent)");
  await run(() => { window.fixture.failLifecycle = false; }); await call("submit"); assert.equal(await label(), "Draw");
  group("lifecycle read refusal fails closed and retains pending practice changes");

  await call("setHistory", "export-race", pose("race1"));
  await call("navigate", "export-race", "practice", { ...problem, problem: { statement: "Export race $1+1$.", occurrence: occurrence("race1") } });
  await open(); await stroke(-.35); await run(() => { window.fixture.holdDecode = true; window.fixture.pendingSubmission = window.fixture.submit(); });
  await page.waitForFunction(() => window.fixture.pendingDecodes() > 0);
  await call("setHistory", "export-race", [...pose("race1"), { role: "assistant", id: "mcc", content: [{ type: "toolCall", id: "cc", name: "conclude", arguments: {} }] },
    { role: "toolResult", toolCallId: "cc", toolName: "conclude" }, ...pose("race2")]);
  await call("setInput", { ...problem, problem: { statement: "Next problem $2+2$.", occurrence: occurrence("race2") } });
  await call("event", "turn-settled"); await page.waitForFunction(() => !document.querySelector("#pad"));
  await run(() => { window.fixture.holdDecode = false; window.fixture.releaseDecodes(); });
  const staleExport = await run(() => window.fixture.pendingSubmission); assert.match(staleExport.error, /sheet was reset/);
  await open(); assert.equal(await ink(), 0); await stroke(); result = await call("submit"); assert.equal(images(result).length, 1);
  group("a new accepted problem during async export cannot deliver the previous problem's drawing");

  await page.screenshot({ path: path.join(evidence, "retained-practice-sheet.png") });

  await call("navigate", "pending-capture", "teaching", question); await run(() => { window.fixture.holdMarkdown = true; });
  await page.click("#draw"); await page.waitForFunction(() => document.querySelector('.drawing-pad-reference [aria-busy="true"]'));
  assert.equal(await run(() => document.querySelector(".drawing-pad-paper").hidden), false, "the paper does not wait for the question");
  assert.match(await run(() => document.querySelector(".drawing-pad-status").textContent), /Preparing the question/);
  await close(); await run(() => { window.fixture.holdMarkdown = false; window.fixture.releaseMarkdown(); });
  await run(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.$("#pad"), null); await open(); assert.equal(await ink(), 0);
  group("closing a pending capture cancels readiness observers and cannot resurrect the pad");

  const diagram = { ...question, question: { ...question.question, kind: "explain", mode: "text", context: undefined, options: [],
    question: "Read this diagram.\\n\\n```mermaid\\ngraph TD; A[ORANGE_NODE]-->B[APPLE_NODE];\\n```".replaceAll("\\n", "\n") } };
  await call("navigate", "diagram", "teaching", diagram); await open(); assert.equal(await run(() => window.fixture.diagramSeen), true);
  await page.screenshot({ path: path.join(evidence, "diagram-sheet.png") });
  group("capture waits for the actual asynchronous host Mermaid renderer");

  const codeLines = Array.from({ length: 39 }, (_, line) => `value_${line} = ${line}`);
  // Only this last line reaches the sampled columns, well before the right edge.
  codeLines.push(`value_39 = "${"M".repeat(28)}"`);
  const longCode = { ...diagram, question: { ...diagram.question,
    question: `Read this code.\n\n\`\`\`python\n${codeLines.join("\n")}\n\`\`\`` } };
  await call("navigate", "long-code", "teaching", longCode); await open();
  assert.ok((await referenceSize())[1] > 600, "the reference uses the code block's full height, not its offscreen placeholder");
  const tailPixels = await run(async () => {
    const image = document.querySelector(".drawing-pad-background"); await image.decode();
    const canvas = document.createElement("canvas"); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d"); context.drawImage(image, 0, 0);
    // Count bright glyph pixels near the bottom of the fixture's dark reference.
    const pixels = context.getImageData(150, canvas.height - 40, 85, 38).data;
    return pixels.filter((red, i) => i % 4 === 0 && Math.max(red, pixels[i + 1], pixels[i + 2]) > 100).length;
  });
  assert.ok(tailPixels > 30, "the final source line is painted into the frozen PNG, not just allocated space");
  group("long code blocks freeze at full height with the last line visible");

  await call("navigate", "mount-replay", "teaching", question);
  await run(() => { window.fixture.replayOnOpen = true; });
  const mountsBefore = await run(() => window.fixture.contentMounts);
  await page.click("#draw");
  await run(() => new Promise(resolve => requestAnimationFrame(resolve)));
  assert.ok(await page.$("#pad"), "late cleanup from the first mount must not close its synchronous replacement");
  await waitForSheet(); await run(() => { window.fixture.replayOnOpen = false; });
  assert.equal(await run(() => window.fixture.contentMounts), mountsBefore + 2);
  assert.equal(await run(() => document.querySelectorAll(".drawing-pad-root").length), 1);
  group("initial development-mode mount/abort/remount survives delayed cleanup registration");

  await stroke(); const replayInk = await ink(), replayBackground = await bg();
  await call("replayContent"); await waitForSheet();
  assert.equal(await ink(), replayInk); assert.equal(await bg(), replayBackground); assert.equal(await label(), "Draw (unsent)");
  await button("Undo"); assert.equal(await ink(), 0);
  group("replaying a mounted sheet preserves frozen reference, ink and editable Undo history");

  assert.deepEqual(await editButtons(), [[true, "0.4"], [true, "0.4"]], "empty history remains visibly disabled");
  await stroke(); const committedInk = await ink();
  const available = await editButtons();
  assert.deepEqual(available, [[false, "1"], [false, "1"]]);
  const heldBox = await (await page.$(".drawing-pad-ink")).boundingBox();
  await page.mouse.move(heldBox.x + heldBox.width * .3, heldBox.y + heldBox.height * .6); await page.mouse.down();
  await page.mouse.move(heldBox.x + heldBox.width * .5, heldBox.y + heldBox.height * .65, { steps: 4 });
  assert.deepEqual(await editButtons(), [[true, "1"], [true, "1"]], "Undo and Clear remain disabled without fading during a stroke");
  // Bypass the native disabled click suppression to check the handler guards too.
  await run(() => {
    for (const button of document.querySelectorAll(".drawing-pad-tools button")) {
      if (button.getAttribute("aria-label") === "Undo" || button.textContent === "Clear") button.dispatchEvent(new MouseEvent("click"));
    }
  });
  await page.mouse.up();
  assert.deepEqual(await editButtons(), available, "both commands are available again after release");
  assert.ok(await ink() > committedInk, "the held stroke still commits");
  await button("Undo"); assert.equal(await ink(), committedInk, "neither blocked command removed the earlier stroke");
  await button("Clear"); assert.equal(await ink(), 0);
  assert.deepEqual(await editButtons(), [[false, "1"], [true, "0.4"]], "Clear disables itself; Undo stays available");
  await button("Undo"); assert.equal(await ink(), committedInk, "Undo brings the cleared ink back");
  assert.deepEqual(await editButtons(), available, "both commands are available again after undoing Clear");
  await button("Undo"); assert.equal(await ink(), 0);
  assert.deepEqual(await editButtons(), [[true, "0.4"], [true, "0.4"]], "an empty history restores the normal disabled appearance");
  group("Undo and Clear stay visually steady but disabled during a stroke");

  const firstPen = await page.createCDPSession();
  const firstPenX = heldBox.x + heldBox.width * .3, firstPenY = heldBox.y + heldBox.height * .6;
  const emptyButtons = await editButtons();
  await firstPen.send("Input.dispatchMouseEvent", { type: "mousePressed", x: firstPenX, y: firstPenY, button: "left", buttons: 1, pointerType: "pen", force: .7 });
  await firstPen.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: firstPenX + 40, y: firstPenY + 10, buttons: 1, pointerType: "pen", force: .5 });
  assert.deepEqual(await editButtons(), emptyButtons, "the first live stroke does not brighten Undo or Clear");
  await firstPen.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: firstPenX + 50, y: firstPenY + 12, buttons: 1, pointerType: "pen", force: 0 });
  assert.equal(await label(), "Draw (unsent)", "zero pressure committed the first segment before release");
  assert.deepEqual(await editButtons(), emptyButtons, "a mid-gesture commit does not brighten the still-disabled controls");
  await firstPen.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: firstPenX + 60, y: firstPenY + 14, buttons: 1, pointerType: "pen", force: .7 });
  assert.deepEqual(await editButtons(), emptyButtons, "resuming pressure does not change the toolbar appearance");
  await firstPen.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: firstPenX + 60, y: firstPenY + 14, button: "left", pointerType: "pen", force: 0 });
  await firstPen.detach();
  assert.deepEqual(await editButtons(), available, "release enables and brightens Undo and Clear");
  await button("Clear"); assert.equal(await ink(), 0);
  group("a pressure gap during the first pen gesture keeps editing controls dim until release");

  const activeBox = await (await page.$(".drawing-pad-ink")).boundingBox();
  const clearedButtons = [[false, "1"], [true, "0.4"]], lockedClearedButtons = [[true, "1"], [true, "0.4"]];
  await page.mouse.move(activeBox.x + activeBox.width * .3, activeBox.y + activeBox.height * .7);
  await page.mouse.down({ button: "right" });
  assert.deepEqual(await editButtons(), lockedClearedButtons, "panning after Clear must not brighten Clear");
  await page.mouse.up({ button: "right" }); assert.deepEqual(await editButtons(), clearedButtons);
  await page.mouse.down();
  await page.mouse.move(activeBox.x + activeBox.width * .5, activeBox.y + activeBox.height * .75, { steps: 8 });
  assert.deepEqual(await editButtons(), lockedClearedButtons, "drawing after Clear must not brighten Clear before release");
  await page.mouse.up(); assert.deepEqual(await editButtons(), available);
  await button("Undo"); assert.equal(await ink(), 0); assert.deepEqual(await editButtons(), clearedButtons);
  group("a cleared sheet maintains each button's pre-gesture opacity during pan and drawing");
  await page.mouse.move(activeBox.x + activeBox.width * .3, activeBox.y + activeBox.height * .7); await page.mouse.down();
  await page.mouse.move(activeBox.x + activeBox.width * .5, activeBox.y + activeBox.height * .75, { steps: 8 });
  await call("replayContent"); await page.mouse.up(); await waitForSheet(); assert.ok(await ink() > 100);
  await page.click("#close-pad"); assert.equal(await page.$("#pad"), null); await open(); assert.ok(await ink() > 100);
  await call("navigate", "after-replay", "teaching", question); await open();
  await close(); assert.equal(await page.$("#pad"), null); await open(); assert.equal(await ink(), 0);
  assert.equal(await run(() => document.querySelectorAll(".drawing-pad-root").length), 1);
  group("active-stroke replay flushes work while real X/Escape/navigation still close and reopen cleanly");

  await call("navigate", "unbounded-world", "teaching", question); await open(); await stroke();
  const initialWorldImage = images(await call("submit", { accept: false }))[0].data;
  const panBy = async (dx, dy, mouseButton = "left") => {
    const box = await (await page.$(".drawing-pad-ink")).boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y); await page.mouse.down({ button: mouseButton });
    await page.mouse.move(x + dx, y + dy, { steps: 6 }); await page.mouse.up({ button: mouseButton });
  };
  const refPosition = () => run(() => { const r = document.querySelector(".drawing-pad-background").getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; });
  const worldReference = await refPosition(); await button("Hand"); await panBy(200, -100);
  const movedReference = await refPosition();
  assert.deepEqual(movedReference, [worldReference[0] + 200, worldReference[1] - 100, worldReference[2], worldReference[3]]);
  await page.setViewport({ width: 1400, height: 800, deviceScaleFactor: 1 });
  await page.waitForFunction(() => document.querySelector(".drawing-pad-ink").width === document.querySelector(".drawing-pad-viewport").clientWidth);
  assert.deepEqual(await refPosition(), [movedReference[0] - 100, movedReference[1] - 100, movedReference[2], movedReference[3]]);
  assert.equal((await referenceMetrics()).centerOffset, 200); assert.equal((await referenceMetrics()).bottomGap, 156);
  assert.equal(images(await call("submit", { accept: false }))[0].data, initialWorldImage);
  await page.setViewport({ width: 1600, height: 900, deviceScaleFactor: 1 });
  await page.waitForFunction(() => document.querySelector(".drawing-pad-ink").width === document.querySelector(".drawing-pad-viewport").clientWidth);
  assert.deepEqual(await refPosition(), movedReference);
  group("bottom-center resize preserves the exact Hand-pan offset and exported content");
  assert.equal(images(await call("submit", { accept: false }))[0].data, initialWorldImage);
  await close(); await open(); assert.deepEqual(await refPosition(), movedReference);
  await call("replayContent"); await waitForSheet(); assert.deepEqual(await refPosition(), movedReference);
  assert.equal(images(await call("submit", { accept: false }))[0].data, initialWorldImage);
  await panBy(-200, 100);
  for (let i = 0; i < 4; i++) await panBy(400, 0);
  assert.equal(await ink(), 0); assert.equal(await label(), "Draw (unsent)");
  assert.equal(images(await call("submit", { accept: false }))[0].data, initialWorldImage, "off-screen ink is still exported");
  await button("Pen"); await stroke();
  const expandedImage = images(await call("submit", { accept: false }))[0].data; assert.notEqual(expandedImage, initialWorldImage);
  const expandedSize = await pngSize(expandedImage);
  assert.equal(Math.max(...expandedSize), 2000); assert.ok(Math.min(...expandedSize) > 0);
  await button("Eraser"); await stroke(); assert.equal(images(await call("submit", { accept: false }))[0].data, initialWorldImage);
  await button("Undo"); assert.equal(images(await call("submit", { accept: false }))[0].data, expandedImage);
  group("remote ink erases/undoes at fixed scale and a large complete crop downsamples to 2000 pixels");
  await button("Hand"); for (let i = 0; i < 4; i++) await panBy(-400, 0);
  assert.ok(await ink() > 0); assert.equal(images(await call("submit", { accept: false }))[0].data, expandedImage);
  await button("Clear"); assert.equal(await ink(), 0); assert.equal(images(await call("submit", { accept: false })).length, 0);
  await button("Pen");
  group("Hand translates reference and ink together; camera survives close/remount without changing exported bytes");
  group("work beyond the original window remains editable/exportable and crop is independent of the camera");

  await call("navigate", "minimal-blank", "teaching", { type: "text" }); await open(); await page.click(".drawing-pad-ink");
  const dotImage = images(await call("submit", { accept: false }))[0].data;
  assert.deepEqual(await pngSize(dotImage), [52, 52], "one dot plus the existing 24px padding, not a viewport-sized PNG");
  await call("submit", { defer: true }); await button("Hand"); await panBy(400, 100);
  assert.equal(images(await call("submit", { accept: false }))[0].data, dotImage);
  await call("ack"); assert.equal(await ink(), 0); assert.equal(await label(), "Draw");
  group("blank sheets export only ink bounds; panning cannot invalidate a pending teaching acceptance");

  await call("navigate", "focus-after-empty", "teaching", question); await open();
  const clickTool = async label => {
    const handle = await page.evaluateHandle(label => [...document.querySelectorAll(".drawing-pad-tools button")]
      .find(button => (button.getAttribute("aria-label") ?? button.textContent) === label), label);
    await handle.asElement().click();
  };
  const focused = () => run(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.className);
  await stroke(); await stroke(.05); await page.focus('.drawing-pad-tools button[aria-label="Undo"]'); await page.keyboard.press("Enter");
  assert.equal(await focused(), "Undo", "an Undo that leaves ink keeps keyboard focus on Undo");
  await clickTool("Undo"); assert.equal(await focused(), "Drawing sheet");
  await chord("h", true); assert.equal(await selectedTool(), "Hand"); await button("Pen");
  await stroke(); const beforeClear = await ink(); await clickTool("Clear"); assert.equal(await focused(), "Drawing sheet");
  await chord("z"); assert.equal(await ink(), beforeClear, "Mod+Z immediately after Clear brings the ink back without refocusing");
  await clickTool("Clear"); assert.equal(await focused(), "Drawing sheet");
  await chord("e", true); assert.equal(await selectedTool(), "Eraser"); await button("Pen");
  await call("navigate", "focus-after-key-undo", "teaching", question); await open();
  await stroke(); await stroke(.05); await clickTool("Undo"); assert.equal(await focused(), "Undo");
  await chord("z"); assert.equal(await ink(), 0); assert.equal(await focused(), "Drawing sheet", "Undo emptied from the keyboard while its button has focus");
  group("Undo/Clear keep focus while enabled and hand it to the sheet once they disable themselves, so shortcuts keep working");

  await call("navigate", "zoom", "teaching", question); await open(); await stroke();
  const zoomImage = images(await call("submit", { accept: false }))[0].data, zoomInk = await ink(), unzoomed = await refPosition();
  const zoomArea = await (await page.$(".drawing-pad-ink")).boundingBox();
  const zx = zoomArea.x + zoomArea.width / 2, zy = zoomArea.y + zoomArea.height / 2;
  const nextFrame = () => page.evaluate(() => new Promise(requestAnimationFrame));
  const wheel = async (init, times = 1) => {
    await page.evaluate((init, times, x, y) => {
      const viewport = document.querySelector(".drawing-pad-viewport");
      for (let i = 0; i < times; i++) viewport.dispatchEvent(new WheelEvent("wheel", { clientX: x, clientY: y, bubbles: true, cancelable: true, ...init }));
    }, init, times, zx, zy);
    await nextFrame();
  };
  const zoomedAround = zoom => [zx - (zx - unzoomed[0]) * zoom, zy - (zy - unzoomed[1]) * zoom, unzoomed[2] * zoom, unzoomed[3] * zoom];
  const near = (actual, expected) => assert.ok(actual.every((value, i) => Math.abs(value - expected[i]) < .05), `${actual} is not within .05px of ${expected}`);
  const level = () => run(() => document.querySelector(".drawing-pad-zoom > span:nth-child(2) button").textContent);
  const zoomButton = async label => {
    await page.evaluate(label => [...document.querySelectorAll(".drawing-pad-zoom button")]
      .find(button => (button.getAttribute("aria-label") ?? button.textContent) === label).click(), label);
    await nextFrame();
  };
  const zoomDisabled = () => run(() => [...document.querySelectorAll(".drawing-pad-zoom button")].map(button => button.disabled));
  assert.equal(await level(), "100%");
  await page.mouse.move(zx, zy); await page.mouse.wheel({ deltaY: -100 }); await nextFrame();
  near(await refPosition(), zoomedAround(1.1)); assert.equal(await level(), "110%");
  await wheel({ deltaY: -4, wheelDeltaY: 120 }); near(await refPosition(), zoomedAround(1.21));
  await wheel({ deltaY: 4, wheelDeltaY: -120 }, 2); near(await refPosition(), unzoomed);
  await wheel({ deltaY: -10, ctrlKey: true }); near(await refPosition(), zoomedAround(Math.exp(.1)));
  await wheel({ deltaY: 13, ctrlKey: true }); near(await refPosition(), unzoomed);
  await wheel({ deltaY: 1, ctrlKey: true }, 3); near(await refPosition(), unzoomed);
  await wheel({ deltaY: 6, ctrlKey: true }); near(await refPosition(), zoomedAround(Math.exp(-.06)));
  await zoomButton("94%"); near(await refPosition(), unzoomed); assert.equal(await level(), "100%");
  await wheel({ deltaY: -100 }, 20); near(await refPosition(), zoomedAround(2)); assert.ok(await ink() > zoomInk);
  assert.deepEqual(await zoomDisabled(), [false, false, true]);
  assert.equal(images(await call("submit", { accept: false }))[0].data, zoomImage);
  await zoomButton("Zoom out"); near(await refPosition(), zoomedAround(1.75));
  for (let i = 0; i < 9; i++) await zoomButton("Zoom out");
  near(await refPosition(), zoomedAround(.5)); assert.deepEqual(await zoomDisabled(), [true, false, false]);
  await zoomButton("Zoom in"); near(await refPosition(), zoomedAround(.67));
  await zoomButton("Zoom out");
  assert.equal(images(await call("submit", { accept: false }))[0].data, zoomImage);
  group("plain scroll zooms 50%-200% around the cursor, one even click per wheel notch; pinch follows the fingers and catches on 100%; the buttons step; export ignores zoom");
  for (const [label, towardLimit] of [["Zoom in", -100], ["Zoom out", 100]]) {
    await wheel({ deltaY: -towardLimit }, 20);
    await page.click(`.drawing-pad-zoom button[aria-label="${label}"]`); assert.equal(await focused(), label);
    await wheel({ deltaY: towardLimit }, 20); assert.equal(await focused(), "Drawing sheet", `${label} disabled by the wheel while focused`);
  }
  await run(() => { const input = document.createElement("input"); input.id = "elsewhere"; document.body.append(input); input.focus(); });
  await wheel({ deltaY: -100 }, 20); await wheel({ deltaY: 100 }, 20);
  assert.equal(await run(() => document.activeElement.id), "elsewhere", "disabling a button never takes focus from anything else");
  await run(() => document.querySelector("#elsewhere").remove()); near(await refPosition(), zoomedAround(.5));
  group("a focused zoom button hands focus to the sheet when the wheel disables it, and focus elsewhere stays put");
  const alphaAt = (x, y) => page.evaluate((x, y) => {
    const canvas = document.querySelector(".drawing-pad-ink"), r = canvas.getBoundingClientRect();
    return canvas.getContext("2d").getImageData(Math.round(x - r.x), Math.round(y - r.y), 1, 1).data[3];
  }, x, y);
  await page.mouse.click(zx, zy); await page.mouse.click(zx + 40, zy);
  await wheel({ deltaY: -100 }, 20); assert.ok(await alphaAt(zx, zy) > 0); assert.ok(await alphaAt(zx + 160, zy) > 0);
  assert.equal(await alphaAt(zx + 40, zy), 0);
  const zoomedImage = images(await call("submit", { accept: false }))[0].data, zoomedRef = await refPosition();
  await button("Hand"); await panBy(60, -40);
  near(await refPosition(), [zoomedRef[0] + 60, zoomedRef[1] - 40, zoomedRef[2], zoomedRef[3]]);
  assert.ok(await alphaAt(zx + 220, zy - 40) > 0, "Hand pans zoomed ink by screen pixels");
  await button("Eraser"); await page.mouse.click(zx + 220, zy - 40);
  assert.equal(await alphaAt(zx + 220, zy - 40), 0, "Eraser maps the contact through both zoom and pan");
  assert.ok(await alphaAt(zx + 60, zy - 40) > 0, "the other dot remains");
  await button("Undo"); assert.equal(images(await call("submit", { accept: false }))[0].data, zoomedImage);
  await button("Hand"); await panBy(-60, 40); await button("Pen");
  await page.mouse.move(zx, zy + 60); await page.mouse.down();
  await wheel({ deltaY: 100 }); await wheel({ deltaY: 10, ctrlKey: true });
  near(await refPosition(), zoomedRef); assert.equal(await level(), "200%");
  await page.mouse.up(); await button("Undo"); assert.equal(images(await call("submit", { accept: false }))[0].data, zoomedImage);
  group("zoomed Hand and Eraser agree with the ink coordinates; wheel and pinch are ignored during a stroke");
  await close(); await open(); near(await refPosition(), zoomedAround(2)); assert.equal(await level(), "200%");
  await call("navigate", "zoom-reset", "teaching", question); await open(); assert.deepEqual(await refPosition(), unzoomed);
  assert.equal(await level(), "100%");
  group("pointer input maps through zoom; zoom survives close/remount; a new sheet resets it");

  await page.setViewport({ width: 1200, height: 800, deviceScaleFactor: 2 });
  await call("navigate", "retina-world", "teaching", question); await open();
  assert.deepEqual(await run(() => { const c = document.querySelector(".drawing-pad-ink"), r = c.getBoundingClientRect(), b = document.querySelector(".drawing-pad-background"); return [c.width / r.width, c.height / r.height, b.naturalWidth / b.getBoundingClientRect().width]; }), [2, 2, 2]);
  await stroke(); const retinaImage = images(await call("submit", { accept: false }))[0].data;
  assert.ok((await pngSize(retinaImage)).every(size => size > 0 && size <= 2000));
  await page.setViewport({ width: 1600, height: 900, deviceScaleFactor: 1 });
  group("retina density increases bitmap detail without changing CSS-pixel geometry or export limits");

  await setScale(50); await call("navigate", "scale-preference", "practice", { type: "text" }); await open(); await page.click(".drawing-pad-ink");
  assert.deepEqual(await pngSize(images(await call("submit"))[0].data), [26, 26]);
  const preferenceInk = await ink(); await setScale(25);
  assert.equal(await ink(), preferenceInk); assert.equal(await label(), "Draw"); assert.equal(images(await call("submit")).length, 0);
  await stroke(); const scaled25 = await pngSize(images(await call("submit", { accept: false }))[0].data);
  const inkAt25 = await ink(); await setScale(50); const scaled50 = await pngSize(images(await call("submit", { accept: false }))[0].data);
  assert.ok(scaled50.every((size, index) => Math.abs(size - scaled25[index] * 2) <= 1)); assert.equal(await ink(), inkAt25);
  await call("showSettings"); await page.$eval("#image-scale", field => { field.focus(); field.select(); }); await page.keyboard.type("0"); await page.click("#blur-target");
  assert.equal(await run(() => window.fixture.saved().imageScale), 50); assert.match(await run(() => document.querySelector("#setting-error").textContent), /greater than 0/);
  await page.keyboard.press("Escape"); await setScale(100);
  group("scale preference changes only PNG resolution, validates percentages, and never resends unchanged practice ink");

  await call("navigate", "right-pan", "teaching", question); await open(); await stroke();
  const rightPanImage = images(await call("submit", { accept: false }))[0].data, rightPanInk = await ink();
  for (const tool of ["Pen", "Eraser", "Hand"]) {
    await button(tool); const before = await refPosition(); await panBy(120, -60, "right");
    assert.deepEqual(await refPosition(), [before[0] + 120, before[1] - 60, before[2], before[3]]);
    assert.equal(await selectedTool(), tool); assert.equal(images(await call("submit", { accept: false }))[0].data, rightPanImage);
    await panBy(-120, 60, "right"); assert.deepEqual(await refPosition(), before); assert.equal(await ink(), rightPanInk);
    assert.equal(await run(() => document.querySelector(".drawing-pad-ink").style.cursor), tool === "Hand" ? "grab" : "default");
  }
  await button("Undo"); assert.equal(await ink(), 0); assert.equal(await label(), "Draw");
  group("right-mouse drag pans with Pen/Eraser/Hand without changing tools, PNG content, or Undo history");

  await button("Pen"); await stroke(); const capturedRightImage = images(await call("submit", { accept: false }))[0].data;
  const rightBox = await (await page.$(".drawing-pad-ink")).boundingBox();
  const rightDown = async (x, y) => {
    await run(() => document.querySelector(".drawing-pad-ink").addEventListener("pointerdown", event => { window.fixture.rightPanId = event.pointerId; }, { once: true }));
    await page.mouse.move(x, y); await page.mouse.down({ button: "right" });
  };
  const beforeOutsidePan = await refPosition(); await rightDown(rightBox.x + 50, rightBox.y + 250);
  assert.equal(await run(() => document.querySelector(".drawing-pad-ink").style.cursor), "grabbing");
  await chord("z"); await chord("h", true); assert.equal(await selectedTool(), "Pen");
  assert.equal(await run(() => window.fixture.keyEvents.filter(event => event.binding === "mod+z").at(-1).invoked), false);
  await page.mouse.move(rightBox.x - 50, rightBox.y + 290, { steps: 5 }); await page.mouse.up({ button: "right" });
  assert.deepEqual(await refPosition(), [beforeOutsidePan[0] - 100, beforeOutsidePan[1] + 40, beforeOutsidePan[2], beforeOutsidePan[3]]);
  await panBy(100, -40, "right"); assert.deepEqual(await refPosition(), beforeOutsidePan);
  const centerX = rightBox.x + rightBox.width / 2, centerY = rightBox.y + rightBox.height / 2;
  await rightDown(centerX, centerY); await page.mouse.move(centerX + 70, centerY + 30);
  await page.mouse.down({ button: "left" }); await page.mouse.up({ button: "right" }); const releasedReference = await refPosition();
  await page.mouse.move(centerX + 150, centerY + 70); await page.mouse.up({ button: "left" });
  assert.deepEqual(await refPosition(), releasedReference); assert.equal(await selectedTool(), "Pen");
  await panBy(-70, -30, "right"); assert.deepEqual(await refPosition(), beforeOutsidePan);
  assert.equal(images(await call("submit", { accept: false }))[0].data, capturedRightImage);
  group("right-pan captures outside-canvas release, blocks editing commands, and stops when Right releases even with Left held");

  for (const mode of ["cancel", "lost-capture"]) {
    const before = await refPosition(); await rightDown(centerX, centerY); await page.mouse.move(centerX + 60, centerY - 25);
    const atCancellation = await refPosition();
    await page.evaluate(mode => {
      const canvas = document.querySelector(".drawing-pad-ink"), pointerId = window.fixture.rightPanId;
      if (mode === "cancel") canvas.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, pointerId, pointerType: "mouse", button: 2, buttons: 0 }));
      else canvas.releasePointerCapture(pointerId);
    }, mode);
    await page.mouse.move(centerX + 100, centerY + 20); await page.mouse.up({ button: "right" });
    assert.deepEqual(await refPosition(), atCancellation); assert.equal(await selectedTool(), "Pen");
    assert.equal(await run(() => document.querySelector(".drawing-pad-ink").style.cursor), "default");
    await panBy(-60, 25, "right"); assert.deepEqual(await refPosition(), before);
  }
  const beforePanReplay = await refPosition(); await rightDown(centerX, centerY); await page.mouse.move(centerX + 40, centerY + 20);
  await call("replayContent"); await page.mouse.up({ button: "right" }); await waitForSheet();
  assert.deepEqual(await refPosition(), [beforePanReplay[0] + 40, beforePanReplay[1] + 20, beforePanReplay[2], beforePanReplay[3]]);
  await panBy(-40, -20, "right"); assert.equal(await selectedTool(), "Pen");
  assert.equal(images(await call("submit", { accept: false }))[0].data, capturedRightImage);
  await button("Undo"); assert.equal(await ink(), 0);
  group("right-pan cancellation, lost pointer capture, and development remount end the gesture without ink or Undo entries");

  await stroke(); await call("submit", { defer: true }); await panBy(80, 50, "right"); await call("ack");
  assert.equal(await ink(), 0); assert.equal(await label(), "Draw");
  await panBy(-80, -50, "right"); assert.equal(images(await call("submit", { accept: false })).length, 0);
  group("right-pan is camera-only: pending teaching acceptance still clears ink and empty pans send no image");

  await call("navigate", "shortcut-proof", "teaching", question);
  await chord("d", true); await waitForSheet(); await stroke(); const shortcutInk = await ink();
  await chord("d", true); await page.waitForFunction(() => !document.querySelector("#pad"));
  await chord("d", true, "Control"); await waitForSheet(); assert.equal(await ink(), shortcutInk);
  group("real host action registry/dispatcher opens and toggles Draw with Cmd/Ctrl+Shift+D while retaining ink");

  assert.equal(await selectedTool(), "Pen"); await chord("e", true); assert.equal(await selectedTool(), "Eraser");
  assert.equal(await ink(), shortcutInk); await chord("e", true, "Control"); assert.equal(await selectedTool(), "Pen");
  await button("Hand"); await chord("e", true); assert.equal(await selectedTool(), "Pen"); assert.equal(await ink(), shortcutInk);
  group("Cmd/Ctrl+Shift+E toggles Pen/Eraser, switches Hand to Pen, and never changes drawing content");

  await chord("h", true); assert.equal(await selectedTool(), "Hand");
  await chord("h", true, "Control"); assert.equal(await selectedTool(), "Hand"); assert.equal(await ink(), shortcutInk);
  await chord("e", true); assert.equal(await selectedTool(), "Pen");
  await chord("e", true); assert.equal(await selectedTool(), "Eraser");
  await chord("h", true); assert.equal(await selectedTool(), "Hand");
  await chord("e", true); assert.equal(await selectedTool(), "Pen"); assert.equal(await ink(), shortcutInk);
  group("Cmd/Ctrl+Shift+H selects Hand without toggling off or changing ink; Pen/Eraser binding remains unchanged");

  await call("showKeyboard");
  for (const [id, name] of [["draw", "Draw"], ["undo", "Undo drawing"], ["toggle-pen-eraser", "Toggle pen/eraser"], ["pen", "Pen"], ["eraser", "Eraser"], ["hand", "Hand"],
    ["zoom-out", "Zoom drawing out"], ["zoom-in", "Zoom drawing in"], ["zoom-reset", "Reset drawing zoom"]]) {
    const selector = `[data-testid="kbd-row-plugin:drawing-pad:${id}"]`;
    await page.waitForSelector(selector); assert.ok((await page.$eval(selector, row => row.textContent)).includes(name));
    if (id === "pen" || id === "eraser") assert.equal(await page.$eval(`${selector} kbd`, key => key.textContent), "Unbound");
  }
  await page.click('[data-testid="kbd-rebind-plugin:drawing-pad:toggle-pen-eraser"]'); await chord("p", true);
  await page.waitForSelector('[data-testid="kbd-reset-plugin:drawing-pad:toggle-pen-eraser"]');
  await call("hideKeyboard"); await page.focus(".drawing-pad-viewport"); await chord("e", true); assert.equal(await selectedTool(), "Pen");
  await chord("p", true); assert.equal(await selectedTool(), "Eraser");
  await call("showKeyboard"); await page.waitForSelector('[data-testid="kbd-reset-plugin:drawing-pad:toggle-pen-eraser"]');
  await page.click('[data-testid="kbd-reset-plugin:drawing-pad:toggle-pen-eraser"]'); await call("hideKeyboard");
  await page.focus(".drawing-pad-viewport"); await chord("e", true); assert.equal(await selectedTool(), "Pen");
  group("all Drawing Pad actions appear in real host Keyboard Settings and its Rebind/Reset controls work");
  await call("showKeyboard"); await page.waitForSelector('[data-testid="kbd-rebind-plugin:drawing-pad:hand"]');
  await page.click('[data-testid="kbd-rebind-plugin:drawing-pad:hand"]'); await chord("j", true);
  await page.waitForSelector('[data-testid="kbd-reset-plugin:drawing-pad:hand"]'); await call("hideKeyboard");
  await page.focus(".drawing-pad-viewport"); await chord("h", true); assert.equal(await selectedTool(), "Pen");
  await chord("j", true); assert.equal(await selectedTool(), "Hand");
  await call("showKeyboard"); await page.waitForSelector('[data-testid="kbd-clear-plugin:drawing-pad:hand"]');
  await page.click('[data-testid="kbd-clear-plugin:drawing-pad:hand"]'); await call("hideKeyboard");
  await button("Pen"); await chord("j", true); assert.equal(await selectedTool(), "Pen");
  await call("showKeyboard"); await page.waitForSelector('[data-testid="kbd-reset-plugin:drawing-pad:hand"]');
  await page.click('[data-testid="kbd-reset-plugin:drawing-pad:hand"]'); await call("hideKeyboard");
  await page.focus(".drawing-pad-viewport"); await chord("h", true); assert.equal(await selectedTool(), "Hand");
  await chord("e", true); assert.equal(await selectedTool(), "Pen");
  group("Hand obeys actual Keyboard Settings Rebind/Clear/Reset and restores its default shortcut");

  for (const [tag, inside] of [["input", true], ["textarea", false], ["div", true]]) {
    await page.evaluate(({ tag, inside }) => {
      const field = document.createElement(tag); field.id = "shortcut-editor";
      if (tag === "div") field.contentEditable = "true";
      field.style.cssText = "position:fixed;top:150px;left:500px;width:200px;height:40px;z-index:200;background:#333;color:white";
      (inside ? document.querySelector(".drawing-pad-root") : document.body).append(field);
    }, { tag, inside });
    await page.focus("#shortcut-editor"); await page.keyboard.type("native typing");
    const textBefore = await run(() => document.querySelector("#shortcut-editor").value ?? document.querySelector("#shortcut-editor").textContent);
    await chord("h", true); await chord("e", true); assert.equal(await selectedTool(), "Pen");
    // Headless Chrome has no OS Edit menu accelerator: attach Blink's native
    // Undo command to the real key event. preventDefault would still block it.
    await chord("z", false, "Meta", ["Undo"]);
    assert.notEqual(await run(() => document.querySelector("#shortcut-editor").value ?? document.querySelector("#shortcut-editor").textContent), textBefore);
    assert.equal(await ink(), shortcutInk); assert.equal(await run(() => window.fixture.keyEvents.filter(event => event.binding === "mod+z").at(-1).invoked), false);
    await run(() => document.querySelector("#shortcut-editor").remove());
  }
  await page.focus(".drawing-pad-viewport"); await chord("z"); assert.equal(await ink(), 0);
  group("Cmd+Z leaves real input/textarea/contenteditable Undo intact and undoes ink only with drawing focus");

  await stroke(); await call("rebind", "undo", "mod+shift+u"); await chord("z"); assert.ok(await ink() > 0);
  await chord("u", true); assert.equal(await ink(), 0);
  await stroke(); await call("rebind", "undo", ""); await chord("z"); assert.ok(await ink() > 0);
  await call("resetBindings"); await chord("z", false, "Control"); assert.equal(await ink(), 0);
  group("Undo obeys host rebind/clear/reset with no leftover hard-coded canvas shortcut");

  await stroke(); const blockedInk = await ink();
  for (const kind of ["modal", "popup", "view"]) {
    await call("blockShortcut", kind); await chord("z"); await chord("d", true); await chord("e", true); await chord("h", true);
    assert.equal(await selectedTool(), "Pen"); assert.ok(await page.$("#pad")); assert.equal(await ink(), blockedInk); await call("unblockShortcut");
  }
  await page.focus(".drawing-pad-viewport");
  const dragBox = await (await page.$(".drawing-pad-ink")).boundingBox();
  await page.mouse.move(dragBox.x + dragBox.width * .8, dragBox.y + dragBox.height * .4); await page.mouse.down();
  await chord("z"); assert.equal(await run(() => window.fixture.keyEvents.filter(event => event.binding === "mod+z").at(-1).invoked), false);
  await chord("e", true); await chord("h", true); assert.equal(await selectedTool(), "Pen");
  await page.mouse.up(); await chord("z"); assert.equal(await ink(), blockedInk);
  await chord("z"); assert.equal(await ink(), 0);
  await chord("d", true); await page.waitForFunction(() => !document.querySelector("#pad"));
  await chord("z"); assert.equal(await run(() => window.fixture.keyEvents.filter(event => event.binding === "mod+z").at(-1).invoked), false);
  await chord("h", true); assert.equal(await run(() => window.fixture.keyEvents.filter(event => event.binding === "mod+shift+h").at(-1).invoked), false);
  group("editing shortcuts fail closed during gestures, with a closed pad, and behind modal/popup/foreign surfaces");

  await call("navigate", "font-response-failure", "teaching", question); await run(() => { window.fixture.fontFetchMode = "html"; });
  await page.click("#draw"); await page.waitForFunction(() => document.querySelector('.drawing-pad-status[role="alert"]'));
  assert.match(await run(() => document.querySelector(".drawing-pad-status").textContent), /Could not load a reference font/);
  assert.deepEqual(await pageStyles(), stylesBefore); await close();
  await run(() => { window.fixture.fontFetchMode = "normal"; }); await open();
  assert.deepEqual(await pageStyles(), stylesBefore);
  group("HTML font responses fail closed instead of being inserted as live CSS or silently skipping fonts");

  await call("navigate", "font-fetch-cancel", "teaching", question); await run(() => { window.fixture.fontFetchMode = "hold"; });
  await page.click("#draw"); await page.waitForFunction(() => window.fixture.pendingFontFetches > 0); await close();
  assert.equal(await run(() => window.fixture.pendingFontFetches), 0); assert.ok(await run(() => window.fixture.abortedFontFetches) > 0);
  await run(() => { window.fixture.fontFetchMode = "normal"; }); await open();
  assert.deepEqual(await pageStyles(), stylesBefore);
  group("closing during font embedding aborts font fetches and reopening recovers without stylesheet mutation");

  // Repaint economy: full display repaints are counted through clearRect, which
  // only a full repaint calls. A fresh page keeps the theme step to one sheet.
  await page.reload({ waitUntil: "networkidle0" }); await page.waitForFunction(() => window.fixtureReady);
  await call("navigate", "repaint-economy", "teaching", question); await open();
  await run(() => {
    const native = CanvasRenderingContext2D.prototype.clearRect;
    window.fixture.clears = 0; window.fixture.frames = 0; window.fixture.nativeClearRect = native;
    CanvasRenderingContext2D.prototype.clearRect = function (...args) {
      if (this.canvas.classList?.contains("drawing-pad-ink")) window.fixture.clears++;
      return native.apply(this, args);
    };
    const tick = () => { if (window.fixture.frames === undefined) return; window.fixture.frames++; requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  const counts = () => run(() => ({ clears: window.fixture.clears, frames: window.fixture.frames }));
  const awaitFrame = () => run(() => new Promise(resolve => requestAnimationFrame(() => resolve())));
  const canvasData = () => run(() => document.querySelector(".drawing-pad-ink").toDataURL());
  const economyBox = await (await page.$(".drawing-pad-ink")).boundingBox();
  const at = (fx, fy) => [economyBox.x + economyBox.width * fx, economyBox.y + economyBox.height * fy];
  const forcedRepaint = async () => {
    const tool = await selectedTool(), before = (await counts()).clears;
    await button("Hand"); await panBy(40, 0); await panBy(-40, 0); await button(tool);
    assert.ok((await counts()).clears > before, "the forced repaint really repainted");
    return canvasData();
  };
  const matchesFullRepaint = async message => { const shown = await canvasData(); assert.equal(await forcedRepaint(), shown, message); };
  await button("Pen"); let economy = await counts();
  for (let i = 0; i < 20; i++) {
    const [x, y] = at(.15 + (i % 5) * .15, .3 + Math.floor(i / 5) * .08);
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 40, y + 15, { steps: 10 }); await page.mouse.up();
  }
  assert.equal((await counts()).clears, economy.clears, "20 pen strokes cause no full repaint");
  await matchesFullRepaint("20 incrementally painted pen strokes equal a full repaint");
  economy = await counts();
  const pressurePen = await page.createCDPSession(), [px, py] = at(.2, .75);
  await pressurePen.send("Input.dispatchMouseEvent", { type: "mousePressed", x: px, y: py, button: "left", buttons: 1, pointerType: "pen", force: .2 });
  for (let i = 1; i <= 12; i++) await pressurePen.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: px + i * 12, y: py + Math.sin(i) * 10, buttons: 1, pointerType: "pen", force: .2 + .06 * i });
  await pressurePen.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: px + 144, y: py, button: "left", pointerType: "pen", force: 0 });
  await pressurePen.detach();
  assert.equal((await counts()).clears, economy.clears, "a pressure-varying pen stroke causes no full repaint");
  await matchesFullRepaint("a pressure-varying pen stroke equals a full repaint");
  await page.mouse.click(...at(.85, .8)); await matchesFullRepaint("a single-tap dot equals a full repaint");
  const [sx, sy] = at(.15, .3);
  await button("Eraser"); await page.mouse.move(sx + 20, sy - 20); await page.mouse.down(); await page.mouse.move(sx + 20, sy + 30, { steps: 6 }); await page.mouse.up();
  await button("Pen"); await matchesFullRepaint("the canvas after an eraser gesture equals a full repaint");
  group("repaint economy: pen strokes, pressure strokes and dots paint incrementally, pixel-identical to a full repaint");

  await button("Eraser"); economy = await counts();
  const [ex, ey] = at(.55, .12);
  await page.mouse.move(ex, ey); await page.mouse.down(); await page.mouse.move(ex + 300, ey + 20, { steps: 100 }); await page.mouse.up();
  assert.equal((await counts()).clears, economy.clears, "an eraser sweep over empty space repaints nothing");
  const beforeSweep = await ink(), [tx, ty] = at(.3, .38);
  await page.mouse.move(tx + 20, ty - 25); await page.mouse.down(); economy = await counts();
  await page.mouse.move(tx + 20, ty + 35, { steps: 100 });
  const sweeping = await counts();
  assert.ok(sweeping.clears - economy.clears <= sweeping.frames - economy.frames, `eraser repaints ${sweeping.clears - economy.clears} within ${sweeping.frames - economy.frames} frames`);
  await page.mouse.up(); assert.ok(await ink() < beforeSweep, "the swept stroke is erased");
  await button("Pen"); await matchesFullRepaint("the canvas after an eraser sweep equals a full repaint");
  group("repaint economy: eraser moves repaint at most once per frame and never over empty space");

  const inkBeforeHeld = await ink(), [hx, hy] = at(.45, .9);
  await page.mouse.move(hx, hy); await page.mouse.down(); await page.mouse.move(hx + 80, hy, { steps: 8 }); await page.mouse.up();
  assert.ok(await ink() > inkBeforeHeld, "the stroke to erase is drawn");
  await button("Eraser"); await page.mouse.move(hx + 40, hy); await page.mouse.down(); await awaitFrame(); await awaitFrame();
  assert.equal(await ink(), inkBeforeHeld, "a stationary eraser contact erases the stroke before any movement");
  await page.mouse.up(); assert.equal(await ink(), inkBeforeHeld, "releasing the stationary eraser keeps the stroke erased");
  await button("Undo"); await button("Undo"); assert.equal(await ink(), inkBeforeHeld, "Undo restores the stroke, then removes it");
  await button("Pen"); await matchesFullRepaint("the canvas after a stationary eraser equals a full repaint");
  group("repaint economy: a stationary eraser contact erases immediately");

  const inkOffset = () => run(() => {
    const canvas = document.querySelector(".drawing-pad-ink"), { width, height } = canvas;
    const data = canvas.getContext("2d").getImageData(0, 0, width, height).data;
    let minX = Infinity, minY = Infinity;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (data[(y * width + x) * 4 + 3]) { if (x < minX) minX = x; if (y < minY) minY = y; }
    const image = document.querySelector(".drawing-pad-background"), ratio = width / canvas.getBoundingClientRect().width;
    return [minX / ratio - parseFloat(image.style.left), minY / ratio - parseFloat(image.style.top)];
  });
  const panOffset = await inkOffset(), [cx, cy] = at(.5, .5);
  await button("Hand"); await page.mouse.move(cx, cy); await page.mouse.down(); economy = await counts();
  for (let i = 1; i <= 60; i++) {
    await page.mouse.move(cx + 2 * i, cy + i); await awaitFrame();
    assert.deepEqual(await inkOffset(), panOffset, `ink and reference move together (move ${i})`);
  }
  const panned = await counts(); await page.mouse.up();
  assert.ok(panned.clears - economy.clears <= panned.frames - economy.frames + 1, `pan repaints ${panned.clears - economy.clears} within ${panned.frames - economy.frames} frames`);
  await panBy(-120, -60); await button("Pen");
  group("repaint economy: a pan repaints at most once per frame and never shows ink and reference at different offsets");

  await button("Undo"); await matchesFullRepaint("Undo equals a full repaint");
  let previousBackground = await bg(); await call("setTheme", "light");
  await page.waitForFunction(previous => document.querySelector(".drawing-pad-background")?.src !== previous, { timeout: 30000 }, previousBackground); await waitForSheet();
  await matchesFullRepaint("a theme change equals a full repaint");
  previousBackground = await bg(); await call("setTheme", "dark");
  await page.waitForFunction(previous => document.querySelector(".drawing-pad-background")?.src !== previous, { timeout: 30000 }, previousBackground); await waitForSheet();
  await page.setViewport({ width: 1400, height: 800, deviceScaleFactor: 1 });
  await page.waitForFunction(() => document.querySelector(".drawing-pad-ink").width === document.querySelector(".drawing-pad-viewport").clientWidth);
  await matchesFullRepaint("a resize equals a full repaint");
  await page.setViewport({ width: 1600, height: 900, deviceScaleFactor: 1 });
  await page.waitForFunction(() => document.querySelector(".drawing-pad-ink").width === document.querySelector(".drawing-pad-viewport").clientWidth);
  await button("Clear"); await matchesFullRepaint("Clear equals a full repaint"); assert.equal(await ink(), 0);
  group("repaint economy: Undo, theme change, resize and Clear leave the canvas equal to a full repaint");

  await stroke(); const beforeCulling = await canvasData(); economy = await counts();
  await button("Hand"); for (let i = 0; i < 4; i++) await panBy(400, 0);
  assert.equal(await ink(), 0, "the stroke is fully off-screen"); assert.ok((await counts()).clears > economy.clears);
  assert.ok(images(await call("submit", { accept: false }))[0], "off-screen ink is still exported");
  for (let i = 0; i < 4; i++) await panBy(-400, 0);
  assert.equal(await canvasData(), beforeCulling, "panning back repaints culled ink exactly"); await button("Pen");
  group("repaint economy: off-screen strokes are skipped in full repaints, restored exactly, and still exported");

  // A DPR-only change need not notify the CSS ResizeObserver. Ordinary input
  // must reconcile density, without making subsequent strokes repaint fully.
  const density = () => run(() => {
    const canvas = document.querySelector(".drawing-pad-ink"), rect = canvas.getBoundingClientRect();
    return { css: [rect.width, rect.height], pixels: [canvas.width, canvas.height], scale: canvas.getContext("2d").getTransform().a };
  });
  const initialDensity = await density();
  await page.setViewport({ width: 1600, height: 900, deviceScaleFactor: 2 }); await awaitFrame(); await awaitFrame();
  assert.deepEqual((await density()).css, initialDensity.css, "only density changes, not the CSS viewport");
  await stroke(-.2);
  assert.deepEqual(await density(), { css: initialDensity.css, pixels: initialDensity.pixels.map(size => size * 2), scale: 2 }, "the next pen stroke reconciles backing size and transform");
  economy = await counts(); await stroke(-.15);
  assert.equal((await counts()).clears, economy.clears, "normal strokes stay incremental at the new density");
  await matchesFullRepaint("DPR-only pen reconciliation equals a full repaint");
  await page.setViewport({ width: 1600, height: 900, deviceScaleFactor: 1 }); await awaitFrame(); await awaitFrame();
  await button("Eraser"); assert.deepEqual(await density(), initialDensity, "a tool switch also reconciles a DPR-only decrease");
  economy = await counts(); await button("Pen");
  assert.equal((await counts()).clears, economy.clears, "ordinary tool switches do not repaint unchanged ink");
  await matchesFullRepaint("DPR-only tool reconciliation equals a full repaint");
  group("DPR-only changes reconcile on ordinary pen/tool input without full per-stroke repainting");

  // Controlled context loss: reset() really discards the bitmap and transform;
  // isContextLost/events supply a deterministic lifecycle, not a driver crash.
  const loseInk = () => run(() => {
    const canvas = document.querySelector(".drawing-pad-ink"), context = canvas.getContext("2d");
    window.fixture.lostCanvas = canvas; window.fixture.inkLost = true;
    Object.defineProperty(context, "isContextLost", { configurable: true, value: () => window.fixture.inkLost });
    context.reset();
    const event = new Event("contextlost", { cancelable: true }); canvas.dispatchEvent(event);
    return event.defaultPrevented;
  });
  const restoreInk = () => run(() => {
    const canvas = window.fixture.lostCanvas, context = canvas.getContext("2d");
    window.fixture.inkLost = false; canvas.dispatchEvent(new Event("contextrestored"));
    delete context.isContextLost;
  });
  const intact = await canvasData();
  assert.equal(await loseInk(), false, "do not cancel the browser's automatic restoration");
  assert.equal(await ink(), 0); await restoreInk();
  assert.equal(await canvasData(), intact, "restoration reconstructs committed ink without a camera/content change");
  await matchesFullRepaint("restored committed ink equals a full repaint");
  group("context recovery: a discarded bitmap and transform rebuild without changing the drawing");

  const [rx, ry] = at(.25, .55);
  await page.mouse.move(rx, ry); await page.mouse.down(); await page.mouse.move(rx + 30, ry + 15);
  await loseInk(); await page.mouse.move(rx + 60, ry + 25);
  assert.equal(await ink(), 0, "live input does not paint or mark the lost bitmap current");
  await restoreInk(); assert.ok(await ink() > 0);
  await page.mouse.move(rx + 90, ry + 35); await page.mouse.up();
  await matchesFullRepaint("a pen stroke spanning context restoration retains all segments and the world transform");
  // Also recover when the entire commit happens while the context is lost.
  await loseInk(); await stroke(-.1); assert.equal(await ink(), 0);
  await restoreInk(); await matchesFullRepaint("a stroke committed while lost is reconstructed on restore");
  group("context recovery: active and committed-while-lost pen strokes survive with exact pixels");

  await button("Eraser"); const beforeRestoreErase = await ink();
  await page.mouse.move(...at(.4, .725)); await page.mouse.down();
  await loseInk(); await restoreInk();
  assert.ok(await ink() < beforeRestoreErase, "restoration includes the held whole-stroke eraser preview");
  await page.mouse.up(); await button("Pen"); await matchesFullRepaint("restored eraser preview commits exactly");
  await loseInk(); await button("Hand"); await panBy(55, -35);
  assert.equal(await ink(), 0); await restoreInk(); await button("Pen");
  await matchesFullRepaint("camera changes during loss restore with the latest transform");
  group("context recovery: held eraser preview and a camera change restore the current display");

  await loseInk(); const detached = await run(() => window.fixture.lostCanvas.isConnected);
  assert.equal(detached, true); await close(); await restoreInk();
  assert.equal(await run(() => {
    const canvas = window.fixture.lostCanvas;
    return !canvas.isConnected && canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data.every(value => value === 0);
  }), true, "a disposed sheet does not repaint on a late restore event");
  await open(); assert.ok(await ink() > 0); await matchesFullRepaint("remount after context loss reconstructs retained ink");
  group("context recovery: teardown retires restore handlers and remount retains work");
  await run(() => { CanvasRenderingContext2D.prototype.clearRect = window.fixture.nativeClearRect; window.fixture.frames = undefined; });

  // Keep the theme checks scoped to one saved reference rather than re-capturing
  // every retained sheet from the independent lifecycle groups above.
  await page.reload({ waitUntil: "networkidle0" }); await page.waitForFunction(() => window.fixtureReady);
  await setScale(100);
  const inkGeometry = () => run(() => {
    const canvas = document.querySelector(".drawing-pad-ink"), pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
    let hash = 2166136261, count = 0;
    for (let i = 3; i < pixels.length; i += 4) { hash = Math.imul(hash ^ pixels[i], 16777619); if (pixels[i]) count++; }
    return { width: canvas.width, height: canvas.height, alphaHash: hash >>> 0, count };
  });
  const assertPalettePNG = async (data, background, inkColor, foreground) => {
    const pixels = await page.evaluate(async (data, inkColor, foreground) => {
      const image = new Image(); image.src = `data:image/png;base64,${data}`; await image.decode();
      const canvas = document.createElement("canvas"); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
      const context = canvas.getContext("2d"); context.drawImage(image, 0, 0);
      const rgba = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let ink = 0, reference = 0;
      for (let i = 0; i < rgba.length; i += 4) {
        if (rgba[i + 3] !== 255) continue;
        if (inkColor.every((value, channel) => rgba[i + channel] === value)) ink++;
        if (foreground.every((value, channel) => rgba[i + channel] === value)) reference++;
      }
      return { corner: [...rgba.slice(0, 4)], ink, reference };
    }, data, inkColor, foreground);
    assert.deepEqual(pixels.corner, [...background, 255]); assert.ok(pixels.ink > 100); assert.ok(pixels.reference >= 20, `Reference foreground pixels: ${JSON.stringify(pixels)}`);
  };
  const changeTheme = async (mode, colors) => {
    const previous = await bg(); await call("setTheme", mode, colors);
    await page.waitForFunction(previous => document.querySelector(".drawing-pad-background")?.src !== previous, { timeout: 30000 }, previous);
    await waitForSheet();
  };
  assert.deepEqual(await run(() => [window.fixture.saved().darkInkColor, window.fixture.saved().lightInkColor]), ["#ffffff", "#000000"]);
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }]);
  await call("navigate", "theme-reference", "teaching", question); await open(); await stroke();
  assert.equal(await run(() => matchMedia("(prefers-color-scheme: light)").matches && document.documentElement.classList.contains("dark")), true);
  assert.deepEqual(await inkRGB(), [255, 255, 255]);
  const darkDefaultPNG = images(await call("submit", { accept: false }))[0].data;
  await assertPalettePNG(darkDefaultPNG, [20, 20, 20], [255, 255, 255], [230, 230, 230]);
  group("app dark mode uses default WHITE ink and dark PNG palette even when the OS prefers light");

  await panBy(100, -60, "right");
  const themedPosition = await refPosition(), themedGeometry = await inkGeometry(), themedSize = await pngSize(darkDefaultPNG);
  const themeLogStart = (await run(() => window.fixture.markdownLog)).length;
  const originalMarkdown = [question.question.question, question.question.context, "$9$", "$6$"];
  await call("setInput", { ...question, question: { ...question.question, question: "LATER INPUT MUST NOT REPLACE THE SAVED REFERENCE", context: "LATER CONTEXT", options: [] } });
  const assertOriginalRetained = async () => {
    assert.deepEqual(await refPosition(), themedPosition); assert.deepEqual(await inkGeometry(), themedGeometry);
    const log = (await run(() => window.fixture.markdownLog)).slice(themeLogStart);
    assert.ok(log.length >= 4); assert.deepEqual(log.slice(-4), originalMarkdown);
    assert.ok(log.every(text => originalMarkdown.includes(text)), "re-theming must only remount the original saved learner-visible Markdown");
    assert.deepEqual(await pngSize(images(await call("submit", { accept: false }))[0].data), themedSize);
  };
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "dark" }]);
  await changeTheme("light");
  assert.equal(await run(() => matchMedia("(prefers-color-scheme: dark)").matches && document.documentElement.classList.contains("light")), true);
  assert.deepEqual(await inkRGB(), [0, 0, 0]);
  await assertOriginalRetained();
  await assertPalettePNG(images(await call("submit", { accept: false }))[0].data, [239, 241, 245], [0, 0, 0], [76, 79, 105]);
  assert.deepEqual(await run(() => [document.body, document.querySelector(".drawing-pad-root"), document.querySelector("#bar"), document.querySelector("#draw")].map(node => getComputedStyle(node).backgroundColor)),
    ["rgb(239, 241, 245)", "rgb(239, 241, 245)", "rgb(230, 233, 239)", "rgb(230, 233, 239)"]);
  group("app light mode uses default BLACK ink and light reference/export/chrome despite a dark OS preference");

  await setInk("dark", "#12AB34"); assert.deepEqual(await inkRGB(), [0, 0, 0], "inactive-mode preference does not recolor the active light sheet");
  await setInk("light", "#7654AB"); assert.deepEqual(await inkRGB(), [118, 84, 171]);
  assert.deepEqual(await run(() => window.fixture.calls.filter(call => call.name === "set-ink-color").slice(-2).map(call => call.value)),
    [{ darkInkColor: "#12ab34" }, { lightInkColor: "#7654AB" }]);
  await assertPalettePNG(images(await call("submit", { accept: false }))[0].data, [239, 241, 245], [118, 84, 171], [76, 79, 105]);
  await changeTheme("dark"); assert.deepEqual(await inkRGB(), [18, 171, 52]); await assertOriginalRetained();
  assert.deepEqual(await run(() => [window.fixture.saved().darkInkColor, window.fixture.saved().lightInkColor]), ["#12ab34", "#7654ab"]);
  await assertPalettePNG(images(await call("submit", { accept: false }))[0].data, [20, 20, 20], [18, 171, 52], [230, 230, 230]);
  group("dark/light ink preferences save independently, normalize, and select the active app mode on held ink");

  await changeTheme("dark", { background: "#202838", foreground: "#f0eadb", card: "#293245", border: "#506077", "muted-foreground": "#b0b8ca" });
  await assertOriginalRetained();
  await assertPalettePNG(images(await call("submit", { accept: false }))[0].data, [32, 40, 56], [18, 171, 52], [240, 234, 219]);
  const themedPNG = images(await call("submit", { accept: false }))[0].data;
  await close(); await open(); assert.deepEqual(await refPosition(), themedPosition); assert.deepEqual(await inkGeometry(), themedGeometry);
  assert.equal(images(await call("submit", { accept: false }))[0].data, themedPNG);
  await button("Undo"); assert.equal(await ink(), 0);
  group("live mode/palette re-rasterization retains original Markdown, stroke geometry/Undo, pan, dimensions and coherent PNG colors");
  // DP-IR-1: change mode inside the backend pose await, then hold the new
  // reference render. The actual built exporter must not bypass that raster.
  await page.reload({ waitUntil: "networkidle0" }); await page.waitForFunction(() => window.fixtureReady); await setScale(100);
  const raceProblem = { ...problem, problem: { ...problem.problem, occurrence: occurrence("palette-pose") } };
  await call("setHistory", "palette-pose", pose("palette-pose"));
  await call("navigate", "palette-pose", "practice", raceProblem); await open(); await stroke();
  await run(() => { window.fixture.holdPoseReads = true; window.fixture.raceSubmitDone = false;
    window.fixture.raceSubmit = window.fixture.submit({ accept: false }).then(result => { window.fixture.raceSubmitDone = true; return result; }); });
  await page.waitForFunction(() => window.fixture.pendingPoseReads() === 1);
  await run(() => { window.fixture.holdMarkdown = true; }); await call("setTheme", "light");
  await page.waitForFunction(() => window.fixture.pendingMarkdown() > 0); await call("releasePoseReads");
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await run(() => window.fixture.raceSubmitDone), false);
  await run(() => { window.fixture.holdMarkdown = false; window.fixture.releaseMarkdown(); });
  const racedSubmission = await run(() => window.fixture.raceSubmit);
  assert.equal(images(racedSubmission).length, 1); assert.deepEqual(await inkRGB(), [0, 0, 0]);
  await assertPalettePNG(images(racedSubmission)[0].data, [239, 241, 245], [0, 0, 0], [76, 79, 105]);
  group("DP-IR-1: theme changes during asynchronous practice pose reads wait for the matching raster before built PNG export");

  // DP-IR-2: keep the old problem's repaint pending while a replacement sheet
  // completes its own light capture. That new paper must immediately draw black.
  await page.reload({ waitUntil: "networkidle0" }); await page.waitForFunction(() => window.fixtureReady); await setScale(100);
  await call("setHistory", "palette-reset", pose("palette-old"));
  await call("navigate", "palette-reset", "practice", { ...problem, problem: { ...problem.problem, occurrence: occurrence("palette-old") } });
  await open(); await stroke();
  await run(() => { window.fixture.holdMarkdown = true; }); await call("setTheme", "light");
  await page.waitForFunction(() => window.fixture.pendingMarkdown() > 0);
  await call("setHistory", "palette-reset", pose("palette-new")); await call("event", "record-changed");
  await page.waitForFunction(() => !document.querySelector(".drawing-pad-ink"));
  await run(() => { window.fixture.holdMarkdown = false; });
  await call("setInput", { ...problem, problem: { statement: "NEW PROBLEM: compute $2+2$.", occurrence: occurrence("palette-new") } });
  await open(); await stroke();
  assert.deepEqual(await inkRGB(), [0, 0, 0], "fresh light paper cannot inherit the obsolete dark draft's ink");
  assert.equal(await run(() => getComputedStyle(document.querySelector(".drawing-pad-paper")).backgroundColor), "rgb(239, 241, 245)");
  const replacementReference = await bg(); await panBy(65, -35, "right"); const replacementPosition = await refPosition();
  await call("releaseMarkdown"); await page.waitForFunction(() => !document.querySelector(".drawing-pad-reference"));
  assert.equal(await bg(), replacementReference); assert.deepEqual(await refPosition(), replacementPosition); assert.deepEqual(await inkRGB(), [0, 0, 0]);
  const replacementPNG = images(await call("submit", { accept: false }))[0]; assert.ok(replacementPNG);
  await assertPalettePNG(replacementPNG.data, [239, 241, 245], [0, 0, 0], [76, 79, 105]);
  group("DP-IR-2: a new problem's fresh light raster/black ink are atomic even while an obsolete original-reference repaint remains pending");

  const raster = src => page.evaluate(async src => {
    const image = new Image(); image.src = src; await image.decode();
    const canvas = Object.assign(document.createElement("canvas"), { width: image.naturalWidth, height: image.naturalHeight });
    const context = canvas.getContext("2d"); context.drawImage(image, 0, 0);
    const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
    return { width, height, data: [...data] };
  }, src);
  const rasterDiff = async (a, b) => {
    const [x, y] = [await raster(a), await raster(b)];
    if (x.width !== y.width || x.height !== y.height) return `${x.width}x${x.height} vs ${y.width}x${y.height}`;
    let differing = 0;
    for (let i = 0; i < x.data.length; i += 4) if (x.data[i] !== y.data[i] || x.data[i + 1] !== y.data[i + 1] || x.data[i + 2] !== y.data[i + 2]) differing++;
    return differing;
  };
  await page.reload({ waitUntil: "networkidle0" }); await page.waitForFunction(() => window.fixtureReady);
  await run(() => document.querySelector("[data-session-surface-region]").setAttribute("data-session-surface", ""));
  const sentences = { ...question, question: { ...question.question, id: "sentences", question: "What changes in the second sentence?",
    options: [{ value: "a", label: "The word order changes; Bharata now sees Rāma." }, { value: "b", label: "The word order changes; Rāma still sees Bharata." }] } };
  await call("navigate", "cold-fonts", "teaching", sentences);
  await open(); await close(); await open(); const cachedReference = await bg(); await close();
  await run(() => { window.fixture.coldFonts = true; }); await open(); const coldReference = await bg(); await close();
  await run(() => { window.fixture.coldFonts = false; });
  assert.ok(await run(() => window.fixture.coldFontFetches) > 0, "the uncached-font reference fetched its font under a fresh URL");
  assert.equal(await rasterDiff(coldReference, cachedReference), 0, "pixels differing between the uncached-font and cached-font references");
  group("reference fonts the renderer has never loaded draw the same reference as cached ones, so option labels keep their lines");

  const inlineMath = { ...question, question: { ...question.question, id: "inline-math", question: "Where does the formula sit?",
    options: [{ value: "a", label: "HH $\\color{red}{\\mathrm{HH}}$ HH" }, { value: "b", label: "Plain text." }] } };
  await call("navigate", "inline-math", "teaching", inlineMath); await open();
  const { width, height, data } = await raster(await bg()); await close();
  await run(() => document.querySelector("[data-session-surface-region]").removeAttribute("data-session-surface"));
  const rgb = (x, y) => data.slice((y * width + x) * 4, (y * width + x) * 4 + 3);
  let left = width, right = -1, top = height, formulaBottom = -1, textBottom = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const [r, g, b] = rgb(x, y);
    if (r > 150 && g < 90 && b < 90) { left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); formulaBottom = Math.max(formulaBottom, y); }
  }
  assert.ok(formulaBottom > 0, "the red formula is in the reference");
  for (let y = Math.max(0, top - 12); y < Math.min(height, formulaBottom + 12); y++)
    for (let x = Math.max(0, left - 40); x < Math.min(width, right + 40); x++) {
      if (x >= left - 2 && x <= right + 2) continue;
      const [r, g, b] = rgb(x, y); if (r > 150 && g > 150 && b > 150) textBottom = Math.max(textBottom, y);
    }
  assert.ok(textBottom > 0, "the text beside the formula is in the reference");
  assert.ok(Math.abs(formulaBottom - textBottom) <= 1, `inline math ends at row ${formulaBottom}, the text beside it at row ${textBottom}`);
  group("inline math in the reference sits on the text baseline under the host's baseline-source rule");

  await call("navigate", "grown-reference", "teaching", question);
  await run(() => { window.fixture.holdDecode = true; }); await page.click("#draw");
  await page.waitForFunction(() => window.fixture.pendingDecodes() > 0);
  const optionRightGaps = await run(() => [...document.querySelectorAll(".drawing-pad-reference-option-label")].map(label => {
    const body = label.parentElement, row = body.parentElement, style = getComputedStyle(row);
    const contentRight = row.getBoundingClientRect().right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight);
    return contentRight - body.getBoundingClientRect().right;
  }));
  assert.equal(optionRightGaps.length, question.question.options.length);
  assert.ok(optionRightGaps.every(gap => Math.abs(gap) <= 1), `option bodies must fill the row, remaining gaps: ${optionRightGaps}`);
  group("short option labels have room to reflow within the full option body");
  const serializedHeight = await run(() => {
    const reference = document.querySelector(".drawing-pad-reference"), height = reference.scrollHeight;
    reference.append(Object.assign(document.createElement("div"), { style: "height:120px" }));
    return height;
  });
  await run(() => { window.fixture.holdDecode = false; window.fixture.releaseDecodes(); }); await waitForSheet();
  assert.equal((await raster(await bg())).height, serializedHeight, "reference height after it grew past its serialized size");
  await close();
  group("a reference that grows after it was serialized keeps the serialized size instead of stretching");

  await run(() => document.querySelector("[data-session-surface-region]").setAttribute("data-session-surface", ""));
  const longFormula = { ...question, question: { ...question.question, id: "recolor-scope", question: "Does the formula keep its line?",
    options: [{ value: "a", label: `$\\sqrt{${"x + ".repeat(40)}x}$?` }, { value: "b", label: "Plain text." }] } };
  await call("navigate", "recolor-scope", "teaching", longFormula); await open(); await stroke();
  const darkReference = await bg(); await call("setTheme", "light");
  await page.waitForFunction(previous => document.querySelector(".drawing-pad-background")?.src !== previous, { timeout: 30000 }, darkReference); await waitForSheet();
  const inkRows = ({ width, height, data }) => {
    const counts = new Map();
    for (let i = 0; i < data.length; i += 4) { const key = `${data[i]},${data[i + 1]},${data[i + 2]}`; counts.set(key, (counts.get(key) ?? 0) + 1); }
    const paper = [...counts].sort((a, b) => b[1] - a[1])[0][0].split(",").map(Number), rows = new Set();
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (Math.abs(data[i] - paper[0]) + Math.abs(data[i + 1] - paper[1]) + Math.abs(data[i + 2] - paper[2]) > 160) { rows.add(y); break; }
    }
    return rows;
  };
  const [darkRows, lightRows] = [inkRows(await raster(darkReference)), inkRows(await raster(await bg()))];
  const unmatchedRows = [...darkRows].filter(y => !lightRows.has(y)).length + [...lightRows].filter(y => !darkRows.has(y)).length;
  await close(); await run(() => document.querySelector("[data-session-surface-region]").removeAttribute("data-session-surface"));
  assert.ok(unmatchedRows <= 2, `${unmatchedRows} rows hold ink in only one of the dark (${darkRows.size} rows) and light (${lightRows.size} rows) references`);
  group("a theme change re-renders the reference under the session page's reading rules, so the recolored reference keeps the original layout");
  assert.deepEqual(await run(() => window.fixture.errors), []); assert.deepEqual(denied, []); assert.deepEqual(errors, []);
  await call("dispose"); assert.equal(await page.$("#pad"), null);
  await page.reload({ waitUntil: "networkidle0" }); await page.waitForFunction(() => window.fixtureReady); await open(); assert.equal(await ink(), 0);
  group("disable/reload cleanup, no persistent drafts, no forbidden requests or page errors");

  await page.goto(`${origin}/?registered`, { waitUntil: "networkidle0" }); await page.waitForFunction(() => window.fixtureReady);
  const firstQuestion = { ...question, question: { ...question.question, mode: "text" } };
  await call("setInput", firstQuestion); await setScale(100); await open();
  await page.click("[data-page-surface-corner-pin]");
  await page.waitForSelector("[data-right-panel-entry] .drawing-pad-ink", { visible: true });
  await page.waitForFunction(() => {
    const reference = document.querySelector(".drawing-pad-background").getBoundingClientRect();
    const canvas = document.querySelector(".drawing-pad-ink").getBoundingClientRect();
    return Math.abs(reference.x + reference.width / 2 - canvas.x - canvas.width / 2) < 1;
  });
  const initialRef = await refPosition();
  await panBy(0, -600, "right"); await panBy(0, -600, "right"); await stroke();
  assert.ok((await refPosition())[1] < -300, "pan far below the original question");
  const original = images(await call("submit"))[0];
  await call("setInput", { ...firstQuestion, question: { ...firstQuestion.question, question: "This is the next question.",
    occurrence: { ...question.question.occurrence, toolCallId: "next-q" } } });
  await call("event", "turn-settled");
  assert.equal(await ink(), 0, "accepted ink is cleared");
  assert.equal(await page.$eval(".drawing-pad-background", image => image.hidden), true, "the answered question leaves the open pad");
  await stroke(-.1);
  const next = images(await call("submit", { accept: false }))[0];
  const [before, after] = await Promise.all([original, next].map(({ data }) => raster(`data:image/png;base64,${data}`)));
  const firstQuestionPixels = before.data.slice(0, before.width * 100 * 4);
  assert.ok(firstQuestionPixels.some((byte, i) => i % 4 !== 3 && byte !== 20), "the first export includes visible question pixels");
  const repeatsFirstQuestion = before.width === after.width && firstQuestionPixels.every((byte, i) => after.data[i] === byte);
  assert.ok(!repeatsFirstQuestion, `the next answer must not export the previous question; got ${after.width} × ${after.height} after reference moved from ${initialRef} to ${await refPosition()}`);
  assert.ok(after.height < 500, `the next export must not include the gap from the old question: ${after.width} × ${after.height}`);
  assert.ok(await page.$("[data-right-panel-entry] .drawing-pad-ink"), "submitting must not close the pin");
  group("a second question submission from the still-pinned pad never includes the previous question or its gap");

  // Answered elsewhere: nothing told the pad, so only the submission can tell it the question is old.
  await page.reload({ waitUntil: "networkidle0" }); await page.waitForFunction(() => window.fixtureReady);
  await call("setInput", firstQuestion); await setScale(100); await open(); await stroke(-.1);
  await call("setInput", { ...firstQuestion, question: { ...firstQuestion.question,
    occurrence: { ...question.question.occurrence, toolCallId: "another-q" } } });
  const inkOnly = await pngSize(images(await call("submit", { accept: false }))[0].data);
  assert.ok(inkOnly[0] < 500 && inkOnly[1] < 500, `another question's picture must be left out: ${inkOnly}`);
  assert.equal(await page.$eval(".drawing-pad-background", image => image.hidden), false, "a refused send changes nothing on screen");
  group("a submission for another question never carries the pad's question picture");

  // The pinned place is remembered across reloads; start this one floating.
  await run(() => localStorage.clear());
  await page.reload({ waitUntil: "networkidle0" }); await page.waitForFunction(() => window.fixtureReady);
  await call("setInput", firstQuestion); await open(); await stroke();
  const zoomLevel = () => run(() => document.querySelector(".drawing-pad-zoom > span:nth-child(2) button").textContent);
  const zoomKeys = async expected => {
    for (const [key, level] of expected) {
      await page.keyboard.press(key); await page.evaluate(() => new Promise(requestAnimationFrame));
      assert.equal(await zoomLevel(), level, `after ${key}`);
    }
  };
  for (const pinned of [false, true]) {
    if (pinned) {
      await page.click("[data-page-surface-corner-pin]");
      await page.waitForSelector("[data-right-panel-entry] .drawing-pad-ink", { visible: true });
    }
    await page.focus(".drawing-pad-viewport");
    await zoomKeys([["=", "110%"], ["=", "125%"], ["-", "110%"], ["0", "100%"], ["-", "90%"], ["0", "100%"]]);
    await page.click('.drawing-pad-zoom button[aria-label="Zoom in"]');
    await zoomKeys([["=", "125%"], ["=", "150%"], ["=", "175%"], ["=", "200%"], ["-", "175%"], ["0", "100%"]]);
  }
  // Typing, in the pad or out of it, never zooms; nor do the keys reach a pinned pad from the page.
  for (const parent of [".drawing-pad-root", "body"]) {
    await page.evaluate(parent => { const input = document.createElement("input"); input.id = "typing"; document.querySelector(parent).append(input); input.focus(); }, parent);
    await zoomKeys([["=", "100%"], ["-", "100%"], ["0", "100%"]]);
    assert.deepEqual(await run(() => { const input = document.querySelector("#typing"), value = input.value; input.remove(); return value; }), "=-0");
    assert.equal(await selectedTool(), "Pen");
  }
  await run(() => document.activeElement?.blur()); await zoomKeys([["=", "100%"]]);
  group("-, = and 0 zoom a floating or pinned pad that has focus, and never while typing or from the page");

  // A second keyboard.down of a pressed key is a repeat, as a held key sends.
  const press = async (key, level, message) => {
    await page.keyboard.down(key); await page.evaluate(() => new Promise(requestAnimationFrame));
    assert.equal(await zoomLevel(), level, message ?? `a press of ${key}`);
  };
  await page.focus(".drawing-pad-viewport"); await page.keyboard.press("0");
  await press("=", "110%"); await press("=", "125%", "a repeat steps again"); await press("=", "150%");
  await page.keyboard.up("="); await press("-", "125%"); await press("-", "110%", "zoom out repeats too");
  await page.keyboard.up("-");
  for (const [name, interrupt] of [["a modifier", () => page.keyboard.press("Shift")], ["leaving the window", () => run(() => window.dispatchEvent(new Event("blur")))]]) {
    await page.keyboard.press("0"); await press("=", "110%"); await interrupt();
    await press("=", "110%", `${name} stops the repeats`); await page.keyboard.up("=");
  }
  await call("rebind", "zoom-in", "]"); await page.focus(".drawing-pad-viewport"); await page.keyboard.press("0");
  await press("]", "110%"); await press("]", "125%", "a rebound key repeats"); await page.keyboard.up("]");
  await call("rebind", "zoom-in", "mod+shift+k"); await page.focus(".drawing-pad-viewport"); await page.keyboard.press("0");
  await page.keyboard.down("Meta"); await page.keyboard.down("Shift");
  await press("k", "110%"); await press("k", "125%", "a Cmd combination repeats");
  await page.keyboard.up("k"); await page.keyboard.up("Shift"); await page.keyboard.up("Meta");
  await call("resetBindings");
  group("holding a zoom step key, rebound or not, keeps stepping until it is released or interrupted");

  await page.focus(".drawing-pad-viewport");
  await page.keyboard.press("e"); assert.equal(await selectedTool(), "Pen", "Eraser has no default shortcut");
  await call("rebind", "pen", "p"); await call("rebind", "eraser", "e");
  const beforeSelecting = await ink();
  await page.keyboard.press("e"); assert.equal(await selectedTool(), "Eraser");
  await page.keyboard.press("e"); assert.equal(await selectedTool(), "Eraser");
  await run(() => document.activeElement?.blur());
  await page.keyboard.press("p"); assert.equal(await selectedTool(), "Eraser", "Pen does not run from the lesson");
  await page.focus(".drawing-pad-viewport");
  await page.keyboard.press("p"); assert.equal(await selectedTool(), "Pen");
  await page.keyboard.press("p"); assert.equal(await selectedTool(), "Pen");
  assert.equal(await ink(), beforeSelecting, "selecting a tool does not edit the ink");
  await call("resetBindings");
  group("bound Pen and Eraser keys select only in the focused pad, without toggling or changing ink");

  await run(() => localStorage.clear());
  await page.reload({ waitUntil: "networkidle0" }); await page.waitForFunction(() => window.fixtureReady);
  await call("showQuestion", false); await call("setInput", firstQuestion);
  await run(() => { document.querySelector("#registered-frame [data-right-panel]").style.width = "320px"; });
  await open(); await page.click("[data-page-surface-corner-pin]");
  await page.waitForSelector("[data-right-panel-entry] .drawing-pad-ink", { visible: true }); await waitForSheet(); await stroke();
  const zoomStaysClear = async (name, statusShown) => {
    const layout = await run(() => {
      const box = rect => ({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width });
      const status = document.querySelector(".drawing-pad-status"), text = document.createRange(); text.selectNodeContents(status);
      return { pad: box(document.querySelector(".drawing-pad-root").getBoundingClientRect()),
        zoom: box(document.querySelector(".drawing-pad-zoom").getBoundingClientRect()),
        tools: [...document.querySelectorAll(".drawing-pad-tools > *")].map(node => box(node.getBoundingClientRect())),
        status: status.hidden ? [] : [...text.getClientRects()].map(box) };
    });
    const { pad, zoom } = layout;
    assert.ok(pad.width <= 320, `${name}: the pad is narrow, ${pad.width}px`);
    assert.ok(zoom.left >= pad.left && zoom.right <= pad.right && zoom.bottom <= pad.bottom, `${name}: the zoom controls are inside the pad`);
    assert.equal(layout.status.length > 0, statusShown, `${name}: status text`);
    for (const other of [...layout.tools, ...layout.status]) assert.ok(other.right <= zoom.left || other.left >= zoom.right ||
      other.bottom <= zoom.top || other.top >= zoom.bottom, `${name}: the zoom controls overlap ${JSON.stringify(other)}`);
  };
  await zoomStaysClear("question off", false);
  await run(() => { window.fixture.holdMarkdown = true; }); await call("showQuestion", true);
  await page.waitForFunction(() => window.fixture.pendingMarkdown() > 0); await zoomStaysClear("question preparing", true);
  await run(() => { window.fixture.holdMarkdown = false; }); await call("releaseMarkdown"); await waitForSheet();
  await zoomStaysClear("question on", false);
  await page.screenshot({ path: path.join(evidence, "narrow-question-on.png") });
  await call("showQuestion", false); await run(() => { window.fixture.failMarkdown = true; });
  await call("setTheme", "light"); await call("showQuestion", true);
  await page.waitForSelector('.drawing-pad-status[role="alert"]:not([hidden])'); await zoomStaysClear("question failed", true);
  await run(() => { window.fixture.failMarkdown = false; }); await call("setTheme", "dark");
  group("at 320px the zoom controls stay clear of the toolbar and status text, with the question off, preparing, on and failed");

  // A pinned 320px pad: the question wraps to it, and what cannot wrap shrinks into it.
  const mark = color => `\\color{${color}}{\\rule{1em}{1em}}`;
  const sum = Array.from({ length: 12 }, (_, i) => `a_{${i}}x^{${i}}`).join("+");
  const wide = { ...firstQuestion, question: { ...firstQuestion.question, id: "wide", mode: "single-select", question:
      `A ball is thrown upward at 20 m/s from the top of a 45 m building. How long does it take to reach the ground?\n\n$$\n${sum}+${mark("#ff00ff")}\n$$`,
    context: `Inline $${sum}+${mark("#00ff00")}$ too.\n\n| acceleration | displacement | instantaneous | gravitational | measurement |\n|---|---|---|---|---|\n| a | b | c | d | $${mark("#00ffff")}$ |`,
    options: [{ value: "a", label: "About five seconds, landing at thirty metres per second downward" },
      { value: "b", label: "```\nconst landing_speed = Math.sqrt(initial_speed ** 2 + 2 * gravity * building_height);\n```" },
      { value: "c", label: "```mermaid\nflowchart LR\n  A[Thrown upward] --> B[Highest point] --> C[Passes the roof] --> D[Still falling] --> E[Reaches the ground]\n  style E fill:#ff8800\n```" }],
    occurrence: { ...firstQuestion.question.occurrence, toolCallId: "wide" } } };
  const asSessionPage = () => run(() => document.querySelector("#registered-frame").setAttribute("data-session-surface", ""));
  const picture = () => run(() => {
    const image = document.querySelector(".drawing-pad-background"), pad = document.querySelector(".drawing-pad-root").getBoundingClientRect();
    const r = image.getBoundingClientRect(), zoom = document.querySelector(".drawing-pad-zoom").getBoundingClientRect();
    const canvas = document.createElement("canvas"); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d"); context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const marks = [[255, 0, 255], [0, 255, 0], [0, 255, 255], [255, 136, 0]].map(color => {
      let count = 0;
      for (let i = 0; i < pixels.length; i += 4) if (color.every((value, c) => Math.abs(pixels[i + c] - value) < 40)) count++;
      return count;
    });
    return { src: image.src, width: r.width, height: r.height, natural: image.naturalWidth, padWidth: pad.width,
      left: r.left - pad.left, right: pad.right - r.right, aboveZoom: zoom.top - r.bottom, marks };
  });
  const wrappedTo = width => page.waitForFunction(width => {
    const image = document.querySelector(".drawing-pad-background");
    return image && !image.hidden && image.complete && image.naturalWidth === width && image.getBoundingClientRect().width === width;
  }, {}, width);
  const panelWidth = width => page.evaluate(width => { document.querySelector("#registered-frame [data-right-panel]").style.width = `${width}px`; }, width);
  const whole = (shot, name) => {
    assert.equal(shot.natural, shot.width, `${name}: nothing had to widen the picture`);
    for (const [i, count] of shot.marks.entries()) assert.ok(count >= 4, `${name}: the end of wide content ${i} is in the picture, ${shot.marks}`);
  };
  await run(() => localStorage.clear());
  await page.reload({ waitUntil: "networkidle0" }); await page.waitForFunction(() => window.fixtureReady);
  await call("showQuestion", true); await call("setInput", wide); await asSessionPage(); await setScale(100); await panelWidth(320);
  await open(); await wrappedTo(670); whole(await picture(), "wide floating pad");
  await page.click("[data-page-surface-corner-pin]");
  await page.waitForSelector("[data-right-panel-entry] .drawing-pad-ink", { visible: true }); await wrappedTo(296);
  const narrow = await picture(); whole(narrow, "320px pinned pad");
  await noQuestionControl("320px pinned pad"); assert.equal(narrow.padWidth, 320); assert.equal(narrow.left, 12); assert.equal(narrow.right, 12);
  assert.ok(narrow.aboveZoom >= 8, `the question stays clear of the zoom buttons: ${narrow.aboveZoom}`);
  await page.screenshot({ path: path.join(evidence, "narrow-question-wrapped.png") });
  fs.writeFileSync(path.join(evidence, "narrow-question-picture.png"), Buffer.from(narrow.src.split(",")[1], "base64"));
  await panelWidth(440); await wrappedTo(416); await panelWidth(320); await wrappedTo(296);
  await stroke();
  const inked = await picture(), sentImage = images(await call("submit", { accept: false }))[0].data;
  assert.equal((await pngSize(sentImage))[0], 344, "the sent picture has the question as wrapped, plus its margin");
  await panelWidth(440); await new Promise(resolve => setTimeout(resolve, 1500));
  assert.equal((await picture()).src, inked.src, "a resize never re-wraps a question under ink");
  assert.equal(images(await call("submit", { accept: false }))[0].data, sentImage);
  await call("setTheme", "light");
  await page.waitForFunction(previous => document.querySelector(".drawing-pad-background").src !== previous, {}, inked.src); await waitForSheet();
  const repainted = await picture(); whole(repainted, "after a theme change");
  assert.deepEqual([repainted.width, repainted.height], [inked.width, inked.height], "a theme repaint keeps the wrapping");
  await call("setTheme", "dark");
  group("a question wraps to a 320px pad, wide formulas and tables shrink into it, and ink keeps it from re-wrapping");
  // Math that is wider than a narrow pad: nothing is cut off, painted over by a scrollbar or printed on top of itself.
  const squares = "\\sqrt{(x_2-x_1)^2+(y_2-y_1)^2+(z_2-z_1)^2+(w_2-w_1)^2}";
  const terms = Array.from({ length: 16 }, (_, i) => `a_{${i}}`).join("+");
  const math = { ...firstQuestion, question: { ...firstQuestion.question, id: "math", question:
      `What is $\\color{#00ff00}{${squares}}$?\n\n$$\nd=${squares}\n$$\n\n$$\n\\sqrt{${terms}}\n$$\n\n$$\n\\overbrace{1+2+3+4+5+6+7+8+9+10+11+12+13}^{91}\n$$\n\n$$\ns = ut + \\frac{1}{2}at^2 = 20\\cdot 3 + 5 \\cdot 9 = ${mark("#ff00ff")} \\tag{\\color{#ff8800}{\\rule{1em}{1em}}}\n$$`,
    occurrence: { ...firstQuestion.question.occurrence, toolCallId: "math" } } };
  const inspect = () => run(() => {
    const image = document.querySelector(".drawing-pad-background"), { naturalWidth: width, naturalHeight: height } = image;
    const canvas = document.createElement("canvas"); canvas.width = width; canvas.height = height;
    const context = canvas.getContext("2d"); context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, width, height).data;
    const boxes = [[0, 255, 0], [255, 0, 255], [255, 136, 0]].map(() => ({ left: width, right: -1, top: height, bottom: -1 }));
    let bar = 0, rows = 0;
    for (let y = 0; y < height; y++) {
      let grey = 0;
      for (let x = 0; x < width; x++) {
        const [r, g, b] = pixels.subarray((y * width + x) * 4);
        if (Math.abs(r - g) < 8 && Math.abs(g - b) < 8 && r > 40 && r < 130) grey++;
        for (const [i, color] of [[0, 255, 0], [255, 0, 255], [255, 136, 0]].entries()) if (Math.abs(r - color[0]) < 60 && Math.abs(g - color[1]) < 60 && Math.abs(b - color[2]) < 60) {
          const box = boxes[i]; box.left = Math.min(box.left, x); box.right = Math.max(box.right, x); box.top = Math.min(box.top, y); box.bottom = Math.max(box.bottom, y);
        }
      }
      rows = grey > width / 2 ? rows + 1 : 0; bar = Math.max(bar, rows);
    }
    const [formula, end, tag] = boxes;
    let after = 0;
    for (let y = formula.top; y <= formula.bottom; y++) for (let x = formula.right + 1; x < width; x++) if (pixels[(y * width + x) * 4] > 160 && pixels[(y * width + x) * 4 + 2] > 160) after++;
    return { src: image.src, natural: width, shown: image.getBoundingClientRect().width, after, bar, end, tag };
  });
  const readable = async (width, name) => {
    await wrappedTo(width).catch(async error => {
      const found = await page.$eval(".drawing-pad-background", image => image.naturalWidth);
      throw new Error(`${name}: the picture is ${found}px wide, not ${width}px`, { cause: error });
    });
    const shot = await inspect();
    fs.writeFileSync(path.join(evidence, `math-${name}.png`), Buffer.from(shot.src.split(",")[1], "base64"));
    assert.equal(shot.natural, width, `${name}: nothing had to widen the picture`);
    assert.ok(shot.after >= 8, `${name}: the question mark after the long formula is in the picture: ${shot.after}`);
    assert.ok(shot.bar < 4, `${name}: no scrollbar is painted into the picture: ${shot.bar} rows`);
    assert.ok(shot.end.right >= 0 && shot.tag.left > shot.end.right, `${name}: the formula's number stays clear of its end: ${JSON.stringify([shot.end, shot.tag])}`);
    return shot;
  };
  await run(() => localStorage.clear());
  await page.reload({ waitUntil: "networkidle0" }); await page.waitForFunction(() => window.fixtureReady);
  await call("showQuestion", true); await call("setInput", math); await asSessionPage(); await setScale(100); await panelWidth(320);
  await open(); await readable(670, "floating");
  await page.click("[data-page-surface-corner-pin]");
  await page.waitForSelector("[data-right-panel-entry] .drawing-pad-ink", { visible: true }); await readable(296, "320px");
  await panelWidth(440); await readable(416, "440px");
  await panelWidth(320); await wrappedTo(296); await stroke();
  const darkPicture = (await inspect()).src;
  await call("setTheme", "light");
  await page.waitForFunction(previous => document.querySelector(".drawing-pad-background").src !== previous, {}, darkPicture); await waitForSheet();
  const light = await page.$eval(".drawing-pad-background", image => image.src);
  await call("setTheme", "dark");
  await page.waitForFunction(previous => document.querySelector(".drawing-pad-background").src !== previous, {}, light); await waitForSheet();
  await readable(296, "repainted");
  group("long math in a narrow question keeps its punctuation and numbering, without scrollbars, through a theme repaint");
  fs.writeFileSync(path.join(evidence, "results.json"), JSON.stringify({ groups, errors, denied, requests }, null, 2));
  console.log(`Drawing Pad browser proof: ${groups.length} groups; evidence ${evidence}`);
  }
} catch (error) {
  console.error(`Drawing Pad browser proof failed; evidence ${evidence}`, { errors, denied });
  fs.writeFileSync(path.join(evidence, "failure.json"), JSON.stringify({ groups, errors, denied, error: String(error) }, null, 2));
  if (page) { fs.writeFileSync(path.join(evidence, "failure.html"), await page.content()); await page.screenshot({ path: path.join(evidence, "failure.png") }); }
  throw error;
} finally { await browser?.close(); if (server) await new Promise(resolve => server.close(resolve)); }
