"use strict";
/**
 * Which server this app shows: its own (default) or a remote LearnHarness
 * server that other devices share. The choice is one origin in
 * connection.json in the device profile; it never moves learning data.
 * Changing it relaunches the app, so every boot has exactly one mode.
 */
const fs = require("node:fs");
const path = require("node:path");
const { replaceWithOwnedTemp } = require("./owned-temp-file.cjs");
const { waitForDevServer } = require("./dev-server-readiness.cjs");

const connectionFile = (profile) => path.join(profile, "connection.json");

/** Accepts "host:port" or a full address; only a bare http(s) origin is kept. */
function serverOrigin(input) {
	const text = typeof input === "string" ? input.trim() : "";
	let url;
	try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`); }
	catch { throw new Error("Enter an address such as http://192.168.1.20:3000."); }
	if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("The address must start with http:// or https://.");
	if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error("Enter only the server address, without a path or sign-in details.");
	return url.origin;
}

/** Missing or unusable records mean the app's own server. */
function readServer(profile) {
	try { return serverOrigin(JSON.parse(fs.readFileSync(connectionFile(profile), "utf8")).server); }
	catch { return null; }
}

function saveServer(profile, origin) {
	if (origin === null) { fs.rmSync(connectionFile(profile), { force: true }); return; }
	const record = `${JSON.stringify({ version: 1, server: serverOrigin(origin) })}\n`;
	replaceWithOwnedTemp(connectionFile(profile), (fd) => fs.writeSync(fd, record));
}

/** The address form. Resolves true once a new address is saved. */
function askForServer({ BrowserWindow, profile, parent }) {
	return new Promise((resolve) => {
		const win = new BrowserWindow({
			width: 440, height: 220, resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
			title: "Connect to Server", show: false, ...(parent ? { parent, modal: true } : {}),
			webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, preload: path.join(__dirname, "connect-preload.cjs") },
		});
		let saved = false;
		// Scoped to this window: the app page can never reach these channels.
		win.webContents.ipc.handle("lh:connection:current", () => readServer(profile) ?? "");
		win.webContents.ipc.handle("lh:connection:save", (_event, input) => {
			try { saveServer(profile, serverOrigin(input)); }
			catch (error) { return error.message; }
			saved = true;
			setImmediate(() => win.close());
			return "";
		});
		win.webContents.ipc.on("lh:connection:cancel", () => win.close());
		win.webContents.on("will-navigate", (event) => event.preventDefault());
		win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
		win.once("ready-to-show", () => win.show());
		win.once("closed", () => resolve(saved));
		void win.loadFile(path.join(__dirname, "connect.html"));
	});
}

/** Retry until the server answers. Never falls back to local data on its own.
 * Resolves "ready", "changed" (relaunch) or "quit". */
async function reachServer(url, { dialog, signal, askServer, parent, wait = waitForDevServer, timeoutMs = 8000 }) {
	for (;;) {
		try { await wait(url, { signal, timeoutMs }); return signal?.aborted ? "quit" : "ready"; }
		catch { if (signal?.aborted) return "quit"; }
		const options = {
			type: "warning", message: "Can't reach the LearnHarness server",
			detail: `${url}\n\nCheck that the server is running and that this Mac is connected to its network.`,
			buttons: ["Retry", "Change Server…", "Quit"], defaultId: 0, cancelId: 2,
		};
		const { response } = await (parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options));
		if (signal?.aborted || response === 2) return "quit";
		if (response === 1 && await askServer()) return "changed";
	}
}

module.exports = { serverOrigin, readServer, saveServer, askForServer, reachServer };
