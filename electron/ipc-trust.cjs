"use strict";
const { trustedSender } = require("./chatgpt-ipc.cjs");

/** The only place main registers IPC handlers. Every channel first checks
 * that the sender is an app window's main frame at the app origin, so a
 * new handler cannot skip the check (tests/ipc-trust.test.ts enforces it). */
function createTrustedIpc({ ipcMain, BrowserWindow, trustedAppWindows, origin, log }) {
	const trusted = (event) =>
		trustedAppWindows.has(BrowserWindow.fromWebContents(event.sender)) && trustedSender(event, origin, BrowserWindow);
	return {
		/** `onUntrusted` replaces the default throw for channels whose callers expect a value. */
		handle(channel, fn, { onUntrusted } = {}) {
			ipcMain.handle(channel, (event, ...args) => {
				if (trusted(event)) return fn(event, ...args);
				if (onUntrusted) return onUntrusted();
				throw new Error("Untrusted desktop request.");
			});
		},
		/** An untrusted message is dropped and logged. A synchronous channel
		 * passes `onUntrusted` so the renderer still gets a reply. */
		on(channel, fn, { onUntrusted } = {}) {
			ipcMain.on(channel, (event, ...args) => {
				if (trusted(event)) return fn(event, ...args);
				log(`ipc: dropped ${channel} from an untrusted sender`);
				onUntrusted?.(event);
			});
		},
	};
}

module.exports = { createTrustedIpc };
