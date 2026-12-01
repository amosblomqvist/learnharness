import assert from "node:assert/strict";
import { test } from "node:test";
import { SendLease } from "../components/send-lease.ts";
import { SessionModel } from "../components/session-core.ts";

test("a second submit while a text send is in flight is ignored until the POST is acknowledged", async () => {
	let ack!: (response: Response) => void;
	let posts = 0;
	const model = new SessionModel({ chatId: "chat", initialMessages: [], fetch: async url => {
		if (url === "/api/chat") { posts++; return new Promise<Response>(resolve => { ack = resolve; }); }
		if (String(url).endsWith("/stream")) return new Response("data: [DONE]\n\n");
		return Response.json({ messages: [] });
	} });
	const lease = new SendLease();
	const submit = (text: string) => lease.run(() => true, async () => {}, release => model.send({ type: "text", text }, undefined, undefined, release), error => { throw error; });
	const first = submit("first");
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(posts, 1);
	assert.equal(await submit("second"), false);
	assert.equal(posts, 1, "the second submit never reaches the session");
	ack(Response.json({ ok: true }));
	assert.equal(await first, true);
	assert.equal(lease.held, false, "acknowledgment releases the lease");
});
