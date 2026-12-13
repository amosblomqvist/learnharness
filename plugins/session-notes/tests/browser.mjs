/** Functional smoke in the actual LearnHarness right panel. Font mocking is only
 * for this offline behavior check; this script does not judge appearance. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import puppeteer from "puppeteer-core";
import { stopOwnedSmokeServer } from "../../../scripts/lib/owned-smoke-lifetime.mjs";

const root = path.resolve(import.meta.dirname, "../../..");
const plugin = path.join(root, "plugins/session-notes/dist");
const chrome = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
assert.ok(fs.existsSync(chrome), "Set CHROME_PATH to local Chrome/Chromium");
assert.ok(fs.existsSync(path.join(root, "core-plugins")), "Run npm run plugins:build-core first");
assert.ok(fs.existsSync(path.join(plugin, "manifest.json")), "Build Session Notes first");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "lh-session-notes-"));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let server, browser, logs = "";
try {
  const data = path.join(home, "data"), auth = path.join(home, "auth.json");
  const install = path.join(data, "plugins/session-notes");
  fs.mkdirSync(path.join(install, "data"), { recursive: true });
  fs.cpSync(plugin, path.join(install, "dist"), { recursive: true });
  fs.mkdirSync(path.join(data, "chats"));
  fs.writeFileSync(auth, "{}");
  fs.writeFileSync(path.join(data, "plugins-state.json"), JSON.stringify({ version: 1, communityEnabled: true, enabled: { "session-notes": true } }));
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  const at = "2026-12-01T00:00:00.000Z";
  const passage = "A native passage for the notes proof.";
  for (const [id, kind] of [["chat_notes_teach", "teach"], ["chat_notes_practice", "practice"]]) {
    fs.writeFileSync(path.join(data, "chats", `${id}.json`), JSON.stringify({ version: 1, id, kind, title: `Notes ${kind}`, createdAt: at, updatedAt: at, tree: { nodes: [], edges: [], version: 1 }, messages: [
      { id: "u", role: "user", content: "Synthetic lesson", timestamp: 1 },
      { id: "a", role: "assistant", api: "openai-completions", provider: "custom", model: "synthetic", usage, stopReason: "stop", timestamp: 2, content: [{ type: "text", text: passage }] },
    ] }));
  }
  const teach = path.join(install, "data/chat_notes_teach.md"), practice = path.join(install, "data/chat_notes_practice.md");
  const source = ["# Proof heading", "Inline $x^2$ and `one` followed by words.", "```ts\nconst answer = 42;\n```", "$$\ny^2 = z\n$$",
    "| Key | Value |\n|---|---|\n| Proof | 42 |", "```mermaid\nflowchart LR\nA-->B\n```", "Last plain text."].join("\n\n");
  fs.writeFileSync(teach, source);
  const require = createRequire(import.meta.url);
  const { getFontAxes } = require("next/dist/compiled/@next/font/dist/google/get-font-axes.js");
  const { getGoogleFontsUrl } = require("next/dist/compiled/@next/font/dist/google/get-google-fonts-url.js");
  const fonts = Object.fromEntries(["JetBrains Mono", "Source Sans 3"].map(family => [getGoogleFontsUrl(family, getFontAxes(family, ["variable"], ["normal"]), "swap"), `@font-face { font-family:'${family}';src:local('Arial');font-weight:100 900; }`]));
  fs.writeFileSync(path.join(home, "fonts.cjs"), `module.exports=${JSON.stringify(fonts)};`);
  const listener = net.createServer(); listener.listen(0, "127.0.0.1"); await once(listener, "listening");
  const port = listener.address().port; await new Promise(resolve => listener.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  const env = { PATH: process.env.PATH, HOME: home, TMPDIR: home, LH_DATA_DIR: data, LH_AUTH_FILE: auth, LH_IGNORE_ENV_KEYS: "1", NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1", NEXT_FONT_GOOGLE_MOCKED_RESPONSES: path.join(home, "fonts.cjs") };
  server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1", "--port", String(port)], { cwd: root, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", chunk => { logs += chunk; }); server.stderr.on("data", chunk => { logs += chunk; });
  const deadline = Date.now() + 60_000;
  while (!logs.includes("Ready in")) {
    if (server.exitCode !== null || Date.now() > deadline) throw new Error("Dev server did not start");
    await delay(100);
  }
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, userDataDir: path.join(home, "browser"), env, args: ["--disable-background-networking", "--disable-sync", "--no-first-run", "--disable-default-apps"] });
  const page = await browser.newPage();
  await browser.defaultBrowserContext().overridePermissions(origin, ["clipboard-read", "clipboard-sanitized-write"]);
  await page.setViewport({ width: 1100, height: 760 });
  page.setDefaultTimeout(15_000);
  const errors = [], forbidden = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.evaluateOnNewDocument(() => localStorage.setItem("lh:keymap", JSON.stringify({ "plugin:session-notes:open-notes": "mod+shift+l" })));
  await page.setRequestInterception(true);
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.origin !== origin) return request.abort();
    if (request.method() === "POST" && /^\/api\/(?:chat|stt|chats\/[^/]+\/side-chats)(?:\/|$)/.test(url.pathname)) { forbidden.push(url.pathname); return request.abort(); }
    return request.continue();
  });
  const edit = '.lh-session-notes .cm-content', heading = `${edit} .lh-notes-block h1`, math = `${edit} .lh-notes-inline .katex[data-tex]`, code = `${edit} .lh-notes-block [data-testid="md-code"]`;
  const inlineCode = `${edit} .lh-notes-inline [data-streamdown="inline-code"]`, displayMath = `${edit} [data-testid="md-math"]`;
  const table = `${edit} table`, mermaid = `${edit} [data-testid="md-mermaid"] svg`;
  const action = '[aria-label="Open Notes"]', close = '[aria-label="Close Notes"]';
  const visible = selector => page.waitForSelector(selector, { visible: true });
  const click = async selector => { await visible(selector); await page.click(selector); };
  const lineIncludes = text => page.waitForFunction(text => [...document.querySelectorAll('.lh-session-notes .cm-line')].some(line => line.textContent.includes(text)), {}, text);
  const goto = session => page.goto(`${origin}/chat/chat_notes_${session}`, { waitUntil: "domcontentloaded", timeout: 120_000 });
  const mod = process.platform === "darwin" ? "Meta" : "Control";
  const chord = async (key, shift = false, commands) => {
    await page.keyboard.down(mod); if (shift) await page.keyboard.down("Shift");
    try { await page.keyboard.press(key, { commands }); } finally { if (shift) await page.keyboard.up("Shift"); await page.keyboard.up(mod); }
  };
  const saved = async (file, expected) => {
    for (let i = 0; i < 80; i++) {
      if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === expected) return;
      await delay(50);
    }
    assert.equal(fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null, expected);
  };

  await goto("teach"); await click(action); await visible(heading); await visible(math); await visible(code);
  const initial = await page.evaluate(({ heading, math, code }) => {
    const inline = document.querySelector(math), lead = inline.closest(".cm-line").firstChild;
    const rect = document.createRange(); rect.setStart(lead, 0); rect.setEnd(lead, 1);
    const panel = document.querySelector("[data-right-panel]").getBoundingClientRect();
    return { formula: inline.dataset.tex, count: document.querySelectorAll(math).length, lineY: rect.getBoundingClientRect().top,
      formulaY: inline.getBoundingClientRect().top, heading: document.querySelector(heading).textContent, code: document.querySelector(code).textContent,
      width: panel.width, documentFits: document.documentElement.scrollWidth === innerWidth };
  }, { heading, math, code });
  assert.equal(initial.heading, "Proof heading"); assert.equal(initial.formula, "x^2"); assert.equal(initial.count, 1);
  assert.match(initial.code, /const answer = 42/); assert.ok(initial.width < 375 && initial.documentFits, JSON.stringify(initial));
  assert.ok(Math.abs(initial.lineY - initial.formulaY) < 14, `formula was not inline: ${JSON.stringify(initial)}`);
  await click(heading); await lineIncludes("# Proof heading"); await visible(math);
  await click(math); await lineIncludes("$x^2$"); const keptHeading = await visible(heading);
  await page.keyboard.type("q"); await chord("z"); await lineIncludes("$x^2$");
  assert.equal(await keptHeading.evaluate((node, selector) => node === document.querySelector(selector), heading), true, "editing a different range must not remount an identical host widget");
  await click(inlineCode); await lineIncludes("`one`");
  await click(code); await lineIncludes("```ts"); await visible(heading); await visible(math);
  await click(displayMath); await lineIncludes("y^2 = z"); await visible(code);
  await click(table); await lineIncludes("| Key | Value |"); await visible(displayMath);
  await click(mermaid); await lineIncludes("flowchart LR"); await visible(table);
  await dragAcrossInlineWidgets();
  await chord("a");
  assert.equal(await page.evaluate(() => getSelection().toString()), source, "the cross-widget selection exposes the full Markdown source");
  await chord("c", false, ["Copy"]);
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), source, "copy uses the selected Markdown source, including widget delimiters");
  await page.keyboard.press("ArrowRight");
  await page.evaluate(() => navigator.clipboard.writeText(" Pasted")); await chord("v", false, ["Paste"]);
  await lineIncludes("Last plain text. Pasted");
  await chord("z"); await lineIncludes("Last plain text.");
  await chord("z", true); await lineIncludes("Last plain text. Pasted");
  const cdp = await page.createCDPSession();
  await cdp.send("Input.imeSetComposition", { text: "学", selectionStart: 1, selectionEnd: 1 });
  await cdp.send("Input.insertText", { text: "学" });
  await lineIncludes("Last plain text. Pasted学");
  await click(close);
  const edited = `${source} Pasted学`;
  await saved(teach, edited);
  await page.evaluate(passage => {
    const para = [...document.querySelectorAll('p')].find(p => p.textContent === passage);
    const range = document.createRange(); range.selectNodeContents(para);
    const selected = getSelection(); selected.removeAllRanges(); selected.addRange(range);
    para.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  }, passage);
  await click('[data-testid="selection-toolbar"] button[aria-label="Add to Notes"]');
  await saved(teach, `${edited}\n\n${passage}`);
  assert.equal(await page.$(edit), null, "selection action should not open Notes");
  await chord("l", true); await visible(heading); await lineIncludes(passage);
  await click('[data-session-id="chat_notes_practice"]'); await page.waitForFunction(() => location.pathname.endsWith("_practice"));
  await click(action); await visible(edit);
  assert.equal(fs.existsSync(practice), false, "visiting an empty note must not create one");
  await click(edit); await page.keyboard.type("Practice note");
  await click('[data-session-id="chat_notes_teach"]'); await page.waitForFunction(() => location.pathname.endsWith("_teach"));
  await saved(practice, "Practice note"); await visible(heading); await lineIncludes(passage);
  assert.equal(fs.readFileSync(teach, "utf8"), `${edited}\n\n${passage}`);

  await click('[data-session-id="chat_notes_practice"]'); await page.waitForFunction(() => location.pathname.endsWith("_practice")); await visible(edit);
  const tall = `Before tall.\n\n\`\`\`text\n${Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of the tall block`).join("\n")}\n\`\`\`\n\nAfter tall.`;
  await click(edit); await chord("a"); await page.evaluate(text => navigator.clipboard.writeText(text), tall); await chord("v", false, ["Paste"]);
  await codeAndAnchor();
  assert.deepEqual(errors, []); assert.deepEqual(forbidden, []);
  console.log(`Session Notes: actual right panel (${Math.round(initial.width)}px), heading/inline and display math/inline and fenced code/tables/Mermaid, local source reveal with tall-block scroll anchoring, pointer selection, clipboard/undo/IME, tab close/session switch, closed append, shortcut and panel restoration.`);

  async function dragAcrossInlineWidgets() {
    await page.$eval(heading, node => node.scrollIntoView({ block: "start" }));
    const begin = await page.$eval(heading, node => {
      const rect = node.getBoundingClientRect();
      return { x: rect.left + 5, y: rect.top + rect.height / 2 };
    });
    await page.mouse.move(begin.x, begin.y);
    await page.mouse.down();
    await lineIncludes("# Proof heading");
    const end = await page.$eval(edit, node => {
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const text = walker.currentNode;
        if (!text.textContent.includes("followed by words.")) continue;
        const range = document.createRange(); range.setStart(text, text.length - 1); range.setEnd(text, text.length);
        const rect = range.getBoundingClientRect();
        return { x: rect.right, y: rect.top + rect.height / 2 };
      }
      throw new Error("Missing prose after inline widgets");
    });
    await page.mouse.move(end.x, end.y, { steps: 4 });
    await page.mouse.up();
    assert.match(await page.evaluate(() => getSelection().toString()), /Inline \$x\^2\$ and `one`/, "drag selection must cross rich inline ranges in source coordinates");
  }
  async function codeAndAnchor() {
    await page.waitForFunction(selector => {
      const node = document.querySelector(selector);
      const scroller = node?.closest('.cm-scroller');
      return scroller && node.getBoundingClientRect().height > 1000 && scroller.scrollHeight - scroller.clientHeight >= 500;
    }, {}, code);
    await settlePaint();
    await page.$eval(code, node => { node.closest('.cm-scroller').scrollTop = 500; });
    await settlePaint();
    const coords = await page.$eval(code, node => {
      const scroller = node.closest('.cm-scroller');
      const rect = scroller.getBoundingClientRect();
      return { x: rect.left + 100, y: rect.top + 175, scroll: scroller.scrollTop };
    });
    assert.ok(coords.scroll >= 450, `tall code did not scroll: ${JSON.stringify(coords)}`);
    await page.mouse.click(coords.x, coords.y);
    await settlePaint();
    const caret = await page.evaluate(() => {
      const editor = document.querySelector('.lh-session-notes .cm-content');
      const selection = getSelection();
      return { focused: editor === document.activeElement, text: selection.focusNode?.textContent,
        y: selection.rangeCount ? selection.getRangeAt(0).getBoundingClientRect().top : null,
        scroll: editor.closest('.cm-scroller').scrollTop };
    });
    assert.ok(caret.focused && /Line \d+ of the tall block/.test(caret.text), `click within tall code did not reveal its nearby source: ${JSON.stringify(caret)}`);
    assert.ok(Math.abs(caret.y - coords.y) < 70, `entering tall code shifted the caret to a different viewport region: ${JSON.stringify({ coords, caret })}`);
  }
  function settlePaint() { return page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))); }
} catch (error) {
  console.error(logs.slice(-6000));
  throw error;
} finally {
  try { await browser?.close(); }
  finally {
    await stopOwnedSmokeServer(server);
    fs.rmSync(home, { recursive: true, force: true });
  }
}
