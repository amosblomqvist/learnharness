/** Exercise the real Notes panel and the app's Markdown editor with local storage fixtures. */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import puppeteer from "puppeteer-core";

const chrome = process.env.CHROME_PATH;
assert.ok(chrome && existsSync(chrome), "Set CHROME_PATH to Chrome for Testing or Chromium");
const plugin = path.resolve(import.meta.dirname, "..");
const app = path.resolve(plugin, "../..");
// Only the editor's own rules: the whole stylesheet needs the app's CSS build.
const globals = readFileSync(path.join(app, "app/globals.css"), "utf8");
const editorStyles = globals.slice(globals.indexOf("/* The live Markdown editor (ctx.ui.mountMarkdownEditor)"));
assert.ok(editorStyles.startsWith("/* The live Markdown editor"));
const { outputFiles } = await build({ bundle: true, write: false, format: "iife", jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' }, stdin: {
  resolveDir: plugin,
  contents: `import { activate } from './src/main.ts';
    import { createMarkdownEditor } from '../../components/plugin-markdown-editor.tsx';
    const host = document.querySelector('#notes');
    const signal = new AbortController().signal;
    const context = { surface: 'session', sessionId: 'fixture', signal, surfaceTarget: {} };
    const read = Promise.withResolvers();
    let panel, openNotes, addToNotes, unmount, writes = [];
    activate({ signal, cleanup() {},
      async call(operation, data) {
        if (data.sessionId !== context.sessionId) throw Error('Wrong session');
        if (operation === 'read-note') return read.promise;
        if (operation !== 'save-note' || data.expected !== 'original') throw Error('Unexpected save');
        writes.push(data.text);
        return { status: 'saved', revision: 'updated' };
      },
      ui: { mountMarkdownEditor(container, props, { signal }) {
        const lifetime = new AbortController();
        const widget = document.createElement('div'), root = document.createElement('div');
        widget.className = 'lh-md-editor-widget'; root.className = 'lh-md-editor';
        widget.append(root); container.append(widget);
        const editor = createMarkdownEditor({ signal: AbortSignal.any([signal, lifetime.signal]), eligible: () => true,
          onChange: props.onChange, registerTab() {}, report(error) { throw error; },
          ui: { mountMarkdown(slot, { text }) { slot.textContent = text; return { dispose() {} }; },
            highlightCode: async () => ({ status: 'plain', reason: 'unavailable' }) } }, props);
        const detach = editor.attach(root, () => {});
        return { update: editor.update, focus: () => editor.focus(document), scrollToEnd: editor.scrollToEnd,
          dispose() { lifetime.abort(); detach(); widget.remove(); } };
      } },
      registerSidePanel(value) { panel = value; return { open() { host.hidden = false; } }; },
      registerAction(value) { openNotes = value; }, placeAction() {},
      registerSelectionAction(value) { addToNotes = value; },
    });
    globalThis.fixture = {
      mount() { unmount = panel.mount(host, context); },
      unload() { unmount(); },
      load(text) { read.resolve({ text, revision: 'original' }); },
      open() { openNotes.run(context); },
      append(text) { return addToNotes.run({ sessionId: context.sessionId, text }); },
      writes() { return writes; },
    };`,
} });
const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ["--disable-dev-shm-usage"] });
try {
  await check({});
  await check({ wrapped: true, hidden: true });
  console.log("Session Notes: stable end on first mount and reveal, no focus steal or following later writes.");
} finally { await browser.close(); }

async function check({ wrapped, hidden }) {
  const tail = "Newest saved line.";
  const page = await browser.newPage();
  try {
    await page.setContent(`<style>
      :root { --font-prose: Arial, sans-serif; --lh-prose-size: 16px; --lh-prose-leading: 1.55; }
      body { margin: 0; }
      #outside { position: fixed; right: 0; }
      #outer { width: 470px; height: 268px; overflow: auto; }
      #notes { width: 450px; height: 220px; }
    </style><button id="outside">Outside Notes</button>
      <div id="outer"><div style="height:80px"></div><div id="notes"></div><div style="height:300px"></div></div>`);
    await page.addStyleTag({ path: path.join(plugin, "src/styles.css") });
    await page.addStyleTag({ content: editorStyles });
    await page.addScriptTag({ content: outputFiles[0].text });
    const text = [...Array.from({ length: 199 }, (_, i) => `Entry ${i + 1} with notes` +
      (wrapped && i % 4 === 0 ? " and enough text to wrap across several lines at either panel width".repeat(3) : "")), tail].join("\n");
    await page.evaluate((hidden) => {
      document.querySelector("#outside").focus();
      document.querySelector("#outer").scrollTop = 30;
      document.querySelector("#notes").hidden = !!hidden;
      fixture.mount();
    }, hidden);
    assert.equal(await page.$(".cm-content"), null, "note text has not loaded yet");
    await page.evaluate(text => fixture.load(text), text);
    await page.waitForSelector(".cm-content");
    if (hidden) {
      const before = await position();
      assert.equal(before.top, 0, "loading in a hidden pane does not scroll");
      await page.evaluate(() => {
        const host = document.querySelector("#notes");
        host.style.width = "320px"; host.style.height = "180px"; host.style.zoom = "1.25"; host.hidden = false;
      });
    }
    await atEnd("first open after loading");
    assert.deepEqual(await page.evaluate(() => fixture.writes()), [], "opening does not write");

    const scrollUp = () => page.$eval(".cm-scroller", node => { node.scrollTop = 100; });
    await scrollUp();
    await page.evaluate(() => fixture.append("Appended later."));
    await settle();
    assert.ok((await position()).top < 200, "a save must not pull the reader to the end");
    assert.deepEqual(await page.evaluate(() => fixture.writes()), [text + "\n\nAppended later."]);

    await page.evaluate(() => { document.querySelector("#notes").hidden = true; });
    await settle();
    await page.evaluate(() => {
      const host = document.querySelector("#notes");
      host.style.width = "400px"; host.style.height = "160px"; host.hidden = false;
    });
    await atEnd("revealing a resized, retained pane", "Appended later.");
    await scrollUp(); await settle();
    assert.ok((await position()).top < 200, "settled reveal is not continuous bottom lock");
    await page.evaluate(async () => {
      const host = document.querySelector("#notes");
      host.hidden = true;
      await Promise.resolve(); // Let the visibility observer see the hide.
      host.hidden = false;
      await Promise.resolve(); // The reveal has queued its measure, but not written the scroll position.
      document.querySelector(".cm-scroller").dispatchEvent(new WheelEvent("wheel", { deltaY: -30, bubbles: true }));
    });
    await settle();
    assert.ok((await position()).top < 200, "input in Notes cancels a deferred automatic scroll");
    await page.evaluate(async () => {
      fixture.open(); // Already visible: only explicit Open can request a jump.
      await Promise.resolve(); // After the action, before its deferred focus frame.
      document.querySelector(".cm-scroller").dispatchEvent(new WheelEvent("wheel", { deltaY: -30, bubbles: true }));
    });
    await settle();
    assert.ok((await position()).top < 200, "wheel input before explicit Open focuses Notes must prevent a later jump");
    await page.evaluate(() => fixture.open());
    await page.waitForFunction(() => document.activeElement?.classList.contains("cm-content"));
    await atEnd("explicit Open Notes", "Appended later.", false);
    const mac = process.platform === "darwin";
    await page.keyboard.down(mac ? "Meta" : "Control");
    await page.keyboard.press(mac ? "ArrowDown" : "End");
    await page.keyboard.up(mac ? "Meta" : "Control");
    await page.keyboard.down("Shift");
    for (let i = 0; i < "later.".length; i++) await page.keyboard.press("ArrowLeft");
    await page.keyboard.up("Shift");
    assert.equal(await page.evaluate(() => getSelection().toString()), "later.");
    await page.focus("#outside");
    await settle();
    await page.evaluate(() => fixture.open());
    await page.waitForFunction(() => document.activeElement?.classList.contains("cm-content"));
    await atEnd("restoring the editing selection", "Appended later.", false);
    assert.equal(await page.evaluate(() => getSelection().toString()), "later.");
    await page.evaluate(() => fixture.unload());
    assert.equal(await page.$(".cm-content"), null);
  } finally { await page.close(); }

  function settle() {
    return page.evaluate(async () => {
      for (let frame = 0; frame < 8; frame++) await new Promise(resolve => requestAnimationFrame(resolve));
    });
  }
  function position() {
    return page.$eval(".cm-scroller", scroller => {
      const line = scroller.querySelector(".cm-line:last-child");
      const rect = scroller.getBoundingClientRect(), last = line?.getBoundingClientRect();
      return { top: scroller.scrollTop, end: scroller.scrollHeight - scroller.clientHeight,
        line: line?.textContent, lineVisible: !!last && last.top >= rect.top && last.bottom <= rect.bottom + 1,
        focus: document.activeElement?.id, outerTop: document.querySelector("#outer").scrollTop };
    });
  }
  async function atEnd(label, expected = tail, unfocused = true) {
    await settle();
    const end = await position();
    assert.ok(end.end > 1000 && end.end - end.top <= 2 && end.lineVisible && end.line === expected,
      `${label}: ${JSON.stringify(end)}`);
    if (unfocused) {
      assert.equal(end.focus, "outside", `${label} must not move focus`);
      assert.equal(end.outerTop, 30, `${label} must not scroll an ancestor`);
    }
  }
}
