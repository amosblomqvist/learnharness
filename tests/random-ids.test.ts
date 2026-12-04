/**
 * Browser-minted ids must work outside secure contexts. Browsers expose
 * crypto.randomUUID only on https and localhost; opened over plain http from
 * another device (`-H 0.0.0.0`), it is undefined and sending threw
 * "crypto.randomUUID is not a function" before posting.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { newMessageId, newPlanBlockMessage, newSideThreadId, newUserMessage, randomHex } from "../src/core/index.ts";

function withoutRandomUUID(run: () => void) {
	const original = Object.getOwnPropertyDescriptor(globalThis.crypto, "randomUUID");
	Object.defineProperty(globalThis.crypto, "randomUUID", { value: undefined, configurable: true });
	try { run(); } finally {
		if (original) Object.defineProperty(globalThis.crypto, "randomUUID", original);
		else delete (globalThis.crypto as { randomUUID?: unknown }).randomUUID;
	}
}

describe("ids minted without crypto.randomUUID (plain-http browser)", () => {
	it("mints message, plan-block and side-thread ids", () => {
		withoutRandomUUID(() => {
			assert.match(newMessageId(), /^msg_[0-9a-z]+_[0-9a-f]{8}$/);
			assert.equal(newUserMessage("hello").role, "user");
			assert.match(newPlanBlockMessage("call_1", {}).id, /^pb_[0-9a-z]+_[0-9a-f]{8}$/);
			assert.match(newSideThreadId(), /^side_[0-9a-z]+_[0-9a-f]{8}$/);
		});
	});

	it("randomHex has the requested length and stays distinct", () => {
		withoutRandomUUID(() => {
			assert.match(randomHex(16), /^[0-9a-f]{32}$/);
			const ids = new Set(Array.from({ length: 1000 }, () => randomHex(4)));
			assert.ok(ids.size > 990);
		});
	});
});
