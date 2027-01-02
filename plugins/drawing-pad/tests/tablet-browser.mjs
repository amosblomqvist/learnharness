// Tablet page in a real browser against the real companion server, with the desktop side simulated.
// Needs local Chrome (CHROME_PATH or the default below). Run: npm run test:tablet
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import puppeteer from "puppeteer-core";
import { TabletServer } from "../src/tablet-server.ts";
import { TABLET_HTML, TABLET_MANIFEST } from "../src/tablet-html.ts";

const chrome = process.env.CHROME_PATH ?? "/usr/bin/google-chrome-stable";
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const page$ = await build({ entryPoints: [new URL("../src/tablet-page.ts", import.meta.url).pathname], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022" });
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "drawing-pad-tablet-browser-"));
const ops = [];
const server = new TabletServer({ dataDirectory: directory, emit: (topic, data) => { if (topic === "tablet-op") ops.push(data); },
  assets: { html: TABLET_HTML, js: page$.outputFiles[0].text, manifest: TABLET_MANIFEST }, host: "127.0.0.1", allowEphemeralPort: true });
await server.configure({ enabled: true, port: 0 });
const pairing = server.pair(), port = new URL(pairing.urls[0].url).port;
const meta = { draftId: 1, width: 0, height: 0, pixelRatio: 1, color: "#ffcc00", backgroundColor: "rgb(20, 20, 20)", hasBackground: false, anchored: false, theme: { background: "#eff1f5", foreground: "#4c4f69", muted: "#6c6f85", border: "#ccd0da" } };
const publish = (overrides = {}) => server.publish({ kind: "sheet", meta, revision: 1, from: 0, tail: [], total: 0, background: "", acks: [], ...overrides });
const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ["--no-sandbox"] });
let failed = 0;
const check = async (name, fn) => { try { await fn(); console.log(`ok - ${name}`); } catch (error) { failed++; console.log(`not ok - ${name}\n  ${error.stack?.split("\n").slice(0, 4).join("\n  ")}`); } };
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1000, height: 700, hasTouch: true });
  const errors = []; page.on("pageerror", error => errors.push(error.message));
  const response = await fetch(`http://127.0.0.1:${port}/pair/${pairing.code}`, { redirect: "manual" });
  await page.goto(`http://127.0.0.1:${port}${response.headers.get("location")}`);
  const cdp = await page.createCDPSession();
  const state = () => page.evaluate(() => { const c = document.querySelector("#ink"), d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    let n = 0, minX = 1e9, minY = 1e9, maxX = -1, maxY = -1;
    for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 0) { n++; const p = i / 4, x = p % c.width, y = Math.floor(p / c.width); minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); }
    const status = document.querySelector("#status");
    return { ink: n, box: n ? { minX, minY, maxX, maxY } : undefined, status: status.hidden ? "" : status.textContent,
      undo: !document.querySelector("#undo").disabled, clear: !document.querySelector("#clear").disabled, pen: !document.querySelector("#pen").disabled,
      pressed: document.querySelector("#eraser").getAttribute("aria-pressed") === "true" ? "eraser" : "pen" }; });
  const settle = () => sleep(250);
  const pen = async (points, force = 0.8) => {
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: points[0][0], y: points[0][1], pointerType: "pen", force: 0 });
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: points[0][0], y: points[0][1], button: "left", buttons: 1, pointerType: "pen", force });
    for (const [x, y] of points.slice(1)) await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, buttons: 1, pointerType: "pen", force });
    const [x, y] = points.at(-1);
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", pointerType: "pen", force: 0 });
  };
  const touchDrag = async (from, to) => {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: from[0], y: from[1] }] });
    for (let i = 1; i <= 5; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from[0] + (to[0] - from[0]) * i / 5, y: from[1] + (to[1] - from[1]) * i / 5 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  const touch = (type, ...points) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  const pinch = async (from, to) => { await touch("touchStart", from[0]); await touch("touchStart", ...from);
    for (let i = 1; i <= 5; i++) await touch("touchMove", ...from.map(([x, y], n) => [x + (to[n][0] - x) * i / 5, y + (to[n][1] - y) * i / 5])); await touch("touchEnd"); await settle(); };
  const near = (a, b, by, label) => assert.ok(Math.abs(a - b) <= by, `${label}: ${a} vs ${b}`);
  // Chrome routes real pen and touch input apart; synthetic events stand in for the pencil here.
  const syntheticPen = () => page.evaluate(() => { const c = document.querySelector("#ink"); c.setPointerCapture = () => {};
      const fire = (type, x, y, buttons) => c.dispatchEvent(new PointerEvent(type, { pointerId: 77, pointerType: "pen", clientX: x, clientY: y, buttons, button: 0, pressure: buttons ? 0.6 : 0, bubbles: true, cancelable: true }));
      fire("pointerdown", 500, 500, 1); fire("pointermove", 520, 505, 1); fire("pointermove", 540, 510, 1); fire("pointerup", 540, 510, 0); });
  const line = [[300, 300], [340, 310], [380, 320], [420, 330], [460, 340]];

  await check("waits for a pad and disables the tools", async () => {
    await settle(); const s = await state();
    assert.match(s.status, /Open Draw in a LearnHarness session/); assert.equal(s.pen, false);
  });
  await check("shows a blank sheet once the desktop publishes one", async () => {
    publish(); await settle(); const s = await state();
    assert.equal(s.status, ""); assert.equal(s.pen, true); assert.equal(s.undo, false); assert.equal(s.clear, false); assert.equal(s.ink, 0);
  });
  await check("before any pen is used, one touch draws and erases and two only move the page", async () => {
    ops.length = 0; await touchDrag([300, 300], [400, 340]); await settle();
    const sent = ops.filter(op => op.kind === "stroke"); assert.equal(sent.length, 1); assert.equal(sent[0].stroke.tool, "pen");
    assert.ok(ops.some(op => op.kind === "live"), "streams while drawing");
    publish({ revision: 2, tail: [sent[0].stroke], total: 1, acks: [sent[0].id] }); await settle();
    const before = (await state()).box; ops.length = 0;
    await pinch([[500, 400], [600, 400]], [[550, 450], [650, 450]]);
    assert.equal(ops.filter(op => op.kind === "stroke").length, 0, "two fingers draw nothing");
    assert.equal(ops.filter(op => op.kind === "live").length > 0, ops.some(op => op.kind === "live-cancel"), "a started preview is taken back");
    const after = (await state()).box; near(after.minX - before.minX, 50, 4, "moved x"); near(after.minY - before.minY, 50, 4, "moved y"); near(after.maxX - after.minX, before.maxX - before.minX, 3, "same size");
    await page.click("#eraser"); ops.length = 0; await touchDrag([400, 300], [400, 500]); await settle();
    assert.deepEqual(ops.map(op => op.stroke?.tool), ["eraser"]); await page.click("#pen");
    await page.reload(); await settle(); ops.length = 0; await touchDrag([300, 500], [340, 530]); await settle();
    assert.equal(ops.filter(op => op.kind === "stroke").length, 1, "still draws after a reload");
  });
  await check("the first pen stroke takes back what the hand had started, and ends drawing by touch", async () => {
    publish({ revision: 3 }); await page.reload(); await settle(); ops.length = 0;
    await touch("touchStart", [600, 600]); await touch("touchMove", [630, 640]); await sleep(100);
    await syntheticPen(); await touch("touchMove", [650, 660]); await touch("touchEnd"); await settle();
    const sent = ops.filter(op => op.kind === "stroke"); assert.equal(sent.length, 1); assert.equal(sent[0].stroke.points.length, 3);
    assert.equal(ops.filter(op => op.kind === "live-cancel").length, 1, "the hand's preview is taken back");
    await sleep(500); ops.length = 0; await touchDrag([300, 300], [400, 340]); await settle(); assert.equal(ops.length, 0);
    publish({ revision: 4 }); await page.reload(); await settle();
  });
  await check("Apple-Pencil-style strokes stream live, keep pressure, and show at once", async () => {
    ops.length = 0; await pen(line); await settle();
    const kinds = ops.map(op => op.kind);
    assert.equal(kinds.at(-1), "stroke"); assert.ok(kinds.includes("live"), kinds.join());
    assert.equal(ops.find(op => op.kind === "live").reset, true);
    const stroke = ops.at(-1).stroke;
    assert.equal(stroke.tool, "pen"); assert.ok(stroke.points.length >= line.length, `${stroke.points.length} points`);
    assert.ok(stroke.points.every(point => point.pressure > 0.7 && point.pressure < 0.9), JSON.stringify(stroke.points.map(p => p.pressure)));
    assert.ok((await state()).ink > 200, "pending stroke is drawn before the desktop confirms");
    assert.equal((await state()).undo, true);
  });
  let confirmed;
  await check("keeps the stroke when the desktop acknowledges it, and undo goes through the desktop", async () => {
    const op = ops.at(-1); confirmed = op.stroke;
    publish({ revision: 2, from: 0, tail: [op.stroke], total: 1, acks: [op.id] }); await settle();
    const s = await state(); assert.ok(s.ink > 200); assert.equal(s.undo, true); assert.equal(s.clear, true);
    ops.length = 0; await page.click("#undo"); await settle();
    assert.deepEqual(ops.map(o => ({ kind: o.kind, draftId: o.draftId })), [{ kind: "undo", draftId: 1 }]);
    assert.ok((await state()).ink > 200, "nothing changes until the desktop applies the undo");
    publish({ revision: 3, from: 0, tail: [], total: 0 }); await settle();
    const after = await state(); assert.equal(after.ink, 0); assert.equal(after.undo, false);
  });
  await check("ink the desktop never answers does not linger: the tablet says no pad is open", async () => {
    ops.length = 0; await pen(line); await settle(); assert.ok((await state()).ink > 200);
    await sleep(4500); assert.match((await state()).status, /Open Draw in a LearnHarness session/);
    publish({ revision: 3 }); await settle(); const s = await state(); assert.equal(s.status, ""); assert.equal(s.ink, 0);
  });
  await check("a finger pans the view; a palm right after the pencil does not", async () => {
    publish({ revision: 4, from: 0, tail: [confirmed], total: 1 }); await settle();
    const before = (await state()).box;
    await touchDrag([100, 500], [200, 560]); await settle();
    const moved = (await state()).box;
    assert.ok(Math.abs(moved.minX - before.minX - 100) <= 3 && Math.abs(moved.minY - before.minY - 60) <= 3, JSON.stringify({ before, moved }));
    await pen([[700, 100], [710, 100], [720, 100]]); // a pen stroke, then an immediate touch
    await touchDrag([100, 500], [300, 650]); await settle();
    const palm = (await state()).box;
    assert.ok(Math.abs(palm.minX - moved.minX) <= 3, "touch right after the pencil lifted was rejected");
    ops.length = 0;
  });
  await check("a palm that lands before the pencil does not block or shift the stroke", async () => {
    await sleep(500);
    const before = (await state()).box;
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 600, y: 600 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 630, y: 640 }] });
    await sleep(100); ops.length = 0;
    await syntheticPen();
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }); await settle();
    const sent = ops.filter(op => op.kind === "stroke"); assert.equal(sent.length, 1, "the pencil stroke was sent");
    assert.equal(sent[0].stroke.points.length, 3);
    const after = (await state()).box; assert.ok(Math.abs(after.minX - before.minX) <= 3 && Math.abs(after.minY - before.minY) <= 3, JSON.stringify({ before, after }));
  });
  await check("a stroke survives a dropped request", async () => {
    let dropped = 0; const drop = request => { if (request.method() === "POST" && dropped < 2) { dropped++; void request.abort("connectionreset"); } else void request.continue(); };
    await page.setRequestInterception(true); page.on("request", drop);
    ops.length = 0; await pen(line); await sleep(1500);
    page.off("request", drop); await page.setRequestInterception(false);
    assert.equal(dropped, 2); assert.equal(ops.filter(op => op.kind === "stroke").length, 1);
  });
  await check("the eraser sends one whole-stroke eraser op and no live preview ops", async () => {
    publish({ revision: 5, from: 0, tail: [confirmed], total: 1 }); await settle();
    await page.click("#eraser"); await settle(); assert.equal((await state()).pressed, "eraser");
    ops.length = 0; await pen([[200, 300], [300, 300], [400, 300]]); await settle();
    assert.deepEqual(ops.map(op => op.kind), ["stroke"]); assert.equal(ops[0].stroke.tool, "eraser");
    await page.click("#pen");
  });
  await check("a new drawing replaces the old one and resets the view", async () => {
    publish({ meta: { ...meta, draftId: 2 }, revision: 1, from: 0, tail: [], total: 0 }); await settle();
    assert.equal((await state()).ink, 0);
    ops.length = 0; await pen(line); await settle();
    assert.equal(ops.at(-1).draftId, 2);
  });
  await check("two fingers zoom around the point between them, and strokes land under the pencil", async () => {
    publish({ meta: { ...meta, draftId: 3 }, revision: 1, tail: [confirmed], total: 1 }); await sleep(500);
    const a = (await state()).box; ops.length = 0;
    await pinch([[400, 300], [500, 300]], [[350, 300], [550, 300]]);
    const b = (await state()).box;
    near(b.maxX - b.minX, 2 * (a.maxX - a.minX), 5, "width"); near(b.minX - 450, 2 * (a.minX - 450), 5, "left"); near(b.minY - 300, 2 * (a.minY - 300), 5, "top");
    assert.equal(ops.length, 0, "zooming draws nothing");
    await pinch([[400, 300], [500, 300]], [[350, 300], [550, 300]]);
    const limit = (await state()).box; near(limit.maxX - limit.minX, b.maxX - b.minX, 3, "no closer than the desktop allows");
    await pen([[600, 500], [640, 500]]); await settle();
    const points = ops.at(-1).stroke.points; near(points.at(-1).x - points[0].x, 20, 1, "drawn in sheet units");
    near((await state()).box.maxY, 503, 4, "ink is under the pencil");
    await sleep(500); await pinch([[350, 300], [550, 300]], [[401, 300], [499, 300]]);
    const c = (await state()).box; near(c.minX, a.minX, 3, "back to real size");
  });
  await check("once a pen was used fingers only move the page, also after a reload", async () => {
    await page.reload(); publish({ meta: { ...meta, draftId: 4 }, revision: 1, tail: [confirmed], total: 1 }); await sleep(500);
    const before = (await state()).box; ops.length = 0;
    await touchDrag([300, 500], [340, 530]); await pinch([[500, 400], [600, 400]], [[550, 450], [650, 450]]);
    assert.equal(ops.length, 0);
    const after = (await state()).box; near(after.minX - before.minX, 90, 5, "moved x"); near(after.minY - before.minY, 80, 5, "moved y");
  });
  await check("shows the waiting message when the pad closes", async () => {
    server.publish({ kind: "none", window: 0 }); await settle();
    assert.match((await state()).status, /Open Draw in a LearnHarness session/);
  });
  await check("a removed device is told so", async () => {
    server.revoke(server.status().devices[0].id); await sleep(3500);
    assert.match((await state()).status, /removed/);
  });
  assert.deepEqual(errors, [], "no page errors");
} finally { await browser.close(); server.dispose(); fs.rmSync(directory, { recursive: true, force: true }); }
if (failed) { console.log(`${failed} failed`); process.exitCode = 1; } else console.log("all tablet browser checks passed");
