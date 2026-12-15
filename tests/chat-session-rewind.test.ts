import assert from "node:assert/strict";
import { it } from "node:test";
import { SessionModel } from "../components/session-core.ts";
import { newUserMessage, type LhMessage } from "../src/core/index.ts";

const first = newUserMessage("first"), second = newUserMessage("second");
const view = (model: SessionModel) => model.getState().nativeMessages.map((message) => message.id);

it("a rewind adopts the shorter saved record", async () => {
	let saved: LhMessage[] = [first, second];
	const posts: unknown[] = [];
	const model = new SessionModel({ chatId: "c", initialMessages: saved, fetch: async (url, init) => {
		if (String(url) !== "/api/chats/c/rewind") return Response.json({ messages: saved });
		posts.push(JSON.parse(String(init?.body)));
		saved = [first];
		return Response.json({ ok: true });
	} });
	assert.equal(await model.rewind(second.id, "delete"), null);
	assert.deepEqual(posts, [{ messageId: second.id, intent: "delete" }]);
	assert.deepEqual(view(model), [first.id]);
});

it("a refused or unreachable rewind reports why and keeps the messages", async () => {
	const refused = new SessionModel({ chatId: "c", initialMessages: [first, second], fetch: async () => Response.json({ error: "Archived." }, { status: 400 }) });
	assert.equal(await refused.rewind(second.id, "edit"), "Archived.");
	assert.deepEqual(view(refused), [first.id, second.id]);
	const offline = new SessionModel({ chatId: "c", initialMessages: [first, second], fetch: async () => { throw new TypeError("offline"); } });
	assert.equal(await offline.rewind(second.id, "edit"), "Could not reach LearnHarness. Try again.");
	assert.deepEqual(view(offline), [first.id, second.id]);
});
