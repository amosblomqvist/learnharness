import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { clearOpeningPrompt, readOpeningPrompt, readOpeningPromptEntry, stashOpeningPrompt, updateOpeningPromptAfterImageRemoval } from "../components/opening-prompt.ts";
import { ClipboardImageDraft } from "../components/clipboard-images.ts";
import { SessionStarter } from "../components/start-session.ts";

const original = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
let data: Map<string, string>;
let storage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
function install(value: unknown) {
	Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value });
}
beforeEach(() => {
	data = new Map();
	storage = {
		getItem: key => data.get(key) ?? null,
		setItem: (key, value) => { data.set(key, value); },
		removeItem: key => { data.delete(key); },
	};
	install(storage);
});
afterEach(() => {
	if (original) Object.defineProperty(globalThis, "sessionStorage", original);
	else Reflect.deleteProperty(globalThis, "sessionStorage");
});
const fail = () => { throw new Error("synthetic storage failure"); };

describe("opening message storage", () => {
	it("keeps full text off the URL and records attempted delivery before send", () => {
		const text = "a syllabus with Unicode 世界 & ? # ".repeat(1500);
		assert.equal(stashOpeningPrompt("c1", text), true);
		assert.deepEqual(readOpeningPromptEntry("c1"), { text, attempted: false });
		assert.equal(stashOpeningPrompt("c1", text, true), true);
		assert.deepEqual(readOpeningPromptEntry("c1"), { text, attempted: true });
		assert.equal(clearOpeningPrompt("c1"), true);
		assert.equal(readOpeningPrompt("c1"), undefined);
	});

	it("reads a count-only image handoff as incomplete even without opening text", () => {
		data.set("lh.openingPrompt.c1", JSON.stringify({ text: "", attempted: true, imageCount: 2 }));
		assert.deepEqual(readOpeningPromptEntry("c1"), { text: "", attempted: true, imageCount: 2 });
	});

	it("updates the fallback only for the live owner and keeps the remaining text", () => {
		const draft = new ClipboardImageDraft();
		const image = new File([Uint8Array.from(Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64"))], "diagram.gif", { type: "image/gif" });
		draft.add([image, image]);
		const [first, second] = draft.images;
		assert.ok(first && second);
		assert.equal(stashOpeningPrompt("c1", "old text", false, draft), true);
		updateOpeningPromptAfterImageRemoval("c1", "", new ClipboardImageDraft());
		assert.deepEqual(JSON.parse(data.get("lh.openingPrompt.c1")!), { text: "old text", attempted: true, imageCount: 2 });
		draft.remove(new Set([first.id]));
		updateOpeningPromptAfterImageRemoval("c1", "edited text", draft);
		assert.deepEqual(JSON.parse(data.get("lh.openingPrompt.c1")!), { text: "edited text", attempted: true, imageCount: 1 });
		draft.remove(new Set([second.id]));
		updateOpeningPromptAfterImageRemoval("c1", "edited text", draft);
		assert.deepEqual(JSON.parse(data.get("lh.openingPrompt.c1")!), { text: "edited text", attempted: true });
		assert.equal(clearOpeningPrompt("c1"), true);
		updateOpeningPromptAfterImageRemoval("c1", "edited text", draft);
		assert.equal(readOpeningPromptEntry("c1"), undefined, "a deleted handoff cannot be recreated by a stale owner");
	});

	it("at quota, removal saves the lower count without replacing the recoverable text", () => {
		const draft = new ClipboardImageDraft();
		const image = new File(["fixture"], "diagram.png", { type: "image/png" });
		draft.add([image, image]);
		const [first, second] = draft.images;
		assert.ok(first && second);
		const key = "lh.openingPrompt.c1";
		const text = "recoverable text";
		const latest = "a longer edited opening text ".repeat(8).trim();
		assert.equal(stashOpeningPrompt("c1", text, true, draft), true);
		try {
			storage.setItem = (key, value) => {
				if (value.length > (data.get(key)?.length ?? 0)) throw new DOMException("fixture quota", "QuotaExceededError");
				data.set(key, value);
			};
			draft.remove(new Set([first.id]));
			updateOpeningPromptAfterImageRemoval("c1", latest, draft);
			assert.deepEqual(JSON.parse(data.get(key)!), { text, attempted: true, imageCount: 1 });
			draft.remove(new Set([second.id]));
			updateOpeningPromptAfterImageRemoval("c1", latest, draft);
			assert.deepEqual(JSON.parse(data.get(key)!), { text, attempted: true });
			assert.equal(readOpeningPrompt("c1"), latest, "the latest text remains in the same-document handoff");
		} finally {
			clearOpeningPrompt("c1");
		}
	});

	it("treats a legacy raw-text stash conservatively as a possibly attempted send", () => {
		data.set("lh.openingPrompt.old", "teach me logic");
		assert.deepEqual(readOpeningPromptEntry("old"), { text: "teach me logic", attempted: true });
	});

	for (const unavailable of [undefined, null]) {
		it(`reports unavailable storage (${unavailable}) instead of claiming a safe handover`, () => {
			install(unavailable);
			assert.equal(stashOpeningPrompt("c1", "keep this"), false);
			assert.equal(readOpeningPrompt("c1"), undefined);
			assert.equal(clearOpeningPrompt("c1"), false);
		});
	}
	it("catches a throwing storage getter", () => {
		Object.defineProperty(globalThis, "sessionStorage", { configurable: true, get: fail });
		assert.equal(stashOpeningPrompt("c1", "keep this"), false);
		assert.equal(readOpeningPrompt("c1"), undefined);
		assert.equal(clearOpeningPrompt("c1"), false);
	});
	for (const method of ["getItem", "setItem", "removeItem"] as const) {
		it(`contains ${method} exceptions without crashing a source or chat page`, () => {
			storage[method] = fail;
			assert.doesNotThrow(() => stashOpeningPrompt("c1", "keep this"));
			assert.doesNotThrow(() => readOpeningPrompt("c1"));
			assert.doesNotThrow(() => clearOpeningPrompt("c1"));
			if (method !== "removeItem") assert.equal(stashOpeningPrompt("c1", "keep this"), false);
		});
	}
	it("does not accept a storage write that failed silently", () => {
		storage.setItem = () => {};
		assert.equal(stashOpeningPrompt("c1", "keep this"), false);
	});
});

describe("new-session create and handover", () => {
	function createFetch() {
		const bodies: unknown[] = [];
		const fetchLike = (async (_url, init) => {
			bodies.push(JSON.parse(String(init?.body)));
			return Response.json({ id: `chat_${bodies.length}` });
		}) as typeof fetch;
		return { bodies, fetchLike };
	}
	it("refuses navigation on quota failure, then reuses the created session for unchanged retry", async () => {
		const starter = new SessionStarter();
		const { bodies, fetchLike } = createFetch();
		const text = "full text ".repeat(4000);
		const setItem = storage.setItem;
		storage.setItem = fail;
		await assert.rejects(starter.start({ title: text }, fetchLike));
		assert.equal(bodies.length, 1);
		storage.setItem = setItem;
		assert.equal(await starter.start({ title: text }, fetchLike), "/chat/chat_1");
		assert.equal(bodies.length, 1);
		assert.equal(readOpeningPrompt("chat_1"), text);
	});
	it("reuses creation even when verifying the first storage write failed", async () => {
		const starter = new SessionStarter();
		const { bodies, fetchLike } = createFetch();
		const getItem = storage.getItem;
		storage.getItem = fail;
		await assert.rejects(starter.start({ title: "hello" }, fetchLike));
		storage.getItem = getItem;
		assert.equal(await starter.start({ title: "hello" }, fetchLike), "/chat/chat_1");
		assert.equal(bodies.length, 1);
	});
	it("changed text, mode, picks or birth settings create a matching new session", async () => {
		const starter = new SessionStarter();
		const { bodies, fetchLike } = createFetch();
		await starter.start({ title: "original" }, fetchLike, "model-a");
		await starter.start({ title: "edited" }, fetchLike, "model-a");
		await starter.start({ title: "edited", kind: "practice" }, fetchLike, "model-a");
		const picked = { title: "edited", kind: "practice" as const, graphContext: { propositions: [{ id: "p1", name: "P", statement: "S" }] } };
		await starter.start(picked, fetchLike, "model-a");
		await starter.start(picked, fetchLike, "model-b");
		assert.equal(bodies.length, 5);
		assert.equal(readOpeningPrompt("chat_1"), undefined);
	});
	it("does not hand off a late creation after its composer has left", async () => {
		const controller = new AbortController();
		const starter = new SessionStarter();
		let release!: (response: Response) => void;
		const fetchLike: typeof fetch = async (_url, init) => {
			assert.equal(init?.signal, controller.signal);
			return new Promise(resolve => { release = resolve; });
		};
		const start = starter.start({ title: "old opening" }, fetchLike, undefined, [], controller.signal);
		controller.abort();
		release(Response.json({ id: "chat_abandoned" }));
		await assert.rejects(start, { name: "AbortError" });
		assert.equal(readOpeningPromptEntry("chat_abandoned"), undefined);
	});
	it("asks to refresh stale picks, keeps the draft and allows an adjusted retry", async () => {
		const starter = new SessionStarter();
		const pick = { id: "n_a", name: "Old", statement: "Statement" };
		const body = { title: "Keep it", graphContext: { propositions: [pick] } };
		const failed = async () => Response.json({ code: "graph-selection-stale" }, { status: 409 });
		await assert.rejects(starter.start(body, failed), /Reopen the picker/);
		const { bodies, fetchLike } = createFetch();
		const revised = { ...body, graphContext: { propositions: [{ ...pick, name: "Updated" }] } };
		assert.equal(await starter.start(revised, fetchLike), "/chat/chat_1");
		assert.deepEqual(bodies, [revised]);
		assert.equal(readOpeningPrompt("chat_1"), "Keep it");
	});
	it("does not stash or navigate on a refused creation or invalid ID", async () => {
		for (const response of [new Response("unavailable", { status: 503 }), Response.json({}), Response.json({ id: "../bad?prompt=leak" })]) {
			const starter = new SessionStarter();
			await assert.rejects(starter.start({ title: "hello" }, (async () => response) as typeof fetch));
			assert.equal(data.size, 0);
		}
	});
});
