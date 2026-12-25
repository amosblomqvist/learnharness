import assert from "node:assert/strict";
import { it } from "node:test";
import { notifyReply } from "../components/reply-notifications.tsx";
import type { ServerEvents } from "../src/core/events.ts";

const reply = { chatId: "chat_123", outcome: "completed" } as const;
const lockName = "lh-reply-notification:chat_123";

function tabs() {
	const held = new Set<string>();
	let release!: () => void;
	const hold = new Promise<void>(resolve => { release = resolve; });
	const shown: ServerEvents["turn-settled"][] = [];
	const deps: Parameters<typeof notifyReply>[1] = {
		hasFocus: () => false,
		isEnabled: async () => true,
		wait: ms => ms === 5000 ? hold : Promise.resolve(),
		async withAvailableLock(name, run) {
			assert.equal(name, lockName);
			if (held.has(name)) return;
			held.add(name);
			try { await run(); } finally { held.delete(name); }
		},
		show: (chatId, outcome) => { shown.push({ chatId, outcome }); },
	};
	return { deps, held, release, shown };
}

it("skips notification work with no reply outcome, after stopping, or without a lock API", async () => {
	const { deps } = tabs();
	const hasFocus = () => assert.fail("skipped events should not inspect focus or fetch settings");
	await notifyReply({ chatId: reply.chatId }, { ...deps, hasFocus });
	await notifyReply({ ...reply, outcome: "stopped" }, { ...deps, hasFocus });
	await notifyReply(reply, { ...deps, hasFocus, withAvailableLock: undefined });
});

it("returns before claiming a lock when notifications are off or settings fail to load", async () => {
	const { deps } = tabs();
	const wait = () => assert.fail("disabled notifications should not wait or acquire a lock");
	await notifyReply(reply, { ...deps, wait, isEnabled: async () => false });
	await notifyReply(reply, { ...deps, wait, isEnabled: async () => { throw new Error("offline"); } });
});

it("a tab that gains focus during the 500 ms wait skips notification", async () => {
	const { deps, shown } = tabs();
	let focused = false;
	await notifyReply(reply, {
		...deps,
		hasFocus: () => focused,
		wait: async ms => { assert.equal(ms, 500); focused = true; },
	});
	assert.deepEqual(shown, []);
});

it("a focused tab holds the lock without fetching and silences a background tab", async () => {
	const { deps, held, release, shown } = tabs();
	const foreground = notifyReply(reply, {
		...deps,
		hasFocus: () => true,
		isEnabled: () => assert.fail("focused tabs claim immediately"),
	});
	try {
		assert.equal(held.has(lockName), true);
		await notifyReply(reply, deps);
		assert.deepEqual(shown, []);
	} finally { release(); }
	await foreground;
});

it("only one of two background tabs shows a notification for a failed reply", async () => {
	const { deps, held, release, shown } = tabs();
	const failed = { ...reply, outcome: "failed" } as const;
	const first = notifyReply(failed, deps);
	let second: Promise<void> | undefined;
	try {
		await new Promise<void>(resolve => {
			second = notifyReply(failed, { ...deps, wait: async ms => { assert.equal(ms, 500); resolve(); } });
		});
		assert.equal(held.has(lockName), true);
		assert.deepEqual(shown, [failed]);
	} finally { release(); }
	await Promise.all([first, second]);
	assert.deepEqual(shown, [failed]);
});
