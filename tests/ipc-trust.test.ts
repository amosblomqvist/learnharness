/** Every renderer IPC channel goes through createTrustedIpc: the sender
 * must be a registered app window's main frame at the app origin. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, it } from "node:test";

const { createTrustedIpc } = createRequire(import.meta.url)("../electron/ipc-trust.cjs");
const origin = "http://127.0.0.1:1234";

type Listener = (event: unknown, ...args: unknown[]) => unknown;

function fixture() {
	const win = {};
	const mainFrame = { url: `${origin}/chat` };
	const event = { sender: { mainFrame }, senderFrame: mainFrame as { url: string } };
	const handles = new Map<string, Listener>();
	const listeners = new Map<string, Listener>();
	const logged: string[] = [];
	const trustedAppWindows = new Set<unknown>([win]);
	const ipc = createTrustedIpc({
		ipcMain: {
			handle: (channel: string, fn: Listener) => handles.set(channel, fn),
			on: (channel: string, fn: Listener) => listeners.set(channel, fn),
		},
		BrowserWindow: { fromWebContents: (sender: unknown) => sender === event.sender ? win : null },
		trustedAppWindows, origin, log: (line: string) => logged.push(line),
	});
	return { event, mainFrame, handles, listeners, logged, trustedAppWindows, ipc };
}

const untrusted = {
	"unregistered window": (f: ReturnType<typeof fixture>) => f.trustedAppWindows.clear(),
	"foreign origin": (f: ReturnType<typeof fixture>) => { f.mainFrame.url = "http://127.0.0.1:5678/"; },
	"malformed origin": (f: ReturnType<typeof fixture>) => { f.mainFrame.url = "not-a-url"; },
	"subframe": (f: ReturnType<typeof fixture>) => { f.event.senderFrame = { ...f.mainFrame }; },
};

describe("trusted IPC registration", () => {
	it("a trusted sender reaches the handler with its arguments", async () => {
		const f = fixture();
		f.ipc.handle("lh:test", (_event: unknown, a: unknown, b: unknown) => [a, b]);
		assert.deepEqual(await f.handles.get("lh:test")!(f.event, 1, 2), [1, 2]);
		let received: unknown;
		f.ipc.on("lh:test-on", (_event: unknown, value: unknown) => { received = value; });
		f.listeners.get("lh:test-on")!(f.event, "x");
		assert.equal(received, "x");
	});

	for (const [kind, apply] of Object.entries(untrusted)) {
		it(`handle rejects ${kind} without running the handler`, () => {
			const f = fixture();
			let ran = false;
			f.ipc.handle("lh:test", () => { ran = true; });
			apply(f);
			assert.throws(() => f.handles.get("lh:test")!(f.event), /Untrusted desktop request/);
			assert.equal(ran, false);
		});

		it(`on drops and logs ${kind} without running the handler`, () => {
			const f = fixture();
			let ran = false;
			f.ipc.on("lh:test-on", () => { ran = true; });
			apply(f);
			f.listeners.get("lh:test-on")!(f.event);
			assert.equal(ran, false);
			assert.deepEqual(f.logged, ["ipc: dropped lh:test-on from an untrusted sender"]);
		});
	}

	it("onUntrusted replaces the throw with its value", () => {
		const f = fixture();
		f.ipc.handle("lh:test", () => "ran", { onUntrusted: () => ({ error: "Untrusted desktop request." }) });
		f.trustedAppWindows.clear();
		assert.deepEqual(f.handles.get("lh:test")!(f.event), { error: "Untrusted desktop request." });
	});

	it("no electron module except ipc-trust.cjs registers on ipcMain directly", () => {
		const dir = new URL("../electron/", import.meta.url);
		for (const name of readdirSync(dir).filter((file) => file.endsWith(".cjs") && file !== "ipc-trust.cjs")) {
			const source = readFileSync(new URL(name, dir), "utf8");
			assert.doesNotMatch(source, /\bipcMain\s*\.\s*(handle|handleOnce|on|once|addListener|prependListener)\s*\(/, name);
		}
	});
});
