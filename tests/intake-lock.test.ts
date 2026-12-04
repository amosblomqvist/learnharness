/**
 * THE INTAKE LOCK (server side): teaching and practice stay closed while
 * memory is on, the model slots are saved and the whole memory is empty.
 * Pins when it holds, the lock state's resume pick, and the 403 every
 * teach/practice entry point answers (session creation, turns, side
 * questions, the question helper), with intake sessions and wake turns
 * passing. Runs under an isolated LH_DATA_DIR.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, afterEach, beforeEach, describe, it } from "node:test";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-intake-lock-"));
process.env.LH_DATA_DIR = TMP_DATA;
process.env.LH_AUTH_FILE = path.join(TMP_DATA, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");

import type { LhMessage } from "../src/core/native-messages.ts";
import type { MemoryCommitDetails } from "../src/core/memory.ts";
const { MEMORY_DIR, MEMORY_FILE, PATHS, SETTINGS_FILE } = await import("../config.ts");
const chatsRoute = await import("../app/api/chats/route.ts");
const lockRoute = await import("../app/api/memory/intake-lock/route.ts");
const sideChatsRoute = await import("../app/api/chats/[id]/side-chats/route.ts");
const questionAssistRoute = await import("../app/api/chats/[id]/question-assist/route.ts");
const { handleChatInput } = await import("../src/server/chat-handler.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { memoryStore } = await import("../src/store/memory.ts");
const { settingsStore } = await import("../src/store/settings.ts");
const { applyMemoryOps, emptyMemory, memoryLimits, INTAKE_REQUIRED_CODE } = await import("../src/core/memory.ts");
const { DEFAULT_PROJECT_ID: D } = await import("../src/core/contracts/projects.ts");
const { intakeLockState, intakeRequired } = await import("../src/server/memory.ts");

after(() => fs.rmSync(TMP_DATA, { recursive: true, force: true }));
afterEach(() => {
	fs.rmSync(MEMORY_DIR, { recursive: true, force: true });
	fs.rmSync(SETTINGS_FILE, { force: true });
	fs.rmSync(PATHS.chats, { recursive: true, force: true });
});

const NOW = "2026-12-01T00:00:00.000Z";
const READY = { strong: { model: { provider: "a", id: "s" } }, cheap: { model: { provider: "a", id: "c" } }, vision: { model: { provider: "a", id: "v" } } };
const ready = (memory?: { enabled?: boolean }) => settingsStore.writeSettings({ version: 1, models: READY, ...(memory ? { memory } : {}) });
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

function seedMemory() {
	const { state } = applyMemoryOps(emptyMemory(NOW), [
		{ op: "add_entry", topic: "profile", text: "Third-year EE undergraduate" },
	], { actor: "intake", projectId: D, limits: memoryLimits(), now: NOW, chatId: "chat_1" });
	memoryStore.write(state);
}

/** A memory_commit result as the intake agent's tool records it. */
function commitResult(ok: boolean): LhMessage {
	const details: MemoryCommitDetails = {
		ok,
		results: [ok ? { ok: true, op: "add_entry", summary: "Added an entry to Profile" } as never : { ok: false, op: "add_entry", error: "refused" } as never],
	};
	return {
		id: `m_${Math.random().toString(36).slice(2)}`, role: "toolResult", toolCallId: "call_1", toolName: "memory_commit",
		content: [{ type: "text", text: "1 of 1 operation(s) applied." }], details: details as never, isError: false, timestamp: Date.now(),
	} as LhMessage;
}

const createChat = (kind?: "practice" | "intake") =>
	chatsRoute.POST(new Request("http://localhost/api/chats", { method: "POST", body: JSON.stringify({ title: "t", ...(kind ? { kind } : {}) }) }));
const lockState = async () => (await lockRoute.GET()).json();

describe("when the lock holds", () => {
	it("only with models saved, memory on and the whole memory empty", () => {
		assert.equal(intakeRequired(), false, "no models yet: the setup flow comes first");
		ready();
		assert.equal(intakeRequired(), true);
		ready({ enabled: false });
		assert.equal(intakeRequired(), false, "memory off lifts the lock");
		ready();
		seedMemory();
		assert.equal(intakeRequired(), false, "memory has content");
		fs.rmSync(MEMORY_DIR, { recursive: true, force: true });
		assert.equal(intakeRequired(), true, "clearing memory brings the lock back");
	});

	it("an unreadable memory file never locks", () => {
		ready();
		fs.mkdirSync(MEMORY_DIR, { recursive: true });
		fs.writeFileSync(MEMORY_FILE, "{broken");
		assert.equal(intakeRequired(), false);
	});

	it("a stored intakeDismissed from the old invitation does not lift it", () => {
		settingsStore.writeSettings({ version: 1, models: READY, memory: { intakeDismissed: true } as never });
		assert.equal(intakeRequired(), true);
	});
});

describe("the lock state (GET /api/memory/intake-lock)", () => {
	it("unlocked carries no resume", async () => {
		assert.deepEqual(await lockState(), { locked: false, resumeChatId: null });
	});

	it("locked with no intake session: start a new one", async () => {
		ready();
		chatStore.createChat("a lesson");
		assert.deepEqual(await lockState(), { locked: true, resumeChatId: null });
	});

	it("offers the newest intake session while it never saved anything", async () => {
		ready();
		chatStore.createChat("old intake", "intake");
		await tick();
		const newest = chatStore.createChat("new intake", "intake");
		await tick();
		chatStore.createChat("a lesson after it");
		assert.deepEqual(intakeLockState(), { locked: true, resumeChatId: newest.id });
	});

	it("a refused commit is not a save", async () => {
		ready();
		const intake = chatStore.createChat("intake", "intake");
		chatStore.saveMessages(intake.id, [commitResult(false)]);
		assert.equal(intakeLockState().resumeChatId, intake.id);
	});

	it("no resume when the newest intake did save (its memory was cleared since)", async () => {
		ready();
		chatStore.createChat("older, abandoned", "intake");
		await tick();
		const finished = chatStore.createChat("finished", "intake");
		chatStore.saveMessages(finished.id, [commitResult(true)]);
		assert.deepEqual(intakeLockState(), { locked: true, resumeChatId: null });
	});
});

describe("the 403 on every teach/practice entry point", () => {
	beforeEach(() => ready());

	async function assertLocked(res: Response) {
		assert.equal(res.status, 403);
		assert.equal((await res.json()).code, INTAKE_REQUIRED_CODE);
	}

	it("POST /api/chats refuses teach and practice and creates nothing; an intake is created", async () => {
		await assertLocked(await createChat());
		await assertLocked(await createChat("practice"));
		assert.equal(chatStore.listChats().length, 0);
		const intake = await createChat("intake");
		assert.equal(intake.status, 200);
		assert.equal(chatStore.getChat((await intake.json()).id)?.kind, "intake");
	});

	it("POST /api/chats works again once memory has content", async () => {
		seedMemory();
		assert.equal((await createChat()).status, 200);
		assert.equal((await createChat("practice")).status, 200);
	});

	it("a learner turn in a teach or practice session is refused before anything is written", async () => {
		for (const kind of [undefined, "practice"] as const) {
			const chat = chatStore.createChat("existing", kind);
			await assertLocked(await handleChatInput(chat.id, { type: "text", text: "hello" }));
			assert.equal(chatStore.getChat(chat.id)?.messages.length, 0);
		}
	});

	it("an intake turn and a wake turn pass the lock (refused later, by the key gate)", async () => {
		const intake = chatStore.createChat("intake", "intake");
		assert.notEqual((await handleChatInput(intake.id, { type: "text", text: "hello" })).status, 403);
		const lesson = chatStore.createChat("lesson");
		assert.notEqual((await handleChatInput(lesson.id, { type: "steers", steers: [] })).status, 403);
	});

	it("side questions and the question helper are refused in teach and practice sessions only", async () => {
		const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
		const post = (url: string, body: unknown) => new Request(url, { method: "POST", body: JSON.stringify(body) });
		for (const kind of [undefined, "practice"] as const) {
			const chat = chatStore.createChat("existing", kind);
			await assertLocked(await sideChatsRoute.POST(post(`http://localhost/api/chats/${chat.id}/side-chats`, { text: "why?" }), ctx(chat.id)));
			await assertLocked(await questionAssistRoute.POST(post(`http://localhost/api/chats/${chat.id}/question-assist`, { op: "hint" }), ctx(chat.id)));
		}
		const intake = chatStore.createChat("intake", "intake");
		assert.notEqual((await sideChatsRoute.POST(post(`http://localhost/api/chats/${intake.id}/side-chats`, {}), ctx(intake.id))).status, 403);
		assert.notEqual((await questionAssistRoute.POST(post(`http://localhost/api/chats/${intake.id}/question-assist`, {}), ctx(intake.id))).status, 403);
	});
});
