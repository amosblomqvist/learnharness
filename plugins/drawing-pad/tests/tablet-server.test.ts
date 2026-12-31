import assert from "node:assert/strict";
import { afterEach, it, mock } from "node:test";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { listAddresses, TabletServer } from "../src/tablet-server.ts";
import { wireDraftId, type TabletEvent } from "../src/tablet-protocol.ts";

const meta = { draftId: 1, width: 670, height: 300, pixelRatio: 2, color: "#ffffff", backgroundColor: "rgb(24, 24, 27)", hasBackground: true, anchored: true, theme: { background: "#141414", foreground: "#e6e6e6", muted: "#8d8d8d", border: "#434343" } };
const PNG = "data:image/png;base64," + Buffer.from("fake-png-bytes").toString("base64");
const stroke = (x: number) => ({ tool: "pen" as const, points: [{ x, y: 1, pressure: 0.5 }] });
const open: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const close of open.splice(0)) await close(); mock.restoreAll(); });

function fixture(dataDirectory?: string) {
  const directory = dataDirectory ?? fs.mkdtempSync(path.join(os.tmpdir(), "drawing-pad-tablet-"));
  const emitted: { topic: string; data: unknown }[] = [];
  const make = () => new TabletServer({ dataDirectory: directory, emit: (topic, data) => { emitted.push({ topic, data }); },
    assets: { html: "<html>PAGE</html>", js: "//app", manifest: "{}" }, host: "127.0.0.1", allowEphemeralPort: true });
  const server = make();
  open.push(() => { server.dispose(); });
  if (!dataDirectory) open.push(() => fs.rmSync(directory, { recursive: true, force: true }));
  return { directory, emitted, server, make };
}
/** The app advertises LAN names; tests bind loopback, so reuse only the port. */
const loopback = (pairing: { urls: { url: string }[] }) => `http://127.0.0.1:${new URL(pairing.urls[0]!.url).port}`;
async function running() {
  const f = fixture();
  await f.server.configure({ enabled: true, port: 0 });
  const pairing = f.server.pair();
  const origin = loopback(pairing);
  return { ...f, origin, pairing };
}
async function paired(f: Awaited<ReturnType<typeof running>>, code = f.pairing.code) {
  const response = await fetch(`${f.origin}/pair/${code}`, { redirect: "manual", headers: { "User-Agent": "Mozilla/5.0 (iPad; CPU OS 17_0)" } });
  return { response, base: response.headers.get("location") ? `${f.origin}${response.headers.get("location")}` : "" };
}
/** Reads server-sent events as parsed objects. */
async function events(url: string) {
  const controller = new AbortController();
  const response = await fetch(url, { signal: controller.signal });
  const reader = response.body!.getReader(), decoder = new TextDecoder();
  let buffer = ""; const queue: TabletEvent[] = [];
  const pull = async (): Promise<TabletEvent> => {
    for (;;) {
      if (queue.length) return queue.shift()!;
      const { value, done } = await reader.read();
      if (done) throw new Error("stream ended");
      buffer += decoder.decode(value, { stream: true });
      for (let i = buffer.indexOf("\n\n"); i >= 0; i = buffer.indexOf("\n\n")) {
        const frame = buffer.slice(0, i); buffer = buffer.slice(i + 2);
        const line = frame.split("\n").find(entry => entry.startsWith("data: "));
        if (line) queue.push(JSON.parse(line.slice(6)));
      }
    }
  };
  const ended = async () => { try { for (;;) { const { done } = await reader.read(); if (done) return true; } } catch { return true; } };
  open.push(() => controller.abort());
  return { response, next: pull, ended };
}
const post = (url: string, body: unknown) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });
const sheet = (overrides = {}) => ({ kind: "sheet", meta, revision: 1, from: 0, tail: [], total: 0, background: PNG, acks: [], ...overrides });

it("is off by default: nothing listens and pairing is refused", async () => {
  const f = fixture();
  await f.server.start();
  assert.deepEqual(f.server.status(), { enabled: false, port: 47831, listening: false, addresses: [], devices: [] });
  assert.throws(() => f.server.pair(), /not running/);
});
it("enables, listens and serves only the explanatory root page without a token", async () => {
  const f = await running();
  assert.equal(f.server.status().listening, true);
  const root = await fetch(`${f.origin}/`);
  assert.equal(root.status, 200); assert.match(await root.text(), /Settings → Drawing Pad/);
  for (const pathName of ["/app.js", "/events", "/op", "/t/short/", `/t/${"a".repeat(43)}/`, `/t/${"a".repeat(43)}/events`, "/api/chats", "/pair/x", "/../etc/passwd"])
    assert.equal((await fetch(`${f.origin}${pathName}`)).status === 404 || (await fetch(`${f.origin}${pathName}`)).status === 403, true, pathName);
  assert.equal((await fetch(`${f.origin}/`, { method: "POST" })).status, 405);
  for (const [name, value] of Object.entries({ "x-content-type-options": "nosniff", "cache-control": "no-store", "referrer-policy": "no-referrer" })) assert.equal(root.headers.get(name), value);
});
it("pairs once with a one-time code, hashing the device token at rest", async () => {
  const f = await running();
  const { response, base } = await paired(f);
  assert.equal(response.status, 302); assert.match(base, /\/t\/[A-Za-z0-9_-]{43}\/$/);
  assert.equal((await paired(f)).response.status, 403, "code is single-use");
  const token = /\/t\/([^/]+)\//.exec(base)![1]!;
  const stored = fs.readFileSync(path.join(f.directory, "tablet.json"), "utf8");
  assert.equal(stored.includes(token), false); assert.equal(stored.includes(f.pairing.code), false);
  assert.equal((fs.statSync(path.join(f.directory, "tablet.json")).mode & 0o777), 0o600);
  const page = await fetch(base);
  assert.equal(page.status, 200); assert.equal(await page.text(), "<html>PAGE</html>");
  assert.match(page.headers.get("content-security-policy") ?? "", /default-src 'none'.*script-src 'self'/);
  assert.equal(await (await fetch(`${base}app.js`)).text(), "//app");
  assert.equal((await fetch(`${base}manifest.webmanifest`)).headers.get("content-type"), "application/manifest+json");
  assert.equal((await fetch(`${base}state`)).status, 204);
  const device = f.server.status().devices[0]!;
  assert.match(device.name, /^iPad · /); assert.equal(device.connected, false);
});
it("rejects expired pairing codes", async () => {
  const f = fixture();
  await f.server.configure({ enabled: true, port: 0 });
  const now = Date.now(); const pairing = f.server.pair();
  const origin = loopback(pairing);
  mock.method(Date, "now", () => now + 11 * 60_000);
  assert.equal((await fetch(`${origin}/pair/${pairing.code}`, { redirect: "manual" })).status, 403);
});
async function freePort(): Promise<number> {
  const probe = net.createServer(); await new Promise<void>(resolve => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as net.AddressInfo; await new Promise<void>(resolve => probe.close(() => resolve())); return port;
}
it("keeps paired devices across restarts and listens again when enabled", async () => {
  // A concrete port: the saved file never keeps the test-only ephemeral port 0.
  const first = fixture();
  await first.server.configure({ enabled: true, port: await freePort() });
  const f = { ...first, pairing: first.server.pair() } as Awaited<ReturnType<typeof running>>;
  f.origin = loopback(f.pairing);
  const { base } = await paired(f);
  f.server.dispose(); await new Promise(resolve => setTimeout(resolve, 50));
  const second = fixture(f.directory);
  await second.server.start();
  assert.equal(second.server.status().listening, true); assert.equal(second.server.status().devices.length, 1);
  // ephemeral ports differ, so ask the new instance for its own origin
  const origin = loopback(second.server.pair());
  assert.equal((await fetch(`${origin}${new URL(base).pathname}`)).status, 200);
});
it("streams the current sheet to a connecting tablet and relays deltas in order", async () => {
  const f = await running(); const { base } = await paired(f);
  const stream = await events(`${base}events`);
  assert.deepEqual(await stream.next(), { type: "none" });
  assert.equal(f.server.status().devices[0]!.connected, true);
  assert.deepEqual(f.server.publish(sheet({ from: 0, tail: [stroke(1)], total: 1 })), { resync: false });
  const snapshot = await stream.next();
  assert.equal(snapshot.type, "sheet"); if (snapshot.type !== "sheet") return;
  assert.deepEqual(snapshot.strokes, [stroke(1)]); assert.match(snapshot.background ?? "", /^[a-f0-9]{20}$/);
  const image = await fetch(`${base}bg/${snapshot.background}`);
  assert.equal(image.status, 200); assert.equal(image.headers.get("content-type"), "image/png"); assert.equal(Buffer.from(await image.arrayBuffer()).toString(), "fake-png-bytes");
  assert.equal((await fetch(`${base}bg/${"0".repeat(20)}`)).status, 404);
  f.server.publish({ kind: "sheet", meta, revision: 2, from: 1, tail: [stroke(2)], total: 2, acks: ["op1"] });
  assert.deepEqual(await stream.next(), { type: "strokes", draftId: 1, revision: 2, from: 1, tail: [stroke(2)], total: 2, acks: ["op1"] });
  f.server.publish({ kind: "sheet", meta, revision: 3, from: 1, tail: [], total: 1, acks: [] }); // undo
  assert.deepEqual(await stream.next(), { type: "strokes", draftId: 1, revision: 3, from: 1, tail: [], total: 1, acks: [] });
  f.server.publish({ kind: "sheet", meta: { ...meta, color: "#000000" }, revision: 4, from: 1, tail: [], total: 1, acks: [] });
  const recolored = await stream.next(); assert.equal(recolored.type, "sheet");
  // a late tablet receives the accumulated state in its first event
  const late = await events(`${base}events`);
  const initial = await late.next();
  assert.equal(initial.type === "sheet" && initial.strokes.length, 1);
  f.server.publish({ kind: "none", window: 0 });
  assert.deepEqual(await stream.next(), { type: "none" });
  assert.equal((await fetch(`${base}bg/${snapshot.background}`)).status, 404, "background is dropped with the sheet");
});
it("asks the desktop to resync when a delta does not fit the mirror", async () => {
  const f = await running();
  assert.deepEqual(f.server.publish({ kind: "sheet", meta, revision: 1, from: 1, tail: [stroke(1)], total: 2, acks: [] }), { resync: true }, "delta before any snapshot");
  assert.deepEqual(f.server.publish(sheet({ from: 0, tail: [stroke(1)], total: 1 })), { resync: false });
  assert.deepEqual(f.server.publish({ kind: "sheet", meta, revision: 2, from: 5, tail: [stroke(2)], total: 6, acks: [] }), { resync: true });
  assert.deepEqual(f.server.publish(sheet({ from: 0, tail: [stroke(1)], total: 1 })), { resync: false }, "a full message recovers");
  assert.deepEqual(f.server.publish({ kind: "sheet", meta, revision: 3, from: 1, tail: [stroke(2)], total: 9, acks: [] }), { resync: true }, "wrong total");
  assert.deepEqual(f.server.publish(sheet({ from: 0, tail: [stroke(1)], total: 5 })), { resync: true }, "snapshot total mismatch");
  assert.throws(() => f.server.publish({ kind: "sheet", meta, revision: 1, from: 0, tail: [], total: 0, background: "javascript:alert(1)", acks: [] }));
});
it("accepts tablet operations only for the current drawing and emits them to the desktop", async () => {
  const f = await running(); const { base } = await paired(f);
  const op = { kind: "stroke", draftId: 1, id: "op1", stroke: stroke(4) };
  assert.equal((await post(`${base}op`, op)).status, 409, "no drawing yet");
  f.server.publish(sheet());
  assert.equal((await post(`${base}op`, op)).status, 204);
  assert.deepEqual(f.emitted.filter(entry => entry.topic === "tablet-op").map(entry => entry.data), [op]);
  assert.equal((await post(`${base}op`, op)).status, 204, "a repeated request is accepted");
  assert.equal(f.emitted.filter(entry => entry.topic === "tablet-op").length, 1, "but applied once");
  assert.equal((await post(`${base}op`, { ...op, draftId: 2 })).status, 409);
  assert.equal((await post(`${base}op`, { ...op, stroke: { tool: "clear", points: [] } })).status, 400);
  assert.equal((await post(`${base}op`, "not json")).status, 400);
  assert.equal((await post(`${base}op`, { kind: "undo", draftId: 1, id: "u1" })).status, 204);
  assert.equal((await fetch(`${base}op`)).status, 405);
  const huge = { kind: "live", draftId: 1, id: "big", reset: true, points: Array.from({ length: 160000 }, () => ({ x: 1, y: 1, pressure: 0.5 })) };
  assert.equal((await post(`${base}op`, huge)).status, 413);
});
it("revoking a device ends its stream and invalidates its token", async () => {
  const f = await running(); const { base } = await paired(f);
  const stream = await events(`${base}events`); await stream.next();
  const id = f.server.status().devices[0]!.id;
  assert.equal(f.server.revoke(id).devices.length, 0);
  assert.equal(await stream.ended(), true);
  assert.equal((await fetch(base)).status, 404); assert.equal((await fetch(`${base}state`)).status, 404);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.directory, "tablet.json"), "utf8")).devices.length, 0);
});
it("remembers when a tablet was last seen across a restart", async () => {
  const f = await running(); const { base } = await paired(f);
  await new Promise(resolve => setTimeout(resolve, 5));
  await (await events(`${base}events`)).next();
  const seen = f.server.status().devices[0]!; assert.ok(seen.lastSeen > seen.createdAt);
  assert.equal(f.make().status().devices[0]!.lastSeen, seen.lastSeen);
});
it("rate-limits repeated bad tokens and bad pairing codes", async () => {
  const f = await running();
  const statuses: number[] = [];
  for (let i = 0; i < 25; i++) statuses.push((await fetch(`${f.origin}/t/${"b".repeat(43)}/events`)).status);
  assert.equal(statuses[0], 404); assert.equal(statuses.at(-1), 429);
  assert.equal((await fetch(`${f.origin}/pair/${"c".repeat(32)}`, { redirect: "manual" })).status, 429, "pairing is limited too");
  const { base } = await paired(f); assert.notEqual(base, "", "the code on the computer's screen still works");
  assert.equal((await fetch(`${base}state`)).status, 204, "and a paired tablet is not locked out");
});
it("reports a busy port instead of throwing, and recovers on another port", async () => {
  const blocker = net.createServer(); await new Promise<void>(resolve => blocker.listen(0, "127.0.0.1", resolve)); open.push(() => new Promise<void>(resolve => { blocker.close(() => resolve()); }));
  const taken = (blocker.address() as net.AddressInfo).port;
  const f = fixture();
  const status = await f.server.configure({ enabled: true, port: taken });
  assert.equal(status.listening, false); assert.match(status.error ?? "", /already in use/);
  const recovered = await f.server.configure({ port: 0 });
  assert.equal(recovered.listening, true); assert.equal(recovered.error, undefined);
  await assert.rejects(f.server.configure({ port: 80 }), /port/i);
  const off = await f.server.configure({ enabled: false });
  assert.equal(off.listening, false);
});
it("turning the switch off closes streams and drops the mirror", async () => {
  const f = await running(); const { base } = await paired(f);
  f.server.publish(sheet());
  const stream = await events(`${base}events`); await stream.next();
  await f.server.configure({ enabled: false });
  assert.equal(await stream.ended(), true);
  await assert.rejects(fetch(`${f.origin}/`));
  await f.server.configure({ enabled: true });
  const again = loopback(f.server.pair());
  const fresh = await events(`${again}${new URL(base).pathname}events`);
  assert.deepEqual(await fresh.next(), { type: "none" }, "mirror was reset");
});
it("tolerates a corrupt settings file by starting disabled", () => {
  const f = fixture();
  fs.writeFileSync(path.join(f.directory, "tablet.json"), "{not json");
  assert.equal(f.make().status().enabled, false);
  fs.writeFileSync(path.join(f.directory, "tablet.json"), JSON.stringify({ enabled: true, port: 3, devices: [{ id: 1 }, null] }));
  const loaded = f.make().status(); assert.equal(loaded.enabled, true); assert.equal(loaded.port, 47831); assert.deepEqual(loaded.devices, []);
});
it("accepts a minute of unbroken pen movement", async () => {
  const f = await running(); const { base } = await paired(f); f.server.publish(sheet());
  const points = Array.from({ length: 14_400 }, (_, i) => ({ x: -123.45678901234567 + i / 7, y: 456.78901234567 - i / 3, pressure: 0.123456789 }));
  assert.equal((await post(`${base}op`, { kind: "stroke", draftId: 1, id: "long", stroke: { tool: "pen", points } })).status, 204);
});
const windowSheet = (window: number, overrides = {}) => sheet({ meta: { ...meta, draftId: wireDraftId(window, 1) }, ...overrides });
const checks = (f: { emitted: { topic: string }[] }) => f.emitted.filter(entry => entry.topic === "tablet-check").length;
it("a second window without a pad does not take the tablet from the first", async () => {
  const f = await running(); const { base } = await paired(f);
  const stream = await events(`${base}events`); await stream.next();
  f.server.publish(windowSheet(7)); assert.equal((await stream.next()).type, "sheet");
  f.server.publish({ kind: "none", window: 8 }); assert.equal(checks(f), 1);
  f.server.publish(windowSheet(7)); // its answer
  assert.equal((await stream.next()).type, "sheet");
  await new Promise(resolve => setTimeout(resolve, 1700));
  assert.equal((await post(`${base}op`, { kind: "undo", draftId: wireDraftId(7, 1), id: "u" })).status, 204, "still the open drawing");
  f.server.publish({ kind: "none", window: 7 }); assert.deepEqual(await stream.next(), { type: "none" });
  assert.equal(checks(f), 2, "another window may still have a pad open");
});
it("lets go of a window that is gone: after a reload, and when ink is not answered", async () => {
  const f = await running(); const { base } = await paired(f);
  const stream = await events(`${base}events`); await stream.next();
  f.server.publish(windowSheet(7)); await stream.next();
  f.server.publish({ kind: "none", window: 8 });
  assert.deepEqual(await stream.next(), { type: "none" });
  f.server.publish(windowSheet(9)); await stream.next();
  assert.equal((await post(`${base}op`, { kind: "stroke", draftId: wireDraftId(9, 1), id: "s", stroke: stroke(1) })).status, 204);
  assert.deepEqual(await stream.next(), { type: "none" });
});
it("offers an IP address a tablet can reach first, then the name, and virtual networks last", () => {
  const entry = (address: string, internal = false) => [{ address, family: "IPv4", internal, netmask: "", mac: "", cidr: null }] as unknown as os.NetworkInterfaceInfo[];
  const hosts = listAddresses({ lo: entry("127.0.0.1", true), docker0: entry("172.17.0.1"), "vEthernet (WSL)": entry("172.30.0.1"), tailscale0: entry("100.84.1.2"), wlo1: entry("192.168.1.5") }).map(address => address.host);
  assert.deepEqual(hosts.filter(host => !host.endsWith(".local")), ["192.168.1.5", "100.84.1.2", "172.17.0.1", "172.30.0.1"]);
  assert.equal(hosts.findIndex(host => host.endsWith(".local")), 2);
});
