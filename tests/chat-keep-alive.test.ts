/**
 * CHAT KEEP-ALIVE rules (components/chat-keep-alive-core.ts): a hidden
 * session is shown again as is only when it was at rest and the server's
 * fresh record still matches; otherwise it remounts from the fresh props.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canReuseKeptChat, registerKeptChat, type KeptChatProps, type KeptEntry } from "../components/chat-keep-alive-core.ts";
import { recordFingerprint, SessionModel } from "../components/session-core.ts";
import { serializeSessionSeed } from "../components/session-seed.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import { newUserMessage } from "../src/core/native-messages.ts";

const record: LhMessage[] = [newUserMessage("What is a group?")];
/** The seed the [id] page hands over (app/chat/[id]/page.tsx). */
const seed = (messages: LhMessage[], over: Partial<Parameters<typeof serializeSessionSeed>[0]> = {}) =>
	serializeSessionSeed({ messages, jobs: [], modelDisplay: {}, ...over });
const props = (over: Partial<KeptChatProps> = {}): KeptChatProps => ({ chatId: "chat_a", title: "Groups", seedJson: seed(record), ...over });
const rest = recordFingerprint(record);

describe("recordFingerprint", () => {
	it("agrees on equal records and differs on any change", () => {
		assert.equal(recordFingerprint(structuredClone(record)), rest);
		assert.notEqual(recordFingerprint([...record, newUserMessage("and a ring?")]), rest);
		assert.notEqual(recordFingerprint([newUserMessage("What is a ring?")]), rest);
	});
});

describe("SessionModel.restFingerprint", () => {
	it("fingerprints the record at rest and refuses while busy or failed", () => {
		const model = new SessionModel({ chatId: "chat_a", initialMessages: record });
		assert.equal(model.restFingerprint(), rest);
		const failed = new SessionModel({ chatId: "chat_a", initialMessages: record, initialError: "boom" });
		assert.equal(failed.restFingerprint(), null);
	});
});

describe("canReuseKeptChat", () => {
	it("reuses an at-rest session whose record is unchanged", () => {
		assert.equal(canReuseKeptChat(props(), props({ seedJson: seed(structuredClone(record)) }), rest), true);
	});
	it("compares only the record: a changed job or model display does not remount", () => {
		// Both are re-read by the shown session's own mount effects.
		assert.equal(canReuseKeptChat(props(), props({ seedJson: seed(record, { modelDisplay: { model: { provider: "fixture", id: "other" } } }) }), rest), true);
	});
	it("remounts when the session was busy, the record moved, or the server has news", () => {
		assert.equal(canReuseKeptChat(props(), props(), null), false);
		assert.equal(canReuseKeptChat(props(), props({ seedJson: seed([...record, newUserMessage("more")]) }), rest), false);
		assert.equal(canReuseKeptChat(props(), props({ initiallyInFlight: true }), rest), false);
		assert.equal(canReuseKeptChat(props(), props({ initiallyCompacting: true }), rest), false);
		assert.equal(canReuseKeptChat(props(), props({ initialError: "failed" }), rest), false);
		assert.equal(canReuseKeptChat(props(), props({ initialPrompt: "hi" }), rest), false);
		assert.equal(canReuseKeptChat(props(), props({ title: "Renamed" }), rest), false);
	});
});

describe("registerKeptChat", () => {
	let n = 0;
	const mint = (id: string) => `${id}#${++n}`;

	it("updates a never-hidden session in place (a refresh)", () => {
		const first = registerKeptChat([], props(), undefined, mint, 1);
		const fresh = props({ seedJson: seed([...record, newUserMessage("more")]) });
		const next = registerKeptChat(first, fresh, undefined, mint, 2);
		assert.equal(next.length, 1);
		assert.equal(next[0]!.key, first[0]!.key);
		assert.equal(next[0]!.props, fresh);
	});

	it("keeps the key on a reusable return and mints a new one otherwise", () => {
		const first = registerKeptChat([], props(), undefined, mint, 1);
		assert.equal(registerKeptChat(first, props(), rest, mint, 2)[0]!.key, first[0]!.key);
		assert.notEqual(registerKeptChat(first, props(), null, mint, 2)[0]!.key, first[0]!.key);
	});

	it("evicts the least recently used session beyond the cap, never the one being shown", () => {
		let entries: KeptEntry[] = [];
		for (const [i, id] of ["a", "b", "c"].entries()) entries = registerKeptChat(entries, props({ chatId: id }), undefined, mint, i + 1, 3);
		entries = registerKeptChat(entries, props({ chatId: "a" }), rest, mint, 4, 3); // a is now the newest
		entries = registerKeptChat(entries, props({ chatId: "d" }), undefined, mint, 5, 3);
		assert.deepEqual(entries.map((e) => e.id), ["a", "c", "d"]);
	});
});
