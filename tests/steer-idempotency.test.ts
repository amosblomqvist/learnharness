/**
 * Repeated client steer ids are idempotent: a live handoff is delivered once
 * per id, and an id already in the persisted record is accepted without
 * re-steering (the retry/reconcile path).
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-steer-idempotency-"));
process.env.LH_DATA_DIR = TMP_DATA;

type Post = (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;
let POST: Post;
let createChat: (title: string) => { id: string };
let chatStore: typeof import("../src/server/stores.ts").stores.chatStore;
let jobs: typeof import("../src/server/jobs.ts");

const model = { provider: "fixture", id: "text", input: ["text"] as ("text" | "image")[] };
type Queued = { id?: string; role?: string; content?: unknown; timestamp?: number };
function fakeAgent(): { handed: Queued[]; agent: unknown } {
	const handed: Queued[] = [];
	return { handed, agent: { state: { model }, steer: (m: Queued) => handed.push(m) } };
}
const steer = (id: string, text = "hello") => ({ input: { type: "steer", id, text } });

before(async () => {
	POST = (await import("../app/api/chats/[id]/steer/route.ts")).POST as Post;
	createChat = (await import("../src/server/chats.ts")).createChat;
	chatStore = (await import("../src/server/stores.ts")).stores.chatStore;
	jobs = await import("../src/server/jobs.ts");
});
after(() => { fs.rmSync(TMP_DATA, { recursive: true, force: true }); });

describe("POST /api/chats/:id/steer idempotency", () => {
	const post = (id: string, body: unknown) =>
		POST(new Request("http://x/api/chats/steer", { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });

	it("repeated POSTs with the same steer id return 200 and steer the live agent once", async () => {
		const chat = createChat("steer idempotency: duplicate live");
		const { handed, agent } = fakeAgent();
		jobs.registerLiveAgent(chat.id, agent as never);
		try {
			for (let i = 0; i < 3; i++) {
				const res = await post(chat.id, steer("steer_dup1"));
				assert.equal(res.status, 200);
				assert.deepEqual(await res.json(), { ok: true });
			}
			assert.equal(handed.length, 1);
			assert.equal(handed[0]!.id, "steer_dup1");
		} finally { jobs.unregisterLiveAgent(chat.id); jobs.discardChatDeliveries(chat.id); }
	});

	it("different steer ids still deliver", async () => {
		const chat = createChat("steer idempotency: distinct ids");
		const { handed, agent } = fakeAgent();
		jobs.registerLiveAgent(chat.id, agent as never);
		try {
			assert.equal((await post(chat.id, steer("steer_a", "first"))).status, 200);
			assert.equal((await post(chat.id, steer("steer_b", "second"))).status, 200);
			assert.deepEqual(handed.map((m) => m.id), ["steer_a", "steer_b"]);
		} finally { jobs.unregisterLiveAgent(chat.id); jobs.discardChatDeliveries(chat.id); }
	});

	it("an id already in the persisted record is accepted without re-steering", async () => {
		const chat = createChat("steer idempotency: persisted");
		chatStore.saveMessages(chat.id, [{ id: "steer_saved", role: "user", content: "saved", timestamp: 1 } as never]);
		const { handed, agent } = fakeAgent();
		jobs.registerLiveAgent(chat.id, agent as never);
		try {
			const res = await post(chat.id, steer("steer_saved"));
			assert.equal(res.status, 200);
			assert.deepEqual(await res.json(), { ok: true });
			assert.equal(handed.length, 0);
		} finally { jobs.unregisterLiveAgent(chat.id); jobs.discardChatDeliveries(chat.id); }
	});

	it("prepareAndSteerChat accepts a persisted id even after the live turn settled", async () => {
		const chat = createChat("steer idempotency: persisted settled");
		chatStore.saveMessages(chat.id, [{ id: "steer_saved_idle", role: "user", content: "saved", timestamp: 1 } as never]);
		assert.equal(await jobs.prepareAndSteerChat(chat.id, { type: "steer", id: "steer_saved_idle", text: "again" }), "accepted");
	});
});
