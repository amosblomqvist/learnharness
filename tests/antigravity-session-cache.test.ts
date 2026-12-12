import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import {
	antigravitySideSessionId,
	antigravityStateHash,
	consumeAntigravityCheckpoint,
	createAntigravitySessionRunDir,
	deleteAntigravityChatSession,
	forgetAllAntigravityCheckpoints,
	isAntigravityRunDirReferenced,
	readAntigravityCheckpoint,
	writeAntigravityCheckpoint,
	type AntigravityCheckpoint,
} from "../src/agent/antigravity/session-cache.ts";

function fixture(t: TestContext) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-agy-"));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const profile = path.join(root, "profile");
	const chat = "../../raw-chat-id";
	const runDir = createAntigravitySessionRunDir(profile, chat);
	const checkpoint: AntigravityCheckpoint = {
		schema: 1,
		acpSessionId: "synthetic-acp-session",
		configurationHash: antigravityStateHash({ systemPrompt: "private instructions" }),
		prefixHash: antigravityStateHash([{ role: "user", content: "private answer" }]),
		prefixLength: 1,
		runDir,
		contextWindow: 1_048_576,
	};
	return { root, profile, chat, checkpoint, file: path.join(path.dirname(runDir), "state.json") };
}

test("ACP checkpoints use hashed chat directories and persist metadata only", (t) => {
	const { profile, chat, checkpoint, file } = fixture(t);
	assert.match(path.basename(path.dirname(file)), /^[a-f0-9]{64}$/);
	assert.equal(path.dirname(path.dirname(file)), path.join(profile, "lh-sessions"));
	assert.equal(readAntigravityCheckpoint(profile, chat), null);
	writeAntigravityCheckpoint(profile, chat, checkpoint);
	assert.deepEqual(readAntigravityCheckpoint(profile, chat), checkpoint);
	const stored = fs.readFileSync(file, "utf8");
	assert.ok(!stored.includes(chat) && !stored.includes("private"));
	assert.equal(readAntigravityCheckpoint(profile, "another chat"), null);
	assert.ok(fs.existsSync(checkpoint.runDir));
});

test("a consumed checkpoint cannot be resumed while its dispatch is in flight", (t) => {
	const { profile, chat, checkpoint } = fixture(t);
	writeAntigravityCheckpoint(profile, chat, checkpoint);
	const updated = { ...checkpoint, prefixLength: 2 };
	writeAntigravityCheckpoint(profile, chat, updated);
	assert.equal(consumeAntigravityCheckpoint(profile, chat, checkpoint), false);
	assert.deepEqual(readAntigravityCheckpoint(profile, chat), updated);
	assert.equal(consumeAntigravityCheckpoint(profile, chat, updated), true);
	assert.equal(consumeAntigravityCheckpoint(profile, chat, updated), false);
	assert.equal(readAntigravityCheckpoint(profile, chat), null);
});

test("account invalidation removes only validated checkpoint pointers", (t) => {
	const { profile, chat, checkpoint } = fixture(t);
	writeAntigravityCheckpoint(profile, chat, checkpoint);
	const otherChat = "another chat";
	const otherRunDir = createAntigravitySessionRunDir(profile, otherChat);
	writeAntigravityCheckpoint(profile, otherChat, { ...checkpoint, runDir: otherRunDir });
	const unowned = path.join(profile, "lh-sessions", "unowned");
	fs.mkdirSync(unowned);
	const unownedFile = path.join(unowned, "state.json");
	fs.writeFileSync(unownedFile, "unrelated state");
	const corruptRunDir = createAntigravitySessionRunDir(profile, "corrupt chat");
	const corruptFile = path.join(path.dirname(corruptRunDir), "state.json");
	fs.writeFileSync(corruptFile, "invalid JSON");
	const rawConversation = path.join(profile, "raw-conversation.json");
	fs.writeFileSync(rawConversation, "synthetic conversation");
	forgetAllAntigravityCheckpoints(profile);
	forgetAllAntigravityCheckpoints(profile);
	assert.equal(readAntigravityCheckpoint(profile, chat), null);
	assert.equal(readAntigravityCheckpoint(profile, otherChat), null);
	assert.ok(fs.existsSync(checkpoint.runDir));
	assert.ok(fs.existsSync(otherRunDir));
	assert.equal(fs.readFileSync(unownedFile, "utf8"), "unrelated state");
	assert.equal(fs.readFileSync(corruptFile, "utf8"), "invalid JSON");
	assert.equal(fs.readFileSync(rawConversation, "utf8"), "synthetic conversation");
});

test("unavailable, malformed, or foreign workspaces cannot be used to resume ACP", (t) => {
	const { root, profile, chat, checkpoint, file } = fixture(t);
	const outside = path.join(root, "run-outside");
	fs.mkdirSync(path.join(outside, "cwd"), { recursive: true });
	fs.mkdirSync(path.join(outside, "tmp"));
	fs.writeFileSync(file, "{broken");
	assert.equal(readAntigravityCheckpoint(profile, chat), null);
	for (const invalid of [
		{ ...checkpoint, schema: 2 },
		{ ...checkpoint, prefixHash: "not a hash" },
		{ ...checkpoint, prefixLength: -1 },
		{ ...checkpoint, runDir: outside },
		{ ...checkpoint, contextWindow: 0 },
	]) {
		fs.writeFileSync(file, JSON.stringify(invalid));
		assert.equal(readAntigravityCheckpoint(profile, chat), null);
	}
	assert.throws(() => writeAntigravityCheckpoint(profile, chat, { ...checkpoint, runDir: outside }));
	const cwd = path.join(checkpoint.runDir, "cwd");
	fs.rmdirSync(cwd);
	fs.writeFileSync(file, JSON.stringify(checkpoint));
	assert.equal(readAntigravityCheckpoint(profile, chat), null);
});

test("ACP checkpoint workspace directories cannot be filesystem links", (t) => {
	const { root, profile, chat, checkpoint } = fixture(t);
	writeAntigravityCheckpoint(profile, chat, checkpoint);
	const cwd = path.join(checkpoint.runDir, "cwd");
	const outside = path.join(root, "outside");
	fs.mkdirSync(outside);
	fs.rmdirSync(cwd);
	try {
		fs.symlinkSync(outside, cwd, "junction");
	} catch (error) {
		if (!["EPERM", "EACCES", "ENOTSUP"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
		t.skip("filesystem link creation is unavailable");
		return;
	}
	assert.equal(readAntigravityCheckpoint(profile, chat), null);
});

test("antigravityStateHash canonicalizes object keys and ignores undefined properties", () => {
	assert.equal(
		antigravityStateHash({ b: 2, a: { d: 4, c: 3, ignored: undefined }, list: [1, undefined, { y: 2, x: 1 }] }),
		antigravityStateHash({ a: { c: 3, d: 4 }, b: 2, list: [1, null, { x: 1, y: 2 }] }),
	);
});

test("writeAntigravityCheckpoint removes an obsolete prior runDir while keeping an unchanged runDir", (t) => {
	const { profile, chat, checkpoint } = fixture(t);
	writeAntigravityCheckpoint(profile, chat, checkpoint);
	assert.equal(fs.existsSync(checkpoint.runDir), true);

	// Overwriting with the same runDir preserves it.
	writeAntigravityCheckpoint(profile, chat, { ...checkpoint, prefixLength: 2 });
	assert.equal(fs.existsSync(checkpoint.runDir), true);

	// Replacing with a new runDir reaps the old obsolete runDir.
	const nextRunDir = createAntigravitySessionRunDir(profile, chat);
	writeAntigravityCheckpoint(profile, chat, { ...checkpoint, acpSessionId: "next-session", runDir: nextRunDir });
	assert.equal(fs.existsSync(checkpoint.runDir), false);
	assert.equal(fs.existsSync(nextRunDir), true);
	assert.equal(readAntigravityCheckpoint(profile, chat)?.runDir, nextRunDir);
});

test("Windows checkpoints accept differing drive-letter or path casing", (t) => {
	if (process.platform !== "win32") {
		t.skip("Windows-only case-insensitive path test");
		return;
	}
	const { profile, chat, checkpoint, file } = fixture(t);
	const toggledRunDir =
		checkpoint.runDir[0] === checkpoint.runDir[0]!.toLowerCase()
			? checkpoint.runDir[0]!.toUpperCase() + checkpoint.runDir.slice(1)
			: checkpoint.runDir[0]!.toLowerCase() + checkpoint.runDir.slice(1);
	fs.writeFileSync(file, JSON.stringify({ ...checkpoint, runDir: toggledRunDir }));
	assert.equal(readAntigravityCheckpoint(profile, chat)?.runDir.toLowerCase(), path.resolve(checkpoint.runDir).toLowerCase());
	assert.equal(isAntigravityRunDirReferenced(profile, chat, toggledRunDir), true);
});

test("antigravitySideSessionId isolates side-thread checkpoints from main chat and other threads", (t) => {
	const { profile, chat, checkpoint } = fixture(t);
	const sideA = antigravitySideSessionId(chat, "thread-a");
	const sideB = antigravitySideSessionId(chat, "thread-b");
	assert.notEqual(sideA, chat);
	assert.notEqual(sideA, sideB);

	const runDirA = createAntigravitySessionRunDir(profile, sideA);
	const runDirB = createAntigravitySessionRunDir(profile, sideB);
	writeAntigravityCheckpoint(profile, chat, checkpoint);
	writeAntigravityCheckpoint(profile, sideA, { ...checkpoint, acpSessionId: "acp-side-a", runDir: runDirA });
	writeAntigravityCheckpoint(profile, sideB, { ...checkpoint, acpSessionId: "acp-side-b", runDir: runDirB });

	assert.equal(readAntigravityCheckpoint(profile, chat)?.acpSessionId, "synthetic-acp-session");
	assert.equal(readAntigravityCheckpoint(profile, sideA)?.acpSessionId, "acp-side-a");
	assert.equal(readAntigravityCheckpoint(profile, sideB)?.acpSessionId, "acp-side-b");

	// Deleting one side thread must not touch main chat or another side thread.
	deleteAntigravityChatSession(profile, sideA);
	assert.equal(readAntigravityCheckpoint(profile, sideA), null);
	assert.equal(fs.existsSync(runDirA), false);
	assert.equal(readAntigravityCheckpoint(profile, chat)?.acpSessionId, "synthetic-acp-session");
	assert.equal(readAntigravityCheckpoint(profile, sideB)?.acpSessionId, "acp-side-b");

	// Logout forgets both main and remaining side-thread checkpoints.
	forgetAllAntigravityCheckpoints(profile);
	assert.equal(readAntigravityCheckpoint(profile, chat), null);
	assert.equal(readAntigravityCheckpoint(profile, sideB), null);
});
