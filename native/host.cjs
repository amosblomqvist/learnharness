"use strict";
/**
 * LearnHarness native macOS shell — the Node host.
 *
 * The Cocoa app (native/macos/main.m) owns the window, menus, dialogs and
 * WKWebView. It cannot run JavaScript modules, so it starts the app's one Bun
 * executable (Contents/MacOS/lh-server, built from native/bun/main.mjs), which
 * runs this file. This host does the Node-side half of electron/main.cjs and
 * reuses the same pure-Node modules, unchanged:
 *
 *   - the server child: the same executable again with LH_NATIVE_ROLE=server,
 *     the same env as Electron's server.mjs child and inherited IPC (ChatGPT
 *     and subscription credential leases ride that channel);
 *   - the app origin (front.cjs): SPA from disk at once, /api forwarded;
 *   - ChatGPT and subscription sign-in controllers;
 *   - startup messages (startup-messages.cjs) fed by native window events;
 *   - the saved appearance, read before the window opens.
 *
 * Link to the Cocoa app: one Unix socket on fd 3, newline-delimited JSON in
 * both directions. stdout/stderr go to the log file the app opened for us.
 * When the socket closes (the app quit or crashed), the host stops the server
 * and exits, so no child outlives the app.
 *
 * Desktop API capability: Electron adds the x-learnharness-desktop header per
 * request in the browser process. WKWebView has no such hook. The app sets a
 * per-launch HttpOnly, SameSite=Strict cookie for the app origin only, and the
 * front proxy here swaps a valid cookie for the server's secret header. A page
 * in another browser has no cookie, so the server refuses it as before.
 */
const { randomBytes, timingSafeEqual } = require("node:crypto");
const { spawn } = require("node:child_process");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");

// The pure-Node shell modules from electron/, bundled into the executable
// (literal paths, so the bundler follows them; nothing named Electron ships).
const { createChatGPT, fileStore } = require("../electron/chatgpt.cjs");
const { attachChatGPTChild, chatGPTControl } = require("../electron/chatgpt-ipc.cjs");
const { createSubscriptions } = require("../electron/subscriptions.cjs");
const { attachSubscriptionChild, subscriptionControl } = require("../electron/subscription-ipc.cjs");
const { startFront } = require("../electron/front.cjs");
const { readAppearance, chromeColors, serverDataDir } = require("../electron/appearance-chrome.cjs");
const { openWebSubscriptionBrowser } = require("../electron/web-subscription-browser.cjs");
const { dismissalStore, startMessages } = require("../electron/startup-messages.cjs");

/** electron/subscriptions.cjs loadSubscriptionSDK resolves pi-ai in the
 *  server payload's node_modules. The executable has pi-ai bundled. */
async function loadSubscriptionSDK() {
	const [sdk, copilot, xai] = await Promise.all([
		import("@earendil-works/pi-ai"),
		import("@earendil-works/pi-ai/providers/github-copilot"),
		import("@earendil-works/pi-ai/providers/xai"),
	]);
	return { ...sdk, ...copilot, ...xai };
}

const USER_DATA = process.env.LH_NATIVE_USER_DATA;
const SERVER_DIR = process.env.LH_NATIVE_SERVER_DIR;
const DEV_URL = process.env.LH_DEV_URL || null;
// Not Electron's 43127: the origin keys localStorage and caches, and the
// Electron app may be running on this Mac at the same time.
const FRONT_PORT = Number(process.env.LH_NATIVE_FRONT_PORT) || 43128;
const COOKIE = "lh_desktop";
if (!USER_DATA || (!DEV_URL && !SERVER_DIR)) {
	console.error("host: LH_NATIVE_USER_DATA and LH_NATIVE_SERVER_DIR are required");
	process.exit(2);
}
const AUTH_FILE = path.join(USER_DATA, "auth.json");
const DATA_DIR = path.join(USER_DATA, "data");

function log(line) {
	try {
		console.log(`[lh-host ${new Date().toISOString()}] ${line}`);
	} catch {
		/* log fd gone */
	}
}
process.on("uncaughtException", (err) => log(`uncaught: ${err?.stack ?? err}`));
process.on("unhandledRejection", (err) => log(`unhandled: ${err?.stack ?? err}`));

// ─── Link to the Cocoa app (fd 3) ────────────────────────────────────────────
// A read stream and blocking writes on the inherited socket: Bun's net.Socket
// cannot adopt an fd (it reports "Socket is closed"); this works in Bun and Node.
const LINK_FD = 3;
const link = fs.createReadStream(null, { fd: LINK_FD, encoding: "utf8", autoClose: false });
let linkOpen = true;
function send(message) {
	if (!linkOpen) return;
	const bytes = Buffer.from(`${JSON.stringify(message)}\n`);
	let offset = 0,
		waits = 0;
	while (offset < bytes.length) {
		try {
			offset += fs.writeSync(LINK_FD, bytes, offset);
		} catch (err) {
			// The app reads continuously; a full socket buffer drains in milliseconds.
			if (err?.code === "EAGAIN" && waits++ < 400) {
				Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
				continue;
			}
			log(`link write failed: ${err?.message ?? err}`);
			return;
		}
	}
}
let buffered = "";
link.on("data", (chunk) => {
	buffered += chunk;
	let newline;
	while ((newline = buffered.indexOf("\n")) >= 0) {
		const line = buffered.slice(0, newline);
		buffered = buffered.slice(newline + 1);
		if (!line) continue;
		let message;
		try {
			message = JSON.parse(line);
		} catch {
			log("link: bad JSON line dropped");
			continue;
		}
		void onAppMessage(message);
	}
});
const shutdown = (why) => {
	log(`shutting down (${why})`);
	linkOpen = false;
	killServer();
	setTimeout(() => process.exit(0), 200).unref();
};
link.on("end", () => shutdown("app closed the link"));
link.on("error", (err) => shutdown(`link error: ${err?.message ?? err}`));

// ─── The server child (same contract as electron/main.cjs spawnServer) ───────
let serverProcess = null;
let chatgpt = null;
let chatgptChild = null;
let subscriptions = null;
let subscriptionChild = null;
const desktopAPISecret = DEV_URL ? null : randomBytes(32).toString("hex");
const cookieToken = DEV_URL ? null : randomBytes(32).toString("hex");

const broadcast = (channel) => send({ op: "emit", channel });
const openSignIn = async (target) => {
	send({ op: "open", kind: "signin", url: String(target) });
};

function spawnServer() {
	const child = spawn(process.execPath, [], {
		cwd: SERVER_DIR,
		env: {
			...process.env,
			LH_NATIVE_ROLE: "server",
			LH_APP_ROOT: SERVER_DIR,
			NODE_ENV: "production",
			PORT: "0",
			LH_HOST: "127.0.0.1",
			LH_DATA_DIR: DATA_DIR,
			LH_AUTH_FILE: AUTH_FILE,
			LH_DESKTOP_SERVER: "1",
			LH_DESKTOP_API_SECRET: desktopAPISecret,
		},
		stdio: ["ignore", "pipe", "pipe", "ipc"],
	});
	serverProcess = child;
	const port = Promise.withResolvers();
	port.promise.catch(() => {});
	child.on("message", (message) => {
		if (message?.channel === "lh:server" && message.op === "listening") port.resolve(message.port);
	});
	child.once("error", (err) => {
		log(`server spawn failed: ${err?.message ?? err}`);
		port.reject(err);
	});
	chatgptChild = attachChatGPTChild(child, chatgpt);
	subscriptions = createSubscriptions({
		directory: USER_DATA,
		loadSDK: loadSubscriptionSDK,
		openExternal: openSignIn,
		onChange: (snapshot) => {
			subscriptionChild?.send(snapshot);
			broadcast("lh:subscriptions:changed");
		},
	});
	subscriptionChild = attachSubscriptionChild(child, subscriptions);
	const fwd = (buf) =>
		buf
			.toString()
			.trimEnd()
			.split("\n")
			.forEach((l) => l && log(`server: ${l}`));
	child.stdout.on("data", fwd);
	child.stderr.on("data", fwd);
	child.on("exit", (code, signal) => {
		port.reject(new Error("server exited before it listened"));
		log(`server exited (code=${code} signal=${signal})`);
		serverProcess = null;
		chatgptChild?.dispose();
		chatgptChild = null;
		subscriptionChild?.dispose();
		subscriptionChild = null;
		chatgpt?.close();
		subscriptions?.close();
		send({ op: "server-exit", code, signal });
	});
	return { child, port: port.promise };
}

function killServer() {
	chatgpt?.close();
	subscriptions?.close();
	if (!serverProcess) return;
	const child = serverProcess;
	serverProcess = null;
	child.kill("SIGTERM");
	setTimeout(() => {
		try {
			child.kill("SIGKILL");
		} catch {
			/* gone */
		}
	}, 3000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGHUP", () => shutdown("SIGHUP"));
process.on("exit", killServer);

/** The cookie → header swap. Any header the page sent itself is dropped first. */
function cookieValue(header, name) {
	for (const part of String(header ?? "").split(";")) {
		const eq = part.indexOf("=");
		if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
	}
	return null;
}
function apiHeaders(headers) {
	const out = {};
	for (const [name, value] of Object.entries(headers)) if (name.toLowerCase() !== "x-learnharness-desktop") out[name] = value;
	const supplied = cookieValue(out.cookie, COOKIE);
	const site = out["sec-fetch-site"];
	if (supplied && cookieToken && (site === undefined || site === "same-origin")) {
		const a = Buffer.from(supplied),
			b = Buffer.from(cookieToken);
		if (a.length === b.length && timingSafeEqual(a, b)) out["x-learnharness-desktop"] = desktopAPISecret;
	}
	if (out.cookie) {
		const rest = String(out.cookie)
			.split(";")
			.filter((p) => p.split("=")[0].trim() !== COOKIE)
			.join(";")
			.trim();
		if (rest) out.cookie = rest;
		else delete out.cookie;
	}
	return out;
}

// ─── Startup messages: a window facade fed by native events ──────────────────
// startup-messages.cjs listens to Electron BrowserWindow/webContents events.
// The app forwards the same observations for its first window.
function nativeWindowFacade() {
	const win = new EventEmitter();
	const webContents = new EventEmitter();
	let focused = false,
		destroyed = false;
	win.webContents = webContents;
	win.isFocused = () => focused;
	win.isDestroyed = () => destroyed;
	win.feed = (event) => {
		switch (event.ev) {
			case "ready-to-show":
				win.emit("ready-to-show");
				break;
			case "focus":
				focused = true;
				win.emit("focus");
				break;
			case "blur":
				focused = false;
				win.emit("blur");
				break;
			case "closed":
				destroyed = true;
				focused = false;
				win.emit("closed");
				break;
			case "key":
				webContents.emit("before-input-event", {}, { type: "keyDown" });
				break;
			case "mouse":
				webContents.emit("before-mouse-event", {}, { type: "mouseDown" });
				break;
			case "navigate":
				webContents.emit("did-start-navigation", { isMainFrame: true, url: event.url, isSameDocument: !!event.sameDocument });
				break;
		}
	};
	return win;
}
let firstWindow = null;
let messages = null;

// ─── Updates: not wired in the native shell (see native/README.md) ──────────
const updateState = { status: "disabled", version: null, revision: 1 };

// ─── Requests from the app ───────────────────────────────────────────────────
async function invoke(channel, arg) {
	switch (channel) {
		case "chatgpt":
			if (!chatgpt || !serverProcess?.connected)
				return {
					available: false,
					pending: false,
					activeId: null,
					accounts: [],
					error:
						"ChatGPT sign-in requires the desktop app's private server connection. Browser-only and externally launched development servers keep API-key connections.",
				};
			return chatGPTControl(arg, chatgpt);
		case "subscriptions":
			if (!subscriptions || !serverProcess?.connected) {
				if (arg?.op === "status") return [];
				throw new Error("Subscription sign-in requires the desktop app's private server connection.");
			}
			return subscriptionControl(arg, subscriptions);
		case "web-browser":
			if (!DEV_URL) throw new Error("Untrusted development request.");
			await openWebSubscriptionBrowser(arg, new URL(DEV_URL).origin, { openExternal: openSignIn });
			return null;
		case "startup-take":
			return messages ? messages.take() : null;
		case "startup-dismiss":
			return !!messages && messages.dismiss(arg);
		case "update-get":
			return updateState;
		case "update-check":
			return null;
		default:
			throw new Error(`Unknown desktop request: ${String(channel).slice(0, 40)}`);
	}
}

async function onAppMessage(message) {
	switch (message.op) {
		case "invoke": {
			try {
				const value = await invoke(message.channel, message.arg);
				send({ op: "reply", id: message.id, ok: true, value: value === undefined ? null : value });
			} catch (err) {
				send({ op: "reply", id: message.id, ok: false, error: String(err?.message ?? err) });
			}
			break;
		}
		case "win":
			firstWindow?.feed(message);
			break;
		case "windows":
			if (message.state === "all-closed") {
				chatgpt?.pause();
				subscriptions?.pause();
			} else if (message.state === "reopened") {
				chatgpt?.resume();
				subscriptions?.resume();
			}
			break;
		case "quit":
			shutdown("app quit");
			break;
	}
}

// ─── Boot ────────────────────────────────────────────────────────────────────
async function main() {
	fs.mkdirSync(USER_DATA, { recursive: true });
	const appearance = readAppearance(
		serverDataDir({ devUrl: DEV_URL, env: process.env, packagedDataDir: DATA_DIR, repoRoot: SERVER_DIR ?? process.cwd() }),
	);
	const colors = chromeColors(appearance);
	let url = DEV_URL;
	if (!DEV_URL) {
		chatgpt = createChatGPT({
			store: fileStore(path.join(USER_DATA, "chatgpt-credentials.json")),
			openExternal: openSignIn,
			onChange: (value) => {
				chatgptChild?.send(value);
				broadcast("lh:chatgpt:changed");
			},
		});
		log(`starting server: ${process.execPath} (LH_NATIVE_ROLE=server, ${SERVER_DIR})`);
		log(`data dir: ${DATA_DIR}${fs.existsSync(AUTH_FILE) ? " · auth.json: present" : " · auth.json: ABSENT (no BYOK keys yet)"}`);
		const serverPortReady = spawnServer().port;
		process.env.LH_DATA_DIR = DATA_DIR;
		process.env.LH_APP_ROOT = SERVER_DIR;
		const serveSpa = import("../src/http/shell.ts").then((shell) => shell.serveSpa);
		serveSpa.catch(() => {});
		const front = await startFront({ serveSpa, serverPort: serverPortReady, log, port: FRONT_PORT, apiHeaders });
		url = `http://127.0.0.1:${front.address().port}`;
		serverPortReady.then(
			(port) => {
				log(`server up: ${url} (server port ${port})`);
				send({ op: "server-ready" });
			},
			() => {},
		);
		firstWindow = nativeWindowFacade();
		messages = startMessages(firstWindow, dismissalStore(USER_DATA));
	}
	send({
		op: "ready",
		url,
		dev: !!DEV_URL,
		cookie: cookieToken ? { name: COOKIE, value: cookieToken } : null,
		appearance: { mode: appearance.mode, color: colors.color },
	});
	log(`window url: ${url}`);
}
main().catch((err) => {
	log(`boot failed: ${err?.stack ?? err}`);
	send({ op: "fatal", error: String(err?.message ?? err) });
	setTimeout(() => process.exit(1), 100);
});
