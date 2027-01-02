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
import { pathToFileURL } from "node:url";
import puppeteer from "puppeteer-core";
import { stopOwnedSmokeServer } from "../../../scripts/lib/owned-smoke-lifetime.mjs";
import { definition as codingQuestion } from "../../coding-questions/src/contract.ts";

const root = path.resolve(import.meta.dirname, "../../..");
const plugin = path.join(root, "core-plugins/session-notes");
const chrome = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
assert.ok(fs.existsSync(chrome), "Set CHROME_PATH to local Chrome/Chromium");
assert.ok(fs.lstatSync(plugin, { throwIfNoEntry: false })?.isDirectory() && fs.existsSync(path.join(plugin, "manifest.json")),
  "Stage Session Notes with npm run plugins:build-core on LearnHarness 0.9.0 or later");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "lh-session-notes-"));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let server, browser, logs = "";
try {
  const data = path.join(home, "data"), auth = path.join(home, "auth.json");
  const notesData = path.join(data, "core-plugin-data/session-notes");
  fs.mkdirSync(path.join(data, "chats"), { recursive: true });
  fs.writeFileSync(auth, "{}");
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  const at = "2026-12-01T00:00:00.000Z";
  const passage = "A native passage for the notes proof.";
  const richPassage = "## Reusable notes\n\nKeep this **emphasis** and *stress*.\n\n4. First item\n5. Second item";
  const copiedRichPassage = richPassage.replace(/^([45]\.) /gm, "$1  ");
  const footnote = "This has a footnote[^one].\n\n[^one]: Visible footnote paragraph.";
  const footnoteQuote = "This has a footnote.\nFootnotes\nVisible footnote paragraph.";
  const details = "Detail start.\n\n<details><summary>Visible summary</summary><p>Closed detail text</p></details>\n\nDetail end.";
  // Both the legacy Turndown punctuation escapes and the selection-specific
  // escapes must paint as literal characters when the Notes line is inactive.
  const escapeCases = [
    ["7) literal prose", "7&#41; literal prose", String.raw`7\) literal prose`],
    ["8. literal period", "8&#46; literal period"],
    ["- literal dash", "&#45; literal dash"],
    ["+ literal plus", "&#43; literal plus"],
    ["= literal equals", "&#61; literal equals"],
    ["# literal hash", "&#35; literal hash"],
    ["> literal quote", "&#62; literal quote"],
    ["~~~ literal tilde fence", "&#126;&#126;&#126; literal tilde fence"],
    ["Marks: `ticks` *stars* _underscores_ [brackets] and $ < ~", "Marks: &#96;ticks&#96; &#42;stars&#42; &#95;underscores&#95; &#91;brackets&#93; and &#36; &#60; &#126;"],
    ["| Key |\n| --- |\n| Value |", "&#124; Key &#124;  \n&#124; --- &#124;  \n&#124; Value &#124;"],
    ["Split: &#41; and &amp;.", "Split: &#38;#41; and &#38;amp;.", "Split: &amp;<span>#41;</span> and &amp;<span>amp;</span>."],
    ["7) split-marker literal prose.", "7&#41; split-marker literal prose.", "7<span>)</span> split-marker literal prose."],
    ["Format keeps nested bold, nested stress and nested() code.",
      "Format keeps **nested bold**, *nested stress* and `nested()` code.",
      "Format <span>keeps <strong><span>nested bold</span></strong></span>, *<span>nested stress</span>* and <span><code>nested()</code></span> code."],
    [String.raw`Escapes: \[x\], \(y\), &copy; &#42; &#x2a;`, "Escapes: &#92;&#91;x&#92;&#93;, &#92;(y&#92;), &#38;copy; &#38;#42; &#38;#x2a;"],
  ];
  const escapedProse = escapeCases.map(([, markdown]) => markdown).join("\n\n");
  const nativeProse = escapeCases.map(([, markdown, source = markdown]) => source).join("\n\n");
  const labeledLink = "Link start [visible **bold** label](https://example.test/private) link end.";
  for (const [id, kind] of [["chat_notes_teach", "teach"], ["chat_notes_practice", "practice"], ["chat_notes_latest", "teach"]]) {
    fs.writeFileSync(path.join(data, "chats", `${id}.json`), JSON.stringify({ version: 1, id, kind, title: `Notes ${kind}`, createdAt: at, updatedAt: at, tree: { nodes: [], edges: [], version: 1 }, messages: [
      { id: "u", role: "user", content: "Synthetic lesson", timestamp: 1 },
      { id: "a", role: "assistant", api: "openai-completions", provider: "custom", model: "synthetic", usage, stopReason: "stop", timestamp: 2, content: [{ type: "text", text: [richPassage, passage, details, nativeProse, labeledLink, footnote].join("\n\n") }] },
    ] }));
  }
  const writeLesson = (name, record) => {
    const id = "chat_notes_" + name;
    fs.writeFileSync(path.join(data, "chats", id + ".json"), JSON.stringify({
      version: 1, id, kind: "teach", title: "Notes " + name.replaceAll("_", " "), createdAt: at, updatedAt: at,
      tree: { nodes: [], edges: [], version: 1 }, ...record,
    }));
    return path.join(notesData, id + ".md");
  };
  const assistantMessage = (id, content, timestamp, extra = {}) => ({
    id, role: "assistant", api: "openai-completions", provider: "custom", model: "synthetic",
    usage, stopReason: "stop", timestamp, content, ...extra,
  });
  const sideLearner = "Side learner hypothesis";
  const sidePhrase = "side helper detail";
  const sideParent = "A synthetic lesson with a settled side discussion.";
  const sourceSide = writeLesson("side_sources", {
    messages: [
      { id: "side_start", role: "user", content: "Synthetic lesson", timestamp: 1 },
      assistantMessage("side_parent", [{ type: "text", text: sideParent }], 2),
    ],
    sideChats: [{
      id: "side_notes_proof", anchor: { messageId: "side_parent", partId: "side_parent-t0", blockIndex: 0, blockText: sideParent },
      open: false, createdAt: at, messages: [
        { id: "side_user", role: "user", text: sideLearner, at },
        { id: "side_helper", role: "assistant", text: "Keep **" + sidePhrase + "** here.", at },
      ],
    }],
  });
  const historicalPrompt = "saved prompt fragment";
  const solutionPhrase = "revealed solution fragment";
  const savedCode = "savedKeep";
  const draftCode = "draftKeep";
  const makeQuestion = (id, timestamp, question, starterCode, modelSolution) => {
    const toolName = codingQuestion.teach.toolName, callId = "call_" + id;
    const input = {
      type: "predict", nodeId: "notes_fixture_node", question,
      payload: { language: "javascript", starterCode, modelSolution, tests: { program: "node", args: ["-"], code: "process.exit(1)" } },
    };
    const identity = { questionId: "q_" + id, pluginId: "coding-questions", typeId: codingQuestion.id, contractVersion: codingQuestion.contractVersion };
    const snapshot = {
      ...identity, protocolVersion: 2, requiresGrading: true, label: codingQuestion.label, variant: "teach",
      occurrence: { messageId: id, contentIndex: 0, toolCallId: callId, toolName },
      input, questionSchema: codingQuestion.questionSchema, answerSchema: codingQuestion.answerSchema,
      showThinking: true, requiresAnswerRefinement: false,
    };
    return {
      identity, toolName, callId, occurrence: snapshot.occurrence,
      pose: assistantMessage(id, [{ type: "toolCall", id: callId, name: toolName, arguments: input }], timestamp,
        { stopReason: "toolUse", lhQuestions: { 0: snapshot } }),
    };
  };
  const answered = makeQuestion("notes_answered", 2, "Read the **" + historicalPrompt + "** now.", "", "Keep **" + solutionPhrase + "**.");
  const pending = makeQuestion("notes_pending", 5, "Select code without submitting.", "const draftKeep = 3;\nconst DRAFT_NOT_HIGHLIGHTED = 4;", "PENDING_SOLUTION_MUST_STAY_HIDDEN");
  const sourceCoding = writeLesson("coding_sources", {
    messages: [
      { id: "coding_start", role: "user", content: "Synthetic coding lesson", timestamp: 1 },
      answered.pose,
      { id: "saved_answer", role: "toolResult", toolCallId: answered.callId, toolName: answered.toolName, content: [{ type: "text", text: "Saved answer" }],
        details: { ...answered.identity, kind: "plugin-question", answer: "const savedKeep = 1;\nconst SAVED_NOT_HIGHLIGHTED = 2;", answeredAt: at,
          grading: { error: "Synthetic historical outcome" } }, lhQuestionOccurrence: answered.occurrence, timestamp: 3, isError: false },
      assistantMessage("notes_reviewed", [{ type: "text", text: "The saved answer has been reviewed." }], 4),
    ],
  });
  const sourceDraft = writeLesson("coding_draft", {
    messages: [
      { id: "coding_draft_start", role: "user", content: "Synthetic coding draft", timestamp: 1 },
      pending.pose,
    ],
  });
  const teach = path.join(notesData, "chat_notes_teach.md"), practice = path.join(notesData, "chat_notes_practice.md");
  const source = ["# Proof heading", "Inline $x^2$ and `one` followed by words.", "```ts\nconst answer = 42;\n```", "$$\ny^2 = z\n$$",
    "| Key | Value |\n|---|---|\n| Proof | 42 |", "```mermaid\nflowchart LR\nA-->B\n```", "Last plain text."].join("\n\n");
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
  let rejectSaves = false, writes = 0, holdRead;
  page.on("pageerror", error => errors.push(error.message));
  await page.setRequestInterception(true);
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.origin !== origin) return request.abort();
    if (request.method() === "POST" && /^\/api\/(?:chat|stt|chats\/[^/]+\/side-chats)(?:\/|$)/.test(url.pathname)) {
      forbidden.push({ path: url.pathname, body: request.postData() }); return request.abort();
    }
    if (url.pathname === "/api/plugins/session-notes/call") {
      const op = JSON.parse(request.postData() ?? "{}").operation;
      if (op === "read-note" && holdRead) {
        const hold = holdRead;
        holdRead = undefined;
        hold(request);
        return;
      }
      if (op === "save-note") {
        writes++;
        if (rejectSaves) return request.respond({ status: 500, contentType: "application/json", body: '{"error":"Synthetic disk failure"}' });
      }
    }
    return request.continue();
  });
  const edit = '.lh-session-notes .cm-content', heading = `${edit} [data-lh-md-heading="1"]`, math = `${edit} .lh-md-editor-inline .katex[data-tex]`;
  const code = `${edit} [data-lh-md-code="body"]`, codeEnd = `${edit} [data-lh-md-code="close"]`;
  const inlineCode = `${edit} [data-streamdown="inline-code"]`, displayMath = `${edit} [data-testid="md-math"]`;
  const table = `${edit} table`, mermaid = `${edit} [data-testid="md-mermaid"] svg`;
  const action = '[aria-label="Open Notes"]', close = '[aria-label="Close Notes"]';
  const composer = '[data-testid="composer"] [contenteditable="true"]';
  const visible = selector => page.waitForSelector(selector, { visible: true });
  const click = async selector => { await visible(selector); await page.click(selector); };
  const lineIncludes = text => page.waitForFunction(text => [...document.querySelectorAll('.lh-session-notes .cm-line')].some(line => line.textContent.includes(text)), {}, text);
  const errorBanner = '.lh-session-notes-error';
  const notice = text => page.waitForFunction((selector, text) => document.querySelector(`${selector}:not([hidden]) [role=status]`)?.textContent.includes(text), {}, errorBanner, text);
  const noError = () => page.waitForSelector(`${errorBanner}:not([hidden])`, { hidden: true });
  const goto = session => page.goto(`${origin}/chat/chat_notes_${session}`, { waitUntil: "domcontentloaded", timeout: 120_000 });
  const focused = selector => page.waitForFunction(selector => document.activeElement?.matches(selector), {}, selector);
  async function openWithShortcut() {
    // Dispatch to the actual host keyboard handler, not Chrome's reserved
    // incognito accelerator, and prove that the configured default claimed it.
    const claimed = await page.evaluate(() => !(document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", {
      key: "N", code: "KeyN", shiftKey: true, metaKey: true, bubbles: true, cancelable: true,
    })));
    assert.equal(claimed, true, "the host dispatches the default Notes shortcut");
    await focused(edit);
    await settlePaint();
    assert.equal(await page.$eval(edit, editor => document.activeElement === editor), true);
  }
  const pauseNextRead = () => new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { holdRead = undefined; reject(new Error("No Notes read to hold")); }, 15_000);
    holdRead = request => { clearTimeout(timeout); resolve(request); };
  });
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

  await goto("teach");
  const pluginInfo = await page.evaluate(async () => {
    const response = await fetch("/api/plugins");
    if (!response.ok) throw new Error(await response.text());
    return (await response.json()).plugins.find(plugin => plugin.id === "session-notes");
  });
  assert.deepEqual([pluginInfo.origin, pluginInfo.enabled, pluginInfo.status], ["core", false, "disabled"]);
  assert.equal(await page.$(action), null);
  assert.equal(fs.existsSync(notesData), false, "a disabled Core plugin does not create learner data");
  fs.mkdirSync(notesData, { recursive: true });
  fs.writeFileSync(teach, source);
  fs.writeFileSync(path.join(notesData, "chat_notes_latest.md"), [
    ...Array.from({ length: 180 }, (_, i) => `Note ${i + 1}: ${"An earlier observation. ".repeat(4)}`), "Newest saved note.",
  ].join("\n\n"));
  await page.evaluate(async () => {
    const response = await fetch("/api/plugins/session-notes", {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: true }),
    });
    if (!response.ok) throw new Error(await response.text());
  });
  await checkOpeningPosition();
  const writesBeforeOpening = writes;
  await goto("teach");
  const iconButton = await visible(`button[data-plugin-action="session-notes/open-notes"]${action}`);
  const { __iconNode } = await import(pathToFileURL(path.join(root, "node_modules/lucide-react/dist/esm/icons/notebook-pen.mjs")).href);
  const notebookPen = __iconNode.map(([tag, attrs]) => [tag, attrs.d]);
  const svgPaths = button => [...button.querySelector('svg').children].map(path => [path.localName, path.getAttribute('d')]);
  assert.deepEqual(await iconButton.evaluate(button => [button.textContent.trim(), button.title]), ["", "Open Notes"]);
  assert.deepEqual(await iconButton.evaluate(svgPaths), notebookPen, "Open Notes uses its manifest icon");
  await click(action); await focused(edit); await noError(); await visible(heading); await visible(math); await visible(code); await visible(displayMath); await visible(table);
  await settlePaint();
  assert.deepEqual(await page.evaluate(() => [document.activeElement.getAttribute("aria-label"), getSelection().isCollapsed, getSelection().focusNode?.textContent, getSelection().focusOffset]),
    ["Session notes", true, "Last plain text.", "Last plain text.".length], "the button focuses the fresh editor with a caret at the end");
  await page.keyboard.down("Shift");
  try { await page.keyboard.press("ArrowLeft"); } finally { await page.keyboard.up("Shift"); }
  await click(action); await focused(edit); await settlePaint();
  assert.equal(await page.evaluate(() => getSelection().toString()), ".", "the button returns to the existing selection");
  await openWithShortcut();
  assert.equal(await page.evaluate(() => getSelection().toString()), ".", "the shortcut does not reset a mounted editor's selection");
  assert.equal(writes, writesBeforeOpening, "opening and focusing do not save");
  // Find belongs to the mounted note, not the underlying lesson, and never saves.
  const notesFind = '.lh-md-editor-find input';
  const tally = '.lh-md-editor-find-count';
  const currentHit = '.lh-md-editor-find-current';
  const checkTally = async value => page.waitForFunction((selector, text) => document.querySelector(selector)?.textContent === text, {}, tally, value);

  const findToggle = '.lh-md-editor-find-toggle';
  // Fit the first heading snugly so its last glyph lies under the collapsed
  // magnifier's horizontal footprint, independent of the platform font.
  const closedGlyphHit = await page.$eval(heading, async (line, toggle) => {
    const surface = line.closest('.lh-md-editor');
    const glyph = () => {
      const title = surface.querySelector('[data-lh-md-heading="1"]');
      const walker = document.createTreeWalker(title, NodeFilter.SHOW_TEXT);
      let tail;
      for (let node; (node = walker.nextNode());) if (node.textContent.trim()) tail = node;
      const range = document.createRange();
      range.setStart(tail, tail.length - 1); range.setEnd(tail, tail.length);
      return { title, rect: range.getBoundingClientRect() };
    };
    const editor = surface.getBoundingClientRect(), button = surface.querySelector(toggle);
    const closed = button.getBoundingClientRect();
    surface.style.inlineSize = `${Math.ceil(glyph().rect.right - editor.left + editor.right - closed.right + closed.width / 2)}px`;
    surface.querySelector('.cm-scroller').scrollTop = 0;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const { title, rect } = glyph();
    const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
    const bounds = button.getBoundingClientRect();
    return x > bounds.left && x < bounds.right && title.contains(document.elementFromPoint(x, y));
  }, findToggle);
  assert.ok(closedGlyphHit, "the collapsed magnifier does not cover the first row at a narrow width");
  const restoreFindWidth = () => page.$eval(findToggle, button => button.closest('.lh-md-editor').style.removeProperty('inline-size'));
  await restoreFindWidth();
  const geometry = () => page.evaluate(selector => {
    const button = document.querySelector(selector);
    const shell = button.closest('.lh-md-editor-find');
    const frame = getComputedStyle(shell);
    const bounds = shell.getBoundingClientRect(), editor = shell.parentElement.getBoundingClientRect();
    const scroller = shell.parentElement.querySelector('.cm-scroller').getBoundingClientRect();
    const box = button.getBoundingClientRect();
    return { right: box.right, top: box.top, width: box.width, height: box.height,
      scroller: [scroller.top, scroller.right, scroller.width, scroller.height],
      shellWidth: bounds.width, label: button.getAttribute("aria-label"),
      topGap: bounds.top - editor.top, rightGap: editor.right - bounds.right,
      frame: [frame.border, frame.borderRadius],
      expanded: button.getAttribute("aria-expanded"), glyph: button.querySelector('svg path')?.getAttribute("d"),
      count: document.querySelectorAll(selector).length };
  }, findToggle);
  // At fractional scale the frame's 1px border can round to less than one CSS pixel.
  const hoverInsets = await page.$eval(findToggle, button => {
    const shell = button.closest('.lh-md-editor-find');
    shell.style.zoom = "1.75";
    const frame = shell.getBoundingClientRect(), box = button.getBoundingClientRect();
    shell.style.removeProperty("zoom");
    return [box.left - frame.left, frame.right - box.right, box.top - frame.top, frame.bottom - box.bottom];
  });
  assert.ok(Math.max(...hoverInsets) - Math.min(...hoverInsets) < .05,
    "the collapsed Find hover fills the frame evenly: " + hoverInsets);
  const closedFind = await geometry();
  assert.equal(closedFind.expanded, "false");
  assert.equal(closedFind.label, "Find in notes");
  await click(findToggle);
  await focused(notesFind);
  const openFind = await geometry();
  for (const { topGap, rightGap } of [closedFind, openFind]) {
    assert.ok(rightGap > 0 && Math.abs(topGap - rightGap) < .05,
      `Find keeps equal top and right gaps inside Notes: ${topGap}, ${rightGap}`);
  }
  assert.equal(closedFind.glyph, "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6", "the Cheat Sheets magnifier");
  assert.equal(openFind.glyph, closedFind.glyph);
  assert.equal(openFind.count, 1, "the same magnifier closes Find");
  assert.deepEqual(openFind.frame, closedFind.frame, "focusing the input keeps the closed button's border");
  assert.equal(openFind.expanded, "true");
  assert.equal(openFind.label, "Close Find");
  assert.ok(openFind.shellWidth > closedFind.shellWidth + 100);
  for (const key of ["right", "top", "width", "height", "scroller"]) assert.deepEqual(openFind[key], closedFind[key],
    "Find expands left without shifting the anchor or resizing the editor viewport: " + key);
  await click(findToggle);
  await focused(edit);
  assert.equal((await geometry()).expanded, "false");
  await chord("f");
  await focused(notesFind);
  assert.deepEqual((await geometry()).frame, closedFind.frame, "keyboard Find uses the same border");
  await page.type(notesFind, "?");
  await checkTally("0/0");
  assert.equal(await page.$eval(notesFind, input => input.value), "?");
  await chord("f");
  assert.equal(await page.$('[data-testid="session-find"]'), null, "Notes owns Mod+F only at its focus");
  // At this width the open pill spans the first line. A DOM mark behind
  // the pill isn't a visible hit, and scrollTop cannot go below zero.
  await page.$eval(findToggle, button => {
    const surface = button.closest('.lh-md-editor');
    surface.style.inlineSize = '244px';
    surface.querySelector('.cm-scroller').scrollTop = 0;
  });
  await page.type(notesFind, "proof");
  await checkTally("1/2");
  await page.waitForFunction(selector => {
    const mark = document.querySelector(selector);
    if (mark?.textContent !== "Proof") return false;
    const rect = mark.getBoundingClientRect();
    return rect.width > 0 && mark.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  }, {}, currentHit);
  await restoreFindWidth();
  await page.keyboard.press("Enter");
  await checkTally("2/2");
  await page.waitForFunction(selector => document.querySelector(selector)?.closest(".cm-line")?.textContent.includes("| Proof |"), {}, currentHit);
  assert.equal(await page.$(table), null, "the exact active table hit exposes its otherwise-hidden source");
  // Escape during IME must not close Find or the parent notes tab.
  await page.$eval(notesFind, input => input.dispatchEvent(new KeyboardEvent("keydown", {
    key: "Escape", isComposing: true, cancelable: true, bubbles: true,
  })));
  await visible(notesFind);
  await page.keyboard.press("Enter");
  await checkTally("1/2");
  await visible(table);
  await page.keyboard.down("Shift");
  try { await page.keyboard.press("Enter"); } finally { await page.keyboard.up("Shift"); }
  await checkTally("2/2");
  await chord("f");
  await page.type(notesFind, "x^2"); // Reopening Find selects the previous query.
  await checkTally("1/1");
  await page.waitForFunction(selector => document.querySelector(selector)?.textContent === "x^2", {}, currentHit);
  await chord("f");
  await page.type(notesFind, "A native passage");
  await checkTally("0/0");
  assert.equal(await page.$(currentHit), null, "search does not include chat prose");
  await page.keyboard.press("Escape");
  await focused(edit);
  assert.equal(await page.$('.lh-md-editor-find-field:not([hidden])'), null);
  await visible(table); await visible(math);
  assert.equal(await page.evaluate(() => getSelection().toString()), ".", "Find navigation keeps the editing selection");
  await page.focus(composer);
  await chord("f");
  await focused('[aria-label="Find in session"]');
  assert.equal(await page.$('.lh-md-editor-find-field:not([hidden])'), null, "chat Find stays independent even with Notes mounted");
  await page.keyboard.press("Escape");
  await focused(composer);
  assert.equal(writes, writesBeforeOpening, "searching and changing focus does not save notes");
  await openWithShortcut();

  await page.waitForFunction(selector => [...document.querySelectorAll(`${selector} .lh-md-editor-token`)].some(node => node.textContent === "const"), {}, code);
  const initial = await page.evaluate(({ edit, heading, math, code, codeEnd, displayMath, table }) => {
    const inline = document.querySelector(math), lead = inline.closest(".cm-line").firstChild;
    const rect = document.createRange(); rect.setStart(lead, 0); rect.setEnd(lead, 1);
    const panel = document.querySelector("[data-right-panel]").getBoundingClientRect();
    const content = document.querySelector(edit), title = document.querySelector(heading), formula = document.querySelector(displayMath);
    const box = selector => document.querySelector(selector).closest('.lh-md-editor-block').getBoundingClientRect();
    const formulaBox = box(displayMath);
    return { formula: inline.dataset.tex, count: document.querySelectorAll(math).length, lineY: rect.getBoundingClientRect().top,
      formulaY: inline.getBoundingClientRect().top, heading: title.textContent, code: document.querySelector(code).textContent,
      width: panel.width, documentFits: document.documentElement.scrollWidth === innerWidth,
      topGap: title.getBoundingClientRect().top - content.getBoundingClientRect().top - parseFloat(getComputedStyle(content).paddingTop),
      leftGap: formulaBox.top - document.querySelector(codeEnd).getBoundingClientRect().bottom, rightGap: box(table).top - formulaBox.bottom,
      formulaGap: formulaBox.height - formula.querySelector('.katex').getBoundingClientRect().height };
  }, { edit, heading, math, code, codeEnd, displayMath, table });
  assert.equal(initial.heading, "Proof heading"); assert.equal(initial.formula, "x^2"); assert.equal(initial.count, 1);
  assert.match(initial.code, /const answer = 42/); assert.ok(initial.width < 375 && initial.documentFits, JSON.stringify(initial));
  assert.ok(Math.abs(initial.lineY - initial.formulaY) < 14, `formula was not inline: ${JSON.stringify(initial)}`);
  assert.ok(initial.topGap < 10 && initial.leftGap <= 32 && initial.rightGap <= 32 && initial.formulaGap <= 38,
    `rich blocks must not add blank editor lines around Markdown spacing: ${JSON.stringify(initial)}`);
  await dragSubstring(heading, "Proof heading", 3, 10);
  await dragSubstring(code, "const answer = 42;", 6, 12);
  await clickGlyph(heading, "Proof heading", 10, "# Proof heading", 12); await visible(math);
  assert.deepEqual(await page.$$eval(`${heading} .lh-md-editor-delimiter`, nodes => nodes.map(node => node.textContent.trim())), ["#"], "only the exposed Markdown marker is styled");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.down("Shift");
  try { await page.keyboard.press("ArrowRight"); await page.keyboard.press("ArrowRight"); } finally { await page.keyboard.up("Shift"); }
  assert.equal(await page.evaluate(() => getSelection().toString()), "di", "keyboard enters and extends through real heading text");
  await click(math); await lineIncludes("$x^2$");
  await page.keyboard.type("q"); await chord("z"); await lineIncludes("$x^2$");
  await click(inlineCode); await lineIncludes("`one`");
  await clickGlyph(code, "const answer = 42;", 12, "const answer = 42;", 12); await visible(heading); await visible(math);
  await click(displayMath); await lineIncludes("y^2 = z"); await visible(code);
  assert.equal(await page.$$eval(code, lines => lines.some(line => line.textContent.includes("y^2 = z"))), false, "display math source does not become a code block");
  await clickGlyph(`${table} tbody td:last-child`, "42", 1, "| Proof | 42 |", 11); await visible(displayMath);
  await click(mermaid); await lineIncludes("flowchart LR"); await visible(table);
  await page.waitForFunction(selector => [...document.querySelectorAll(selector)].some(line => line.textContent.includes("flowchart LR")), {}, code);
  assert.equal(await page.$(mermaid), null, "caret inside the diagram reveals editable code lines");
  await clickGlyph(heading, "Proof heading", 10, "# Proof heading", 12); await visible(mermaid);
  await dragAcrossInlineWidgets();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.down("Shift");
  try { for (let i = 0; i < 32; i++) await page.keyboard.press("ArrowLeft"); } finally { await page.keyboard.up("Shift"); }
  await visible(math); await visible(inlineCode);
  await chord("c", false, ["Copy"]);
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /\$x\^2\$ and `one`/, "keyboard extension keeps rendered widgets and copies their source");
  await chord("a");
  await visible(heading); await visible(math); await visible(code);
  await chord("c", false, ["Copy"]);
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), source, "copy uses the selected Markdown source, including widget delimiters");
  assert.equal(await page.$('.lh-session-notes .cm-selectionLayer'), null, "selection paint belongs to the browser");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.down("Shift");
  try { await page.keyboard.press("ArrowLeft"); } finally { await page.keyboard.up("Shift"); }
  assert.equal(await page.evaluate(() => getSelection().toString()), ".", "keyboard extension uses native selection");
  await page.focus(close);
  assert.deepEqual(await page.evaluate(() => [getSelection().toString(), document.activeElement.getAttribute('aria-label')]), ["", "Close Notes"]);
  await page.focus(edit);
  await settlePaint();
  const caretAfterBlur = await page.evaluate(() => [getSelection().isCollapsed, getSelection().focusOffset, getSelection().focusNode?.textContent]);
  assert.deepEqual(caretAfterBlur, [true, "Last plain text".length, "Last plain text."], "the note keeps the old selection's head, not its tail");
  await chord("a");
  await page.evaluate((close, passage) => {
    document.querySelector(close).focus();
    const para = [...document.querySelectorAll('p')].find(p => p.textContent === passage);
    getSelection().selectAllChildren(para);
  }, close, passage);
  assert.equal(await page.evaluate(() => getSelection().toString()), passage, "Notes blur must leave a transcript selection alone");
  await page.focus(edit); await settlePaint(); await page.keyboard.press("ArrowRight");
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
  await page.evaluate(async () => {
    const heading = [...document.querySelectorAll('[data-source-message-id] h2')].find(h => h.textContent === "Reusable notes");
    const source = heading.closest('[data-source-message-id]');
    heading.scrollIntoView({ block: "center", behavior: "instant" });
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const last = [...source.querySelectorAll('li')].find(item => item.textContent === "Second item");
    const range = document.createRange(); range.setStart(heading.firstChild, 0); range.setEndAfter(last);
    const selected = getSelection(); selected.removeAllRanges(); selected.addRange(range);
    heading.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  });
  const addAction = '[data-testid="selection-toolbar"] button[aria-label="Add to Notes"]';
  await (await visible(addAction)).click();
  const afterRich = `${edited}\n\n${copiedRichPassage}`;
  await saved(teach, afterRich);
  const clip = await page.evaluate(async () => {
    const heading = document.querySelector('[data-source-message-id] h2.sr-only');
    const source = heading.closest('[data-source-message-id]');
    const start = [...source.querySelectorAll('p')].find(p => p.textContent.startsWith('This has a footnote'));
    const end = [...source.querySelectorAll('li p')].find(p => p.textContent.startsWith('Visible footnote paragraph.'));
    start.scrollIntoView({ block: "center", behavior: "instant" });
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const range = document.createRange(); range.setStart(start.firstChild, 0); range.setEnd(end.firstChild, 'Visible footnote paragraph.'.length);
    const selected = getSelection(); selected.removeAllRanges(); selected.addRange(range);
    start.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    return getComputedStyle(heading).clipPath;
  });
  assert.equal(clip, "inset(50%)", "Streamdown's footnote heading is visually clipped");
  await (await visible(addAction)).click();
  const afterFootnote = `${afterRich}\n\n${footnoteQuote}`;
  await saved(teach, afterFootnote);
  let afterReviewedPassages = afterFootnote;
  for (const [startText, endText, expected] of [
    ["Detail start.", "Detail end.", "Detail start.\nVisible summary\nClosed detail text\nDetail end."],
    [escapeCases[0][0], escapeCases.at(-1)[0], escapedProse],
    ["Link start", null, "Link start  link end."],
  ]) {
    await page.evaluate(async ({ startText, endText }) => {
      const paragraphs = [...document.querySelectorAll('[data-source-message-id] p')];
      const start = paragraphs.find(p => p.textContent.startsWith(startText));
      start.scrollIntoView({ block: "center", behavior: "instant" });
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const range = document.createRange();
      if (endText) {
        const end = paragraphs.find(p => p.textContent === endText);
        range.setStart(start.firstChild, 0); range.setEnd(end.firstChild, endText.length);
      } else range.selectNodeContents(start);
      const selected = getSelection(); selected.removeAllRanges(); selected.addRange(range);
      start.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    }, { startText, endText });
    await (await visible(addAction)).click();
    afterReviewedPassages += `\n\n${expected}`;
    await saved(teach, afterReviewedPassages);
  }
  await selectTutorPassage();
  const addToNotes = await visible(addAction);
  assert.deepEqual(await addToNotes.evaluate(svgPaths), notebookPen, "Add to Notes uses the same icon");
  await addToNotes.click();
  const afterSelections = `${afterReviewedPassages}\n\n${passage}`;
  await saved(teach, afterSelections);
  assert.equal(await page.$(edit), null, "selection action should not open Notes");

  const settings = '[data-testid="settings-dialog"]';
  await visible(composer); await page.focus(composer);
  await chord(","); await visible(settings);
  const handoffRead = pauseNextRead();
  // Dispatch after Settings unmounts and before its deferred focus return.
  const accepted = await page.evaluate(settings => new Promise(resolve => {
    const observer = new MutationObserver(() => {
      if (document.querySelector(settings)) return;
      observer.disconnect();
      queueMicrotask(() => resolve(!document.activeElement.dispatchEvent(new KeyboardEvent("keydown", {
        key: "N", code: "KeyN", shiftKey: true, metaKey: true, bubbles: true, cancelable: true,
      }))));
    });
    observer.observe(document.body, { childList: true, subtree: true });
    document.querySelector('[data-testid="settings-close"]').click();
  }), settings);
  assert.equal(accepted, true, "the shortcut is accepted as Settings closes");
  const pendingRead = await handoffRead;
  await focused(composer); // Settings' own focus return, without learner input.
  await pendingRead.continue();
  await visible(edit); await settlePaint();
  assert.equal(await page.$eval(edit, node => document.activeElement === node), true, "Settings' delayed return must not cancel an accepted Open Notes");
  assert.deepEqual(await page.evaluate(() => [getSelection().isCollapsed, getSelection().focusNode?.textContent, getSelection().focusOffset]),
    [true, passage, passage.length], "Notes receives the caret at the end after Settings closes");
  await visible(heading); await lineIncludes(passage);
  await page.$eval(edit, editor => editor.blur());
  const literalLines = escapeCases.flatMap(([literal]) => literal.split("\n"));
  // Ignore the trailing spaces in Markdown's hard-break syntax, not any
  // punctuation or whitespace within the rendered prose.
  const paintedLines = () => page.$$eval(`${edit} .cm-line`, lines => lines.filter(line => line.getClientRects().length).map(line => line.innerText.trimEnd()));
  let painted = await paintedLines();
  for (let i = 0; i < 80 && literalLines.some(line => !painted.includes(line)); i++) {
    await delay(50); painted = await paintedLines();
  }
  assert.equal(await page.$eval(edit, editor => editor.contains(document.activeElement)), false);
  assert.deepEqual(literalLines.filter(line => !painted.includes(line)), [], `Unfocused Notes lines: ${JSON.stringify(painted)}`);
  const formatted = await page.$$eval(`${edit} .cm-line`, lines => {
    const line = lines.find(line => line.innerText.startsWith("Format keeps nested bold"));
    return [...line.querySelectorAll('strong, em, code')].map(mark => [mark.localName, mark.textContent]);
  });
  assert.deepEqual(formatted, [["strong", "nested bold"], ["em", "nested stress"], ["code", "nested()"]]);
  await click('[data-session-id="chat_notes_practice"]'); await page.waitForFunction(() => location.pathname.endsWith("_practice"));
  const slowRead = pauseNextRead();
  await click(action);
  const read = await slowRead;
  await click(composer);
  await read.continue();
  await visible(edit); await settlePaint();
  assert.equal(await page.$eval(composer, node => document.activeElement === node), true, "a late read does not steal focus after the user clicks back to the composer");
  assert.equal(fs.existsSync(practice), false, "visiting an empty note must not create one");

  await click(close);
  const readBeforeTyping = pauseNextRead();
  await click(action);
  const typingRead = await readBeforeTyping;
  await page.focus(composer);
  await page.keyboard.sendCharacter("x"); // Insert text without a pointer event or keydown.
  await page.waitForFunction(selector => document.querySelector(selector)?.textContent === "x", {}, composer);
  await typingRead.continue();
  await visible(edit); await settlePaint();
  assert.equal(await page.$eval(composer, node => document.activeElement === node), true, "a late read does not steal focus after input without a keydown");
  await page.keyboard.press("Backspace");

  await click(close);
  const readBeforeSwitch = pauseNextRead();
  await click(action);
  const departedRead = await readBeforeSwitch;
  await click('[data-session-id="chat_notes_teach"]'); await page.waitForFunction(() => location.pathname.endsWith("_teach"));
  await visible(heading); await click(composer);
  const response = page.waitForResponse(item => item.request() === departedRead);
  await departedRead.continue(); await response; await settlePaint();
  assert.equal(await page.$eval(composer, node => document.activeElement === node), true, "a departed session's late read does not focus the current note");

  await click('[data-session-id="chat_notes_practice"]'); await page.waitForFunction(() => location.pathname.endsWith("_practice")); await visible(edit);
  await click(close);
  const failedRead = pauseNextRead();
  await click(action);
  await (await failedRead).respond({ status: 500, contentType: "application/json", body: '{"error":"Synthetic read failure"}' });
  await notice("Synthetic read failure");
  assert.equal(await page.$(edit), null);
  await pressButton("Retry load"); await visible(edit); await settlePaint();
  assert.equal(await page.$eval(edit, node => document.activeElement === node), false, "Retry load does not resurrect a failed open's focus request");
  await openWithShortcut();
  assert.equal(await page.$eval(edit, node => node.textContent), "", "empty Notes has no placeholder");
  await page.keyboard.type("Practice note");
  await click('[data-session-id="chat_notes_teach"]'); await page.waitForFunction(() => location.pathname.endsWith("_teach"));
  await saved(practice, "Practice note"); await visible(heading); await lineIncludes(passage);
  assert.equal(fs.readFileSync(teach, "utf8"), afterSelections);

  await click('[data-session-id="chat_notes_practice"]'); await page.waitForFunction(() => location.pathname.endsWith("_practice")); await visible(edit);
  const tabEvents = await page.evaluateHandle(() => {
    const controller = new AbortController(), events = [];
    for (const type of ["lh:kbd-cycle-fields", "lh:kbd-cycle-thinking"]) {
      window.addEventListener(type, () => events.push(type), { signal: controller.signal });
    }
    return { controller, events };
  });
  await clickGlyph(edit, "Practice note", 12, "Practice note", 12); await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Tab"); await saved(practice, "  Practice note");
  await page.keyboard.type("!"); await saved(practice, "  Practice note!");
  await chord("z"); await saved(practice, "  Practice note");
  await page.keyboard.down("Shift");
  try { await page.keyboard.press("Tab"); } finally { await page.keyboard.up("Shift"); }
  await saved(practice, "Practice note");
  assert.equal(await page.$eval(edit, node => document.activeElement === node), true);
  assert.deepEqual(await tabEvents.evaluate(({ controller, events }) => { controller.abort(); return events; }), [], "editor Tab must not cycle host fields or thinking");
  await tabEvents.dispose();
  const parity = [String.raw`Legacy \(a+b\), &alpha;, \* escaped.`, "`two\nlines`", String.raw`\[z^2\]`,
    "![Missing](https://example.test/blocked.png)", "> Quote **bold** and $x$.\n>\n> - Second **more** with `part`."].join("\n\n");
  await replaceNote(parity);
  await page.$eval(edit, node => node.blur()); // The paste ends inside the quote.
  await visible(`${edit} .katex[data-tex="a+b"]`);
  await visible(`${edit} .katex[data-tex="z^2"]`);
  await page.waitForFunction(selector => {
    const node = document.querySelector(selector);
    return node?.textContent.includes("[Image blocked: Missing]") && node.textContent.includes("α, * escaped.") && node.textContent.includes("two lines");
  }, {}, edit);
  const bold = `${edit} [data-lh-md-quote]:not([data-lh-md-list]) strong`;
  const nested = `${edit} [data-lh-md-list] strong`;
  await dragSubstring(bold, "bold", 1, 3);
  await clickGlyph(bold, "bold", 2, "Quote **bold** and ", 10, true);
  await visible(nested);
  await page.$eval(edit, node => node.blur());
  await dragSubstring(nested, "more", 1, 3);
  await clickGlyph(nested, "more", 2, "Second **more** with ", 11, true);
  await visible(bold);
  await page.focus(edit); await chord("a");
  await settlePaint();
  await chord("c", false, ["Copy"]);
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), parity, "rendered selection must copy exact source bytes");

  const wrappedHit = "This find result spans several visual rows when the Notes panel is narrow, although it is all one line in the Markdown source.";
  const tall = `Before tall.\n\n\`\`\`text\n${Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of the tall block${i === 29 ? `: ${wrappedHit}` : ""}`).join("\n")}\n\`\`\`\n\nAfter tall.`;
  await replaceNote(tall);
  await codeAndAnchor();
  await saved(practice, tall); await noError();
  const beforeTallFind = writes;
  await page.$eval(edit, el => { el.closest(".cm-scroller").scrollTop = 0; });
  await settlePaint();
  await click(findToggle);
  await focused(notesFind);
  await page.type(notesFind, "Line 60 of the tall block");
  await checkTally("1/1");
  await page.waitForFunction(selector => {
    const mark = document.querySelector(selector);
    if (!mark) return false;
    const rect = mark.getBoundingClientRect();
    const viewport = mark.closest(".cm-scroller").getBoundingClientRect();
    return rect.top >= viewport.top && rect.bottom <= viewport.bottom;
  }, {}, currentHit);
  await chord("f");
  await page.type(notesFind, "Line 10 of the tall block");
  await checkTally("1/1");
  await page.waitForFunction(selector => {
    const mark = document.querySelector(selector);
    const pill = document.querySelector('.lh-md-editor-find[data-open=true]');
    return mark?.textContent === "Line 10 of the tall block" && mark.getBoundingClientRect().top >= pill.getBoundingClientRect().bottom;
  }, {}, currentHit);
  await page.$eval(findToggle, button => { button.closest('.lh-md-editor').style.inlineSize = '244px'; });
  await page.$eval(notesFind, (input, value) => {
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, wrappedHit);
  await checkTally("1/1");
  await page.waitForFunction((selector, value) => document.querySelector(selector)?.textContent === value, {}, currentHit, wrappedHit);
  await settlePaint();
  // Put the first fragment within the viewport and the final rows below it.
  // Returning to this match must reveal the full range, not just its start.
  await page.$eval(currentHit, mark => {
    const scroller = mark.closest('.cm-scroller');
    const first = mark.getClientRects()[0];
    scroller.scrollTop += first.bottom - (scroller.getBoundingClientRect().bottom - 20);
  });
  await page.waitForFunction(selector => {
    const mark = document.querySelector(selector);
    if (!mark) return false;
    const rows = [...mark.getClientRects()], viewport = mark.closest('.cm-scroller').getBoundingClientRect();
    return rows.length >= 3 && rows[0].bottom <= viewport.bottom - 12 && rows.at(-1).bottom > viewport.bottom;
  }, {}, currentHit);
  await page.keyboard.press("Enter");
  await page.waitForFunction(selector => {
    const mark = document.querySelector(selector);
    if (!mark) return false;
    const rows = [...mark.getClientRects()], viewport = mark.closest('.cm-scroller').getBoundingClientRect();
    return rows.length >= 3 && rows[0].top >= viewport.top && rows.at(-1).bottom <= viewport.bottom;
  }, {}, currentHit);
  await restoreFindWidth();
  await page.keyboard.press("Escape");
  await focused(edit);
  assert.equal(writes, beforeTallFind, "scrolling to a match never saves a note");
  // Escape leaves the text first, and closes the tab only on the next press.
  await page.keyboard.press("Escape");
  assert.ok(await page.evaluate(() => {
    const surface = document.querySelector(".lh-md-editor"), at = document.activeElement;
    return at !== document.body && at !== surface && at.contains(surface);
  }), "the first Escape puts focus on the panel around the editor");
  assert.ok(await page.$(edit), "the first Escape keeps the tab open");
  await page.keyboard.press("Escape");
  await page.waitForFunction(selector => !document.querySelector(selector)?.checkVisibility(), {}, edit);
  await openWithShortcut();


  rejectSaves = true;
  await replaceNote("Unsaved text");
  await noError();
  async function pressButton(label) {
    const button = await page.waitForFunction(label => [...document.querySelectorAll('button')].find(button => button.textContent.trim() === label && !button.disabled), {}, label);
    await button.asElement().click();
  }
  await notice("Could not save notes.");
  assert.equal(fs.readFileSync(practice, "utf8"), tall);
  assert.equal(await page.evaluate(() => navigator.userActivation.hasBeenActive), true);
  const nativeWarning = once(page, "dialog", { signal: AbortSignal.timeout(10_000) });
  const closing = page.close({ runBeforeUnload: true });
  const [dialog] = await nativeWarning;
  assert.equal(dialog.type(), "beforeunload", "failed saves must produce a native dismissal warning");
  await dialog.dismiss(); await closing;
  assert.ok(!page.isClosed(), "cancelling the browser close keeps the draft open");
  await lineIncludes("Unsaved text");
  rejectSaves = false;
  await pressButton("Retry save");
  await saved(practice, "Unsaved text"); await noError();
  assert.equal(await page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true }))), true, "clean documents remove the warning");

  fs.writeFileSync(practice, "Other window won");
  await replaceNote("My unsaved draft");
  await notice("This note changed outside this editor.");
  assert.ok(!await page.$eval('.lh-session-notes-controls', controls => controls.textContent.includes('Retry save')));
  await pressButton("Copy draft");
  await notice("Draft copied.");
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "My unsaved draft");
  await pressButton("Load saved note");
  await page.waitForSelector('textarea[aria-label="Unsaved Markdown draft"]', { visible: true });
  await page.keyboard.press("Escape"); await lineIncludes("My unsaved draft");
  await pressButton("Load saved note");
  await pressButton("Replace draft with saved note");
  await noError(); await lineIncludes("Other window won");
  assert.equal(fs.readFileSync(practice, "utf8"), "Other window won");

  // Physical selection in the real popover, companion and bundled coding
  // renderer: save only the marked fragment, without opening Notes or sending.
  await goto("side_sources"); await visible(action);
  await click('[data-testid="side-conversation-button"][data-has-history="true"]');
  await visible('[data-testid="side-thread-popover"]');
  await visible('[data-testid="side-helper-message"] strong');
  await page.evaluate(() => {
    const start = document.querySelector('[data-testid="side-learner-message"] p').firstChild;
    const end = document.querySelector('[data-testid="side-helper-message"] strong').firstChild;
    getSelection().setBaseAndExtent(start, 0, end, end.length);
  });
  await settlePaint();
  await page.waitForSelector(addAction, { hidden: true });
  assert.equal(fs.existsSync(sourceSide), false, "cross-message selections are not an action source");
  await page.evaluate(() => getSelection().removeAllRanges());
  await dragSubstring('[data-testid="side-helper-message"] strong', sidePhrase, 0, sidePhrase.length, null);
  await addOnlyToNotes(sourceSide, "**" + sidePhrase + "**");
  await click('[aria-label="Dock side conversation"]');
  await visible('[data-testid="side-thread-panel"]');
  await dragSubstring('[data-testid="side-learner-message"] p', sideLearner, 0, sideLearner.length, null);
  await addOnlyToNotes(sourceSide, "**" + sidePhrase + "**\n\n" + sideLearner);
  await page.evaluate(async () => {
    const response = await fetch("/api/plugins/coding-questions", {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: true }),
    });
    if (!response.ok) throw new Error(await response.text());
  });
  await goto("coding_sources"); await visible(action);
  const answeredCard = '[data-testid="plugin-question-answered"]';
  await dragSubstring(answeredCard + ' .lh-coding-prompt strong', historicalPrompt, 0, historicalPrompt.length, null);
  const afterPrompt = "**" + historicalPrompt + "**";
  await addOnlyToNotes(sourceCoding, afterPrompt);
  assert.equal(await page.$(answeredCard + ' .lh-coding-model-solution [aria-expanded="true"]'), null);
  await click(answeredCard + ' .lh-coding-model-solution button');
  await dragSubstring(answeredCard + ' .lh-coding-model-solution strong', solutionPhrase, 0, solutionPhrase.length, null);
  const afterSolution = afterPrompt + "\n\n**" + solutionPhrase + "**";
  await addOnlyToNotes(sourceCoding, afterSolution);
  const savedEditor = answeredCard + ' [aria-label="Submitted code"] .cm-line:first-child';
  await dragSubstring(savedEditor, savedCode, 0, savedCode.length, null);
  const afterSavedCode = afterSolution + "\n\n" + fence(savedCode);
  await addOnlyToNotes(sourceCoding, afterSavedCode);
  assert.deepEqual(forbidden, [], "copying historical code makes no model or submission request");
  await goto("coding_draft"); await visible(action);
  const codingDock = '[data-testid="plugin-question-dock"]';
  const dockStrip = await page.$(codingDock + ' [data-testid="question-dock-bar"]');
  if (dockStrip && await dockStrip.isVisible()) await dockStrip.click();
  const codingEditor = codingDock + ' [aria-label="Code answer"][contenteditable="true"]';
  await visible(codingEditor);
  await dragSubstring(codingEditor + ' .cm-line:first-child', draftCode, 0, draftCode.length, null);
  await addOnlyToNotes(sourceDraft, fence(draftCode), true);
  assert.deepEqual(forbidden, [], "selected coding text is saved without submitting an answer or invoking a provider");
  await visible(codingEditor);
  assert.equal(await page.evaluate(() => document.body.innerText.includes("PENDING_SOLUTION_MUST_STAY_HIDDEN")), false);
  await saved(sourceCoding, afterSavedCode);
  assert.equal(fs.readFileSync(practice, "utf8"), "Other window won", "selection destinations are the exact originating sessions");
  await goto("practice"); await visible(action); await click(action); await focused(edit);

  // Dismissing a page despite its warning is not an acknowledged save.
  rejectSaves = true;
  await replaceNote("Unsaved text to discard");
  await notice("Could not save notes.");
  const discardWarning = once(page, "dialog", { signal: AbortSignal.timeout(10_000) });
  const closed = once(page, "close", { signal: AbortSignal.timeout(10_000) });
  const discard = page.close({ runBeforeUnload: true });
  const [confirmClose] = await discardWarning;
  assert.equal(confirmClose.type(), "beforeunload");
  await confirmClose.accept(); await Promise.all([discard, closed]);
  assert.equal(fs.readFileSync(practice, "utf8"), "Other window won");
  assert.deepEqual(errors, []); assert.deepEqual(forbidden, []);
  assert.equal(fs.existsSync(path.join(data, "plugins/session-notes")), false, "Core Notes does not copy or store code/data in a Community folder");
  console.log(`Session Notes: disabled Core discovery and activation, actual right panel (${Math.round(initial.width)}px; block gaps ${initial.topGap}/${initial.leftGap}/${initial.rightGap}px), Open Notes focus/default shortcut including empty and delayed reads, host rendering and source caret offsets, tall-block anchoring, drag/clipboard/undo/IME/Tab, spacing, early save and native dirty warning, error-only recovery, panel close/session switch, closed append and restoration.`);

  function fence(code) { return "\x60\x60\x60javascript\n" + code + "\n\x60\x60\x60"; }
  async function addOnlyToNotes(file, expected, keyboard = false) {
    const button = await visible(addAction);
    assert.deepEqual(await page.$$eval('[data-testid="selection-toolbar"] button', buttons => buttons.map(button => button.textContent.trim())), ["Add to Notes"]);
    assert.ok(await button.evaluate(button => {
      const { x, y, width, height } = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    }), "the action is not covered by its source surface");
    if (keyboard) {
      await page.keyboard.press("Tab");
      await focused(addAction);
      await page.keyboard.press("Enter");
    } else await button.click();
    await saved(file, expected);
    assert.equal(await page.$(edit), null);
  }

  function selectTutorPassage() {
    return page.evaluate(async passage => {
      const para = [...document.querySelectorAll('p')].find(p => p.textContent === passage);
      para.scrollIntoView({ block: "center", behavior: "instant" });
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const range = document.createRange(); range.selectNodeContents(para);
      const selected = getSelection(); selected.removeAllRanges(); selected.addRange(range);
      para.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    }, passage);
  }

  async function checkOpeningPosition() {
    await goto("latest");
    const delayed = pauseNextRead();
    await click(action);
    const pending = await delayed;
    // The editor is created by the read, not by opening the empty slot.
    await click(composer); await pending.continue();
    await visible(edit); await atLatest();
    assert.equal(await page.$eval(composer, node => document.activeElement === node), true);

    const scrollUp = () => page.$eval(edit, node => { node.closest(".cm-scroller").scrollTop = 100; });
    const stillUp = () => page.$eval(edit, node => node.closest(".cm-scroller").scrollTop < 200);
    await scrollUp(); await settlePaint();
    assert.ok(await stillUp(), "reading older notes is not a request to follow the end");
    await click('[aria-label="Hide right panel"]');
    // Wait until the reveal button has finished moving into the click target.
    await page.waitForSelector('[data-right-panel][hidden]:not([data-right-panel-motion])');
    await click('[aria-label="Show right panel"]');
    await page.waitForSelector('[data-right-panel]:not([hidden]):not([data-right-panel-motion])');
    await atLatest();
    assert.equal(await page.$eval(edit, node => document.activeElement === node), false, "showing a retained panel does not focus Notes");
    await scrollUp(); await click(action); await focused(edit); await atLatest();
    await scrollUp(); await click(close); await click(action); await focused(edit); await atLatest();
    await scrollUp(); await goto("latest"); await visible(edit); await atLatest();
    assert.equal(await page.$eval(edit, node => document.activeElement === node), false, "restoring a panel does not focus Notes");
    assert.equal(writes, 0, "opening or revealing a note never writes it");

    const file = path.join(notesData, "chat_notes_latest.md");
    const before = fs.readFileSync(file, "utf8");
    await scrollUp(); await selectTutorPassage();
    await click('[data-testid="selection-toolbar"] button[aria-label="Add to Notes"]');
    await saved(file, before + "\n\n" + passage); await settlePaint();
    assert.ok(await stillUp(), "appending and saving must not pull the reader to the end");

    // Explicit recovery replaces the editor without hiding or reopening the panel.
    const last = "Newest line from the other window.";
    const external = before + "\n\n" + last;
    fs.writeFileSync(file, external);
    await replaceNote("Conflicting local draft");
    await notice("This note changed outside this editor.");
    const writesBeforeReload = writes;
    await pressButton("Load saved note");
    await pressButton("Replace draft with saved note");
    await noError(); await visible(edit);
    assert.equal(await page.$eval(edit, node => document.activeElement === node), false);
    assert.equal(writes, writesBeforeReload, "loading a saved revision does not write it");
    assert.equal(fs.readFileSync(file, "utf8"), external);
    await click(close);

    async function atLatest() {
      await page.waitForFunction((selector, last) => {
        const node = document.querySelector(selector);
        const box = node?.closest(".cm-scroller");
        const line = node?.querySelector(".cm-line:last-child");
        if (!box || line?.textContent !== last) return false;
        const bounds = box.getBoundingClientRect(), tail = line.getBoundingClientRect();
        return box.scrollHeight > box.clientHeight + 500 && box.scrollHeight - box.clientHeight - box.scrollTop <= 2 &&
          tail.top >= bounds.top && tail.bottom <= bounds.bottom + 1;
      }, {}, edit, "Newest saved note.");
    }
  }
  async function replaceNote(text) {
    await page.focus(edit); await chord("a");
    await page.evaluate(text => navigator.clipboard.writeText(text), text);
    await chord("v", false, ["Paste"]);
  }
  async function dragSubstring(selector, text, from, to, focus = close) {
    if (focus) await page.focus(focus);
    const node = await visible(selector);
    await node.scrollIntoView();
    if (!focus) {
      await node.evaluate(async n => {
        await n.ownerDocument.fonts.ready;
        n.scrollIntoView({ block: "center", behavior: "instant" });
      });
      await settlePaint();
    }
    const [start, end] = await node.evaluate((node, { text, from, to }) => {
      const start = node.textContent.indexOf(text);
      if (start < 0) throw new Error(`Missing editable text: ${text}`);
      return [from, to].map(offset => {
        const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
        let remaining = start + offset;
        for (let source; (source = walker.nextNode());) {
          if (remaining > source.length) { remaining -= source.length; continue; }
          const range = document.createRange(); range.setStart(source, remaining); range.setEnd(source, remaining);
          const rect = range.getBoundingClientRect();
          return { x: rect.left, y: (rect.top + rect.bottom) / 2 };
        }
        throw new Error(`Missing offset ${offset} in ${text}`);
      });
    }, { text, from, to });
    const selection = () => page.evaluate(() => {
      const native = getSelection();
      return [native.toString(), native.getRangeAt(0).getBoundingClientRect().width > 0];
    });
    await page.mouse.move(start.x, start.y); await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 6 });
    assert.deepEqual(await selection(), [text.slice(from, to), true]);
    await page.mouse.up(); await settlePaint();
    assert.deepEqual(await selection(), [text.slice(from, to), true], "a partial drag stays natively selected after mouseup");
  }
  async function dragAcrossInlineWidgets() {
    await page.$eval(heading, node => node.scrollIntoView({ block: "start" }));
    const begin = await page.$eval(heading, node => {
      const rect = node.getBoundingClientRect();
      return { x: rect.left + 5, y: rect.top + rect.height / 2 };
    });
    const richHeading = await visible(heading);
    const geometry = () => richHeading.evaluate(node => ({ connected: node.isConnected, rect: node.getBoundingClientRect().toJSON() }));
    const before = await geometry();
    await page.mouse.move(begin.x, begin.y);
    await page.mouse.down();
    await settlePaint();
    assert.deepEqual(await geometry(), before, "mousedown does not reveal or shift the rendered heading");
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
    assert.deepEqual(await geometry(), before, "drag does not reveal or shift the rendered heading");
    await page.mouse.up();
    await visible(heading); await visible(math); await visible(inlineCode);
    assert.match(await page.evaluate(() => getSelection().toString()), /followed by words/, "browser draws a real text range across rendered widgets");
    await chord("c", false, ["Copy"]);
    assert.match(await page.evaluate(() => navigator.clipboard.readText()), /Inline \$x\^2\$ and `one`/, "drag copy uses raw Markdown for rich inline ranges");
  }
  async function clickGlyph(selector, text, index, line, expected, partial = false) {
    const target = await visible(selector);
    await target.scrollIntoView();
    const at = await target.evaluate((node, { text, index }) => {
      let left = index;
      if (!node.textContent.includes(text)) return null;
      left += node.textContent.indexOf(text);
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      for (let glyph; (glyph = walker.nextNode());) {
        if (left >= glyph.length) { left -= glyph.length; continue; }
        const range = document.createRange(); range.setStart(glyph, left); range.setEnd(glyph, left + 1);
        const rect = range.getBoundingClientRect();
        return { x: rect.left + rect.width * .15, y: (rect.top + rect.bottom) / 2 };
      }
      return null;
    }, { text, index });
    assert.ok(at, `no rendered glyph at ${selector}:${index}`);
    await page.mouse.click(at.x, at.y);
    await lineIncludes(line);
    const position = await page.evaluate(() => {
      const selected = getSelection(), node = selected.anchorNode;
      const line = (node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement)?.closest('.cm-line');
      if (!line) return null;
      const range = document.createRange(); range.selectNodeContents(line); range.setEnd(node, selected.anchorOffset);
      return { line: line.textContent, offset: range.toString().length };
    });
    assert.deepEqual(position && { line: partial ? position.line.slice(0, line.length) : position.line, offset: position.offset }, { line, offset: expected },
      `rendered glyph must map to the internal source position (${selector})`);
  }

  async function codeAndAnchor() {
    await page.waitForFunction(selector => {
      const node = document.querySelector(selector);
      const scroller = node?.closest('.cm-scroller');
      return scroller && scroller.scrollHeight - scroller.clientHeight >= 500;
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
