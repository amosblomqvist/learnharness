/**
 * Low-resource idle mode: the setting (parse, sanitize, resolve, persist and
 * the shell's own reader), the shared timer (electron/idle-mode.cjs), the
 * Mobile Access gateway through idle (same link, same trust checks, on-demand
 * re-check, open streams untouched), and what idle actually stops.
 * Scratch profiles only: every file lives under a fresh temp directory.
 */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { createServer, request as httpRequest, type ServerResponse } from "node:http";
import { connect } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-idle-mode-"));
process.env.HOME = path.join(scratch, "home");
process.env.LH_DATA_DIR = path.join(scratch, "data");
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
fs.mkdirSync(process.env.HOME, { recursive: true });
fs.mkdirSync(process.env.LH_DATA_DIR, { recursive: true });
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");

const { SETTINGS_FILE } = await import("../config.ts");
const { readSettings, writeSettings } = await import("../src/store/settings.ts");
const { resolveSettings } = await import("../src/core/settings-resolution.ts");
const { sanitizeUserSettings } = await import("../src/core/settings.ts");
const { parseGeneralSettingsBody } = await import("../src/server/settings-body.ts");
const { composeIdleEnabled, composeIdleTimeout } = await import("../components/settings/idle-mode-settings.tsx");
const { createIdleMode, idleSettingsFrom, readIdleSettings } = await import("../electron/idle-mode.cjs");
const { createMobileAccess } = await import("../electron/mobile-access.cjs");

after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const MINUTE = 60_000;

describe("idle mode setting", () => {
	it("defaults to on with a five-minute timeout everywhere it is read", () => {
		assert.deepEqual(resolveSettings(null).general.idleMode, { enabled: true, timeoutMinutes: 5 });
		assert.deepEqual(idleSettingsFrom(null), { enabled: true, timeoutMinutes: 5 });
		assert.deepEqual(readIdleSettings(path.join(scratch, "missing")), { enabled: true, timeoutMinutes: 5 });
	});

	it("PUT accepts whole minutes 1..120 and rejects (never clamps) anything else", () => {
		for (const timeoutMinutes of [1, 5, 37, 120]) {
			const parsed = parseGeneralSettingsBody({ idleMode: { enabled: false, timeoutMinutes } });
			assert.ok(parsed.ok);
			assert.deepEqual(parsed.settings, { idleMode: { enabled: false, timeoutMinutes } });
		}
		for (const timeoutMinutes of [0, 121, 2.5, -5, "5", null]) {
			const parsed = parseGeneralSettingsBody({ idleMode: { timeoutMinutes } });
			assert.equal(parsed.ok, false, `rejects ${String(timeoutMinutes)}`);
			if (!parsed.ok) assert.match(parsed.error, /1 to 120/);
		}
		assert.equal(parseGeneralSettingsBody({ idleMode: { enabled: "yes" } }).ok, false);
		assert.equal(parseGeneralSettingsBody({ idleMode: true }).ok, false);
	});

	it("the Settings row composes the whole general section and validates input", () => {
		assert.deepEqual(composeIdleEnabled({ autoUpdate: false, idleMode: { timeoutMinutes: 9 } }, false), { autoUpdate: false, idleMode: { timeoutMinutes: 9, enabled: false } });
		assert.deepEqual(composeIdleTimeout({ autoUpdate: false }, "12"), { ok: true, settings: { autoUpdate: false, idleMode: { timeoutMinutes: 12 } } });
		assert.deepEqual(composeIdleTimeout({ idleMode: { enabled: false, timeoutMinutes: 9 } }, ""), { ok: true, settings: { idleMode: { enabled: false } } });
		for (const draft of ["0", "121", "1.5", "1e1", "-3", "abc"]) assert.equal(composeIdleTimeout(undefined, draft).ok, false, draft);
	});

	it("persists through the store, survives a reload, and the desktop shell reads the same values", () => {
		const record = { version: 1 as const, general: { autoUpdate: true, idleMode: { enabled: false, timeoutMinutes: 17 } } };
		assert.deepEqual(writeSettings(record), record);
		assert.deepEqual(readSettings()?.general, record.general);
		assert.deepEqual(JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8")).general.idleMode, { enabled: false, timeoutMinutes: 17 });
		assert.deepEqual(readIdleSettings(path.dirname(SETTINGS_FILE)), { enabled: false, timeoutMinutes: 17 });
		assert.deepEqual(resolveSettings(readSettings()).general.idleMode, { enabled: false, timeoutMinutes: 17 });
		// A hand-damaged timeout falls back per field; the toggle survives.
		fs.writeFileSync(SETTINGS_FILE, JSON.stringify({ version: 1, general: { idleMode: { enabled: false, timeoutMinutes: 500 } } }));
		assert.deepEqual(sanitizeUserSettings(JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8")))?.general, { idleMode: { enabled: false } });
		assert.deepEqual(readIdleSettings(path.dirname(SETTINGS_FILE)), { enabled: false, timeoutMinutes: 5 });
		fs.rmSync(SETTINGS_FILE, { force: true });
	});
});

/** A hand-driven clock: one pending timer at most (the controller arms one). */
function fakeClock(start = 1_000_000) {
	let now = start;
	let pending: { at: number; fn: () => void; id: number } | null = null;
	let ids = 0;
	let armed = 0;
	return {
		now: () => now,
		setTimer: (fn: () => void, ms: number) => { armed++; pending = { at: now + ms, fn, id: ++ids }; return pending.id; },
		clearTimer: (id: unknown) => { if (pending?.id === id) pending = null; },
		/** Advance wall time, firing the timer when due (like a running process). */
		advance(ms: number) {
			now += ms;
			while (pending && pending.at <= now) { const { fn } = pending; pending = null; fn(); }
		},
		/** Advance wall time with timers frozen (the computer asleep). */
		sleep(ms: number) { now += ms; },
		get pending() { return pending; },
		get armed() { return armed; },
	};
}

function controller(settings: { enabled: boolean; timeoutMinutes: number }) {
	const clock = fakeClock();
	const changes: Array<{ appIdle: boolean; desktopQuiescent: boolean }> = [];
	const current = { ...settings };
	const idle = createIdleMode({ readSettings: () => ({ ...current }), onChange: s => changes.push({ appIdle: s.appIdle, desktopQuiescent: s.desktopQuiescent }), now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
	return { clock, changes, settings: current, idle };
}

describe("the shared idle timer", () => {
	it("default five minutes: no change before, idle and quiescent at the deadline", () => {
		const { clock, changes, idle } = controller({ enabled: true, timeoutMinutes: 5 });
		clock.advance(5 * MINUTE - 1);
		assert.deepEqual(changes, []);
		clock.advance(1);
		assert.deepEqual(changes, [{ appIdle: true, desktopQuiescent: true }]);
		assert.equal(clock.pending, null, "nothing is armed while idle: no polling");
		idle.activity("desktop");
		assert.deepEqual(changes.at(-1), { appIdle: false, desktopQuiescent: false });
	});

	it("custom timeouts apply, and a changed timeout is honored at the next deadline", () => {
		const { clock, changes, settings, idle } = controller({ enabled: true, timeoutMinutes: 2 });
		clock.advance(2 * MINUTE);
		assert.equal(changes.length, 1);
		idle.activity("desktop");
		settings.timeoutMinutes = 30;
		idle.settingsChanged();
		clock.advance(29 * MINUTE);
		assert.equal(changes.length, 2, "30-minute timeout not reached yet");
		clock.advance(MINUTE);
		assert.deepEqual(changes.at(-1), { appIdle: true, desktopQuiescent: true });
	});

	it("activity on either side restarts the one timer", () => {
		const { clock, changes, idle } = controller({ enabled: true, timeoutMinutes: 5 });
		clock.advance(4 * MINUTE); idle.activity("phone");
		clock.advance(4 * MINUTE); idle.activity("desktop");
		clock.advance(4 * MINUTE);
		assert.deepEqual(changes, []);
		clock.advance(MINUTE);
		assert.equal(changes.length, 1);
	});

	it("phone activity ends app idle without waking the desktop window", () => {
		const { clock, changes, idle } = controller({ enabled: true, timeoutMinutes: 5 });
		clock.advance(5 * MINUTE);
		idle.activity("phone");
		assert.deepEqual(changes.at(-1), { appIdle: false, desktopQuiescent: true });
		clock.advance(5 * MINUTE);
		assert.deepEqual(changes.at(-1), { appIdle: true, desktopQuiescent: true });
		idle.activity("desktop");
		assert.deepEqual(changes.at(-1), { appIdle: false, desktopQuiescent: false });
	});

	it("disabled never idles; turning it off while idle restores normal behavior at once", () => {
		const off = controller({ enabled: false, timeoutMinutes: 1 });
		off.clock.advance(600 * MINUTE);
		assert.deepEqual(off.changes, []);
		assert.equal(off.clock.pending, null);

		const { clock, changes, settings, idle } = controller({ enabled: true, timeoutMinutes: 1 });
		clock.advance(MINUTE);
		assert.equal(idle.state().desktopQuiescent, true);
		settings.enabled = false;
		idle.settingsChanged();
		assert.deepEqual(changes.at(-1), { appIdle: false, desktopQuiescent: false });
		clock.advance(600 * MINUTE);
		assert.equal(changes.length, 2);
		settings.enabled = true;
		idle.settingsChanged();
		clock.advance(MINUTE);
		assert.equal(idle.state().appIdle, true, "turning it back on re-arms from the last activity");
	});

	it("disabling is noticed at the deadline even without a settings report (a phone save)", () => {
		const { clock, changes, settings } = controller({ enabled: true, timeoutMinutes: 5 });
		settings.enabled = false;
		clock.advance(5 * MINUTE);
		assert.deepEqual(changes, []);
	});

	it("sleep/wake: an overdue deadline goes idle on resume; otherwise the remainder is re-armed", () => {
		const overdue = controller({ enabled: true, timeoutMinutes: 5 });
		overdue.clock.advance(MINUTE);
		overdue.clock.sleep(60 * MINUTE);
		overdue.idle.systemResumed();
		assert.deepEqual(overdue.changes, [{ appIdle: true, desktopQuiescent: true }]);
		overdue.idle.activity("desktop");
		assert.equal(overdue.idle.state().desktopQuiescent, false, "input after waking resumes at once");

		const short = controller({ enabled: true, timeoutMinutes: 5 });
		short.clock.advance(MINUTE);
		short.clock.sleep(2 * MINUTE);
		short.idle.systemResumed();
		assert.deepEqual(short.changes, []);
		assert.equal(short.clock.pending?.at, short.clock.now() + 2 * MINUTE);
	});

	it("close stops the timer (explicit Quit)", () => {
		const { clock, changes, idle } = controller({ enabled: true, timeoutMinutes: 1 });
		idle.close();
		clock.advance(10 * MINUTE);
		assert.deepEqual(changes, []);
	});
});

const directOrigin = "http://100.64.1.1:9081";
const directHost = "100.64.1.1:9081";
const owner = "100.64.1.2";
const route = { origin: directOrigin, address: "100.64.1.1", owners: new Set([owner]) };
type Tailnet = { direct?: typeof route } | null;

describe("Mobile Access through idle", () => {
	it("serves the same link with the same trust checks, re-checks on demand, and pauses only the periodic check", async () => {
		const directory = fs.mkdtempSync(path.join(scratch, "mobile-"));
		let held: ServerResponse | undefined;
		const upstream = createServer((request, response) => {
			if (request.url === "/api/chats/c1/stream") {
				response.writeHead(200, { "Content-Type": "text/event-stream" });
				response.write("data: first\n\n");
				held = response; return;
			}
			request.resume();
			request.on("end", () => { response.setHeader("Content-Type", "application/json"); response.end(JSON.stringify({ path: request.url, method: request.method })); });
		});
		await new Promise<void>(resolve => upstream.listen(0, "127.0.0.1", resolve));
		let reads = 0;
		let now = 0;
		const activity: string[] = [];
		let directRoute = route;
		let tailnet: Tailnet = { direct: directRoute };
		const mobile = createMobileAccess({ app: new EventEmitter(), BrowserWindow: undefined, session: undefined, appearance: () => "#141414", nativeControl: undefined, updateControl: undefined, openWebBrowser: undefined,
			origin: `http://127.0.0.1:${(upstream.address() as { port: number }).port}`, directory, desktopSecret: undefined, directPort: 0, now: () => now,
			readTailnet: async () => { reads++; return tailnet ? { direct: directRoute } : null; },
			onActivity: () => activity.push("phone") });
		const port = () => (mobile.directAddress() as { port: number }).port;
		const peer = (source: string, url: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}) => new Promise<{ status: number; body: string }>((resolve, reject) => {
			const socket = connect(port(), "127.0.0.1");
			socket.write(`PROXY TCP4 ${source} 100.64.1.1 51000 ${port()}\r\n`);
			const request = httpRequest({ createConnection: () => socket, path: url, method: options.method ?? "GET", headers: { host: directHost, connection: "close", ...options.headers } }, response => {
				let text = ""; response.setEncoding("utf8"); response.on("data", chunk => text += chunk); response.on("end", () => resolve({ status: response.statusCode!, body: text }));
			});
			request.on("error", reject); request.end(options.body);
		});
		const raw = (source: string) => new Promise<string>((resolve, reject) => {
			const socket = connect(port(), "127.0.0.1", () => socket.write(`PROXY TCP4 ${source} 100.64.1.1 51000 ${port()}\r\nGET /api/settings HTTP/1.1\r\nHost: ${directHost}\r\nConnection: close\r\n\r\n`));
			let reply = ""; socket.setEncoding("utf8"); socket.on("data", chunk => reply += chunk); socket.on("close", () => resolve(reply)); socket.on("error", reject);
		});
		/** Sockets close just after their response; wait for the gateway to notice. */
		const settle = async () => { for (let i = 0; i < 100 && mobile.polling(); i++) await new Promise(r => setTimeout(r, 5)); };
		try {
			await mobile.setEnabled(true);
			const directLink = mobile.status().directUrl;
			assert.equal(mobile.polling(), true, "an active app keeps the existing 15 s check");

			mobile.setIdle(true);
			await settle();
			assert.equal(mobile.polling(), false, "idle with no phone connected: periodic Tailscale check paused");
			const before = reads;

			// Long idle: the last check is stale, so the first phone request re-checks first.
			now += 10 * MINUTE;
			const page = await peer(owner, "/", { headers: { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" } });
			assert.equal(page.status, 200);
			assert.equal(reads, before + 1, "one on-demand trust check, then served");
			assert.deepEqual(activity, ["phone"], "opening the link counts as phone activity");
			assert.equal(mobile.status().directUrl, directLink, "the saved phone link is unchanged");
			assert.equal(mobile.status().enabled, true, "no re-pairing: Mobile Access stays enabled");

			// Fresh result: the next requests are served without another check.
			const write = await peer(owner, "/api/settings", { method: "POST", headers: { origin: directOrigin, "Content-Type": "application/json" }, body: "{}" });
			assert.equal(write.status, 200);
			assert.equal(reads, before + 1);

			// Routine polling and status reads are not activity; explicit input is.
			await peer(owner, "/api/mobile-access");
			await peer(owner, "/api/mobile-host", { method: "POST", headers: { origin: directOrigin, "Content-Type": "application/json" }, body: JSON.stringify({ kind: "update", op: "status" }) }).catch(() => undefined);
			assert.deepEqual(activity, ["phone"]);
			const beacon = await peer(owner, "/api/mobile-host", { method: "POST", headers: { origin: directOrigin, "Content-Type": "application/json" }, body: JSON.stringify({ kind: "activity" }) });
			assert.equal(beacon.status, 200);
			assert.deepEqual(activity, ["phone", "phone"]);

			// Trust checks still apply through idle: a stranger never reaches HTTP.
			await assert.rejects(peer("100.64.1.3", "/api/settings"), "another account's device is dropped before HTTP");
			now += 10 * MINUTE;
			directRoute = { ...route, owners: new Set<string>() };
			assert.equal(await raw(owner), "", "a device removed while idle is refused by the on-demand check");
			directRoute = route;
			now += 10 * MINUTE;
			assert.match(await raw(owner), /^HTTP\/1\.1 200/);
			await settle();
			assert.equal(mobile.polling(), false, "idle again once the phone's sockets close");
		} finally {
			held?.end();
			mobile.close(); upstream.closeAllConnections(); await new Promise<void>(resolve => upstream.close(() => resolve()));
		}
	});

	it("an open phone stream keeps flowing through idle and keeps the trust check running", async () => {
		const directory = fs.mkdtempSync(path.join(scratch, "mobile-stream-"));
		let held: ServerResponse | undefined;
		const upstream = createServer((_request, response) => {
			response.writeHead(200, { "Content-Type": "text/event-stream" });
			response.write("data: first\n\n");
			held = response;
		});
		await new Promise<void>(resolve => upstream.listen(0, "127.0.0.1", resolve));
		const mobile = createMobileAccess({ app: new EventEmitter(), BrowserWindow: undefined, session: undefined, appearance: () => "#141414", nativeControl: undefined, updateControl: undefined, openWebBrowser: undefined,
			origin: `http://127.0.0.1:${(upstream.address() as { port: number }).port}`, directory, desktopSecret: undefined, directPort: 0, readTailnet: async () => ({ direct: route }) });
		const port = () => (mobile.directAddress() as { port: number }).port;
		try {
			await mobile.setEnabled(true);
			const received = await new Promise<string>((resolve, reject) => {
				const socket = connect(port(), "127.0.0.1");
				socket.write(`PROXY TCP4 ${owner} 100.64.1.1 51000 ${port()}\r\n`);
				const request = httpRequest({ createConnection: () => socket, path: "/api/chats/c1/stream", headers: { host: directHost } }, response => {
					let text = ""; response.setEncoding("utf8");
					response.on("data", chunk => {
						text += chunk;
						if (text === "data: first\n\n") {
							// The app goes idle mid-stream: nothing is cut, the check stays on.
							mobile.setIdle(true);
							assert.equal(mobile.polling(), true, "an open phone connection keeps the periodic check");
							held!.write("data: second\n\n");
							held!.end("data: done\n\n");
						}
					});
					response.on("end", () => resolve(text));
				});
				request.on("error", reject); request.end();
			});
			assert.equal(received, "data: first\n\ndata: second\n\ndata: done\n\n");
		} finally {
			mobile.close(); upstream.closeAllConnections(); await new Promise<void>(resolve => upstream.close(() => resolve()));
		}
	});

	it("disabling Mobile Access while idle still closes access (existing behavior)", async () => {
		const directory = fs.mkdtempSync(path.join(scratch, "mobile-disable-"));
		const upstream = createServer((_request, response) => response.end("{}"));
		await new Promise<void>(resolve => upstream.listen(0, "127.0.0.1", resolve));
		const mobile = createMobileAccess({ app: new EventEmitter(), BrowserWindow: undefined, session: undefined, appearance: () => "#141414", nativeControl: undefined, updateControl: undefined, openWebBrowser: undefined,
			origin: `http://127.0.0.1:${(upstream.address() as { port: number }).port}`, directory, desktopSecret: undefined, directPort: 0, readTailnet: async () => ({ direct: route }) });
		try {
			await mobile.setEnabled(true);
			mobile.setIdle(true);
			await mobile.setEnabled(false);
			assert.equal(mobile.directAddress(), undefined);
			assert.equal(mobile.polling(), false);
			mobile.setIdle(false);
			assert.equal(mobile.polling(), false, "waking never re-enables a disabled gateway");
			await mobile.setEnabled(true);
			assert.equal(mobile.polling(), true);
		} finally {
			mobile.close(); upstream.closeAllConnections(); await new Promise<void>(resolve => upstream.close(() => resolve()));
		}
	});
});
