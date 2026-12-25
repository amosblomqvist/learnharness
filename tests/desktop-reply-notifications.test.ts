import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { it } from "node:test";
import { registerReplyNotifications } from "../electron/reply-notifications.cjs";

const origin = "http://127.0.0.1:3000";
const chat = "chat_123";

class TestWindow {
	destroyed = false;
	minimized = true;
	calls: unknown[][] = [];
	webContents = {
		window: this,
		mainFrame: { url: `${origin}/` },
		send: (channel: string, id: string) => { this.calls.push([channel, id]); },
	};
	isDestroyed() { return this.destroyed; }
	isMinimized() { return this.minimized; }
	restore() { this.calls.push(["restore"]); this.minimized = false; }
	show() { this.calls.push(["show"]); }
	focus() { this.calls.push(["focus"]); }
}

type Sender = { sender: TestWindow["webContents"]; senderFrame: { url: string } };

function fixture(supported = true) {
	const notifications: TestNotification[] = [];
	const reopened: string[] = [];
	const logs: string[] = [];
	const win = new TestWindow();
	const windows = new Set([win]);
	class TestNotification extends EventEmitter {
		shown = false;
		closed = false;
		constructor(readonly options: { title: string; body: string }) { super(); notifications.push(this); }
		static isSupported() { return supported; }
		show() { this.shown = true; }
		close() { this.closed = true; }
	}
	let show!: (event: Sender, chatId: unknown, outcome: unknown) => void;
	registerReplyNotifications({
		ipcMain: { on: (channel: string, listener: typeof show) => {
			assert.equal(channel, "lh:reply-notification:show");
			show = listener;
		} },
		BrowserWindow: { fromWebContents: (contents: Sender["sender"]) => contents.window, getAllWindows: () => [...windows] },
		Notification: TestNotification,
		trustedAppWindows: windows,
		origin,
		reopenWindow: (url: string) => reopened.push(url),
		log: (line: string) => logs.push(line),
	});
	const event = { sender: win.webContents, senderFrame: win.webContents.mainFrame };
	return { show, event, win, windows, notifications, reopened, logs };
}

it("rejects untrusted windows, frames, and origins and invalid reply payloads", () => {
	const f = fixture();
	const outside = new TestWindow();
	f.show({ sender: outside.webContents, senderFrame: outside.webContents.mainFrame }, chat, "completed");
	f.show({ ...f.event, senderFrame: { ...f.event.senderFrame } }, chat, "completed");
	f.event.senderFrame.url = "http://localhost:3000/";
	f.show(f.event, chat, "completed");
	f.event.senderFrame.url = `${origin}/`;
	for (const id of [null, 42, "", "x".repeat(257), "\ud800"]) f.show(f.event, id, "completed");
	for (const outcome of [null, "stopped", "custom body"]) f.show(f.event, chat, outcome);
	assert.deepEqual(f.notifications, []);
});

it("shows fixed text, replaces a chat's notification, and ignores an old close when tracking the replacement", () => {
	const f = fixture();
	f.show(f.event, chat, "completed");
	f.show(f.event, chat, "failed");
	const [first, second] = f.notifications;
	assert.deepEqual(first?.options, { title: "LearnHarness", body: "Your reply is ready." });
	assert.deepEqual(second?.options, { title: "LearnHarness", body: "A reply couldn't be completed." });
	assert.ok(first?.shown && second?.shown);
	assert.equal(first.closed, true);
	first.emit("close");
	f.show(f.event, chat, "completed");
	assert.equal(second.closed, true, "the close of the first notification did not drop the second reference");
	f.notifications[2]!.emit("failed", {}, "OS unavailable");
	assert.deepEqual(f.logs, ["reply notification failed: OS unavailable"]);
	const unsupported = fixture(false);
	unsupported.show(unsupported.event, chat, "completed");
	assert.deepEqual(unsupported.notifications, []);
});

it("restores the sender on click and opens the session in another app window if the sender closed", () => {
	const f = fixture();
	const other = new TestWindow();
	f.windows.add(other);
	const expected = [["restore"], ["show"], ["focus"], ["lh:reply-notification:open", chat]];
	f.show(f.event, chat, "completed");
	f.notifications[0]!.emit("click");
	assert.deepEqual(f.win.calls, expected);
	assert.deepEqual(other.calls, []);
	f.show(f.event, chat, "completed");
	f.win.destroyed = true;
	f.windows.delete(f.win);
	f.notifications[1]!.emit("click");
	assert.deepEqual(other.calls, expected);
	assert.deepEqual(f.reopened, []);
});

it("reopens directly at the encoded session when the last window was closed", () => {
	const f = fixture();
	f.show(f.event, "chat/click?", "completed");
	f.win.destroyed = true;
	f.windows.delete(f.win);
	f.notifications[0]!.emit("click");
	assert.deepEqual(f.reopened, [`${origin}/chat/chat%2Fclick%3F`]);
});
