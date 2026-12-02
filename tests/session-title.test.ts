/**
 * The session title (src/agent/subagents/session-title.ts): what the model
 * reads, how its reply becomes a title, and the runner's rules on pi's faux
 * provider: provenance gating, compare-and-set against renames, single
 * flight, cost recording, failure budget, deletion. Isolated LH_DATA_DIR.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-session-title-"));
process.env.LH_DATA_DIR = TMP_DATA;
process.env.LH_AUTH_FILE = path.join(TMP_DATA, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");

const { createFauxCore, fauxAssistantMessage } = await import("@earendil-works/pi-ai");
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
const { chatStore } = await import("../src/store/chats.ts");
const { subscribe } = await import("../src/core/events.ts");
const { nativeInlineImageContent, newThinkingMessage } = await import("../src/core/native-messages.ts");
const { titleFromPrompt } = await import("../src/core/contracts/graph.ts");
const {
	SESSION_TITLE_INSTRUCTIONS, TITLE_AUTO_MAX_FAILURES, abortSessionTitle, autoTitleEligible, createSessionTitler, sanitizeGeneratedTitle,
	serializeForTitle, sessionTitleFailures,
} = await import("../src/agent/subagents/session-title.ts");
const { sessionTitleDue, regenerateSessionTitle } = await import("../src/server/session-title.ts");

after(() => fs.rmSync(TMP_DATA, { recursive: true, force: true }));

let seq = 0;
const learner = (content: unknown): LhMessage => ({ id: `u${seq++}`, role: "user", content, timestamp: Date.now() } as never);
const assistant = (content: unknown[], extra: Record<string, unknown> = {}): LhMessage => ({
	id: `a${seq++}`, role: "assistant", content,
	api: "faux", provider: "faux", model: "faux", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, stopReason: "stop", timestamp: Date.now(), ...extra,
} as never);
const prose = (text: string) => assistant([{ type: "text", text }]);
const call = (name: string, args: unknown, id = `c${seq++}`) => ({ type: "toolCall", id, name, arguments: args });
const result = (toolName: string, toolCallId: string, text: string, isError = false): LhMessage => ({
	id: `r${seq++}`, role: "toolResult", toolCallId, toolName, content: [{ type: "text", text }], isError, timestamp: Date.now(),
} as never);
const marker = (customType: string, content: string): LhMessage => ({ id: `m${seq++}`, role: "custom", customType, content, display: false, details: {}, timestamp: Date.now() } as never);

describe("serializeForTitle", () => {
	it("keeps learner text, tutor prose and tool-call arguments, and drops tool results, thinking and markers", () => {
		const read = call("read", { path: "D:\\books\\bayes.pdf" }, "c1");
		const out = serializeForTitle([
			learner("Teach me Bayes"),
			assistant([{ type: "thinking", thinking: "SECRET SCRATCH" }, { type: "text", text: "Let us start." }, read]),
			result("read", "c1", "TOOL RESULT BODY"),
			marker("graph-context", "GRAPH PICK"),
			marker("subagent-steer", "STEER"),
		]);
		assert.match(out.text, /^\[LEARNER\] Teach me Bayes/);
		assert.match(out.text, /\[TUTOR\] Let us start\.\n\(tool call read: \{"path":"D:\\\\books\\\\bayes\.pdf"\}\)/);
		for (const absent of ["SECRET SCRATCH", "TOOL RESULT BODY", "GRAPH PICK", "STEER"]) assert.equal(out.text.includes(absent), false, absent);
	});

	it("includes practice-thinking submissions as learner text", () => {
		const out = serializeForTitle([newThinkingMessage("p1", "I would try induction")]);
		assert.match(out.text, /^\[LEARNER\] .*I would try induction/s);
	});

	it("an image-bearing learner message contributes its text only, and does not throw", () => {
		const content = nativeInlineImageContent("what is this circuit", [{ type: "image", data: "BASE64DATA", mimeType: "image/png" }]);
		const out = serializeForTitle([learner(content), learner(nativeInlineImageContent("", [{ type: "image", data: "ONLYIMG", mimeType: "image/png" }]))]);
		assert.equal(out.text, "[LEARNER] what is this circuit");
		assert.equal(out.text.includes("BASE64"), false);
	});

	it("send_to_user text is tutor prose, whole; a failed send_to_user is skipped", () => {
		const long = "x".repeat(2500);
		const failed = call("send_to_user", { message: "NEVER DELIVERED" }, "bad");
		const out = serializeForTitle([
			learner("hi"),
			assistant([call("send_to_user", { message: long }, "ok")]),
			assistant([failed]),
			result("send_to_user", "bad", "error", true),
		]);
		assert.ok(out.text.includes(`[TUTOR] ${long}`), "delivered prose is not cut at the tool-argument limit");
		assert.equal(out.text.includes("tool call send_to_user"), false);
		assert.equal(out.text.includes("NEVER DELIVERED"), false);
	});

	it("cuts other tool-call arguments at 1,000 characters", () => {
		const out = serializeForTitle([assistant([call("note", { text: "y".repeat(5000) })])]);
		const line = out.text.split("\n")[0]!;
		assert.ok(line.length < 1100, `cut (got ${line.length})`);
		assert.match(line, /…\)$/);
	});

	it("windows a long session to the first and last parts with an omission line, and reports the last message", () => {
		const messages = Array.from({ length: 40 }, (_, i) => (i % 2 === 0 ? learner(`question ${i} ${"q".repeat(380)}`) : prose(`answer ${i} ${"a".repeat(380)}`)));
		const out = serializeForTitle(messages, { budgetTokens: 400 });
		assert.ok(out.text.includes("[… earlier conversation omitted …]"));
		assert.ok(out.text.includes("question 0 "), "the start is kept");
		assert.ok(out.text.includes("answer 39 "), "the end is kept");
		assert.equal(out.text.includes("question 20 "), false, "the middle is dropped");
		assert.equal(out.lastMessageId, messages.at(-1)!.id);
	});

	it("keeps the end of a transcript whose last message alone exceeds the head budget", () => {
		const long = learner(`${"x ".repeat(8000)}LASTLEARN`);
		const out = serializeForTitle([long]);
		assert.ok(out.text.includes("LASTLEARN"));
		assert.ok(out.text.includes("[… earlier conversation omitted …]"));
		const huge = serializeForTitle([learner("short ask"), prose(`${"y ".repeat(8000)}ENDMARK`)]);
		assert.ok(huge.text.includes("short ask") && huge.text.includes("ENDMARK"));
		assert.ok(!huge.text.trimEnd().endsWith("omitted …]"), "never ends on a dangling omission line");
	});

	it("a tool call with no arguments is a bare call line", () => {
		assert.equal(serializeForTitle([assistant([call("note", {})])]).text, "[TUTOR] (tool call note)");
	});

	it("a short session is passed whole, and one with no text has no last message", () => {
		const messages = [learner("a"), prose("b")];
		const out = serializeForTitle(messages);
		assert.equal(out.text.includes("omitted"), false);
		assert.equal(out.lastMessageId, messages[1]!.id);
		assert.deepEqual(serializeForTitle([marker("graph-context", "x")]), { text: "", lastMessageId: null });
	});
});

describe("sanitizeGeneratedTitle", () => {
	it("strips wrapping quotes but keeps book-title marks, labels, trailing punctuation and extra lines", () => {
		assert.equal(sanitizeGeneratedTitle('"Bayes basics"'), "Bayes basics");
		assert.equal(sanitizeGeneratedTitle("“贝叶斯定理”"), "贝叶斯定理");
		assert.equal(sanitizeGeneratedTitle("「微积分」"), "微积分");
		assert.equal(sanitizeGeneratedTitle("《模拟电子技术》第7章"), "《模拟电子技术》第7章");
		assert.equal(sanitizeGeneratedTitle("Title: Bayes basics."), "Bayes basics");
		assert.equal(sanitizeGeneratedTitle("标题：波形发生器。"), "波形发生器");
		assert.equal(sanitizeGeneratedTitle("Graph theory?!\nMore explanation that should go"), "Graph theory");
		assert.equal(sanitizeGeneratedTitle("\n\n  Linear   algebra  \n"), "Linear algebra");
		assert.equal(sanitizeGeneratedTitle('"Quoted."'), "Quoted");
	});

	it("caps a long reply through titleFromPrompt, and returns null for an empty one", () => {
		const long = Array.from({ length: 30 }, () => "wordy").join(" ");
		assert.equal(sanitizeGeneratedTitle(long), titleFromPrompt(long));
		assert.equal(sanitizeGeneratedTitle("  \n "), null);
		assert.equal(sanitizeGeneratedTitle('""'), null);
		assert.equal(sanitizeGeneratedTitle("。"), null);
	});
});

// ── the runner ──────────────────────────────────────────────────────────────

function fixture(opts: { title?: string; messages?: LhMessage[]; kind?: "practice" | "intake" } = {}) {
	const chat = chatStore.createChat(opts.title ?? "Teach me Bayes", opts.kind);
	chatStore.saveMessages(chat.id, opts.messages ?? [learner("Teach me Bayes"), prose("Bayes' rule relates P(A|B) to P(B|A).")]);
	return chat.id;
}

function titler(steps: FauxResponseStep[], opts: { refuse?: boolean; admitted?: () => boolean } = {}) {
	const faux = createFauxCore({});
	faux.setResponses(steps);
	const seen: { system: string; user: string; tools: number }[] = [];
	const modes: string[] = [];
	const engine: PiEngine = {
		model: faux.getModel(),
		streamFn: (model, context, o) => {
			const system = context.messages[0] as unknown as { content: string; toolsAdded?: unknown[] };
			const user = context.messages.find((m) => m.role === "user") as unknown as { content: string | { text?: string }[] };
			seen.push({ system: system.content, user: typeof user.content === "string" ? user.content : user.content.map((c) => c.text ?? "").join(""), tools: system.toolsAdded?.length ?? 0 });
			return faux.streamSimple(model, context, o);
		},
	};
	const t = createSessionTitler({
		chatStore,
		engineFor: async (purpose) => {
			modes.push(purpose);
			return opts.refuse
				? { ok: false, status: 503, body: { code: "models_not_configured" } }
				: { ok: true, engine, modelId: "faux:faux", usageAdmitted: opts.admitted ?? (() => true) };
		},
	});
	return { t, seen, modes };
}

describe("createSessionTitler", () => {
	it("auto on a prompt title writes the generated title and records the cost", async () => {
		const id = fixture();
		const before = chatStore.getChat(id)!;
		const events: string[] = [];
		const off = subscribe((e) => { if (e.type === "chats-changed" || e.type === "chat-title-changed" || e.type === "record-changed") events.push(e.type); });
		const { t, seen, modes } = titler([fauxAssistantMessage("“Bayes basics”")]);
		const outcome = await t.run(id, "auto");
		off();
		assert.deepEqual(outcome, { status: "written", title: "Bayes basics" });
		const after = chatStore.getChat(id)!;
		assert.equal(after.title, "Bayes basics");
		assert.equal(after.titleSource, "generated");
		assert.equal(after.updatedAt, before.updatedAt);
		assert.equal(after.turns?.length, 1);
		const usage = after.turns![0]!;
		assert.match(usage.id, /^title_/);
		assert.equal(usage.kind, "title");
		assert.equal(usage.model, "faux:faux");
		assert.equal(usage.messageId, before.messages.at(-1)!.id);
		assert.ok(usage.steps.length >= 1);
		assert.deepEqual(modes, ["background"]);
		assert.equal(seen[0]!.system, SESSION_TITLE_INSTRUCTIONS);
		assert.equal(seen[0]!.tools, 0);
		assert.match(seen[0]!.user, /^Session kind: teaching session\n\nThe session so far:\n\n\[LEARNER\] Teach me Bayes/);
		assert.ok(events.includes("chats-changed") && events.includes("chat-title-changed"));
		assert.ok(events.indexOf("record-changed") > -1, "an open chat refreshes its cost");
		chatStore.deleteChat(id);
	});

	it("uses the intake kind line", async () => {
		const id = fixture({ kind: "intake" });
		const { t, seen } = titler([fauxAssistantMessage("Learning background interview")]);
		await t.run(id, "auto");
		assert.match(seen[0]!.user, /^Session kind: interview about the learner's background and goals/);
		chatStore.deleteChat(id);
	});

	it("auto on a user, generated or legacy title makes no model call", async () => {
		const user = fixture(); chatStore.renameChat(user, "Mine");
		const generated = fixture(); chatStore.setGeneratedTitle(generated, "Done", { title: "Teach me Bayes", titleSource: "prompt" });
		const legacy = fixture();
		const record = chatStore.getChat(legacy)!;
		delete record.titleSource;
		fs.writeFileSync(path.join(TMP_DATA, "chats", `${legacy}.json`), JSON.stringify(record));
		for (const id of [user, generated, legacy]) {
			const { t, seen } = titler([fauxAssistantMessage("Should not run")]);
			assert.deepEqual(await t.run(id, "auto"), { status: "skipped", reason: "not-eligible" });
			assert.equal(seen.length, 0);
		}
		assert.equal(chatStore.getChat(legacy)!.title, "Teach me Bayes");
		for (const id of [user, generated, legacy]) chatStore.deleteChat(id);
	});

	it("manual overwrites a user title and a legacy title, using the foreground purpose", async () => {
		const user = fixture(); chatStore.renameChat(user, "Mine");
		const legacy = fixture();
		const record = chatStore.getChat(legacy)!;
		delete record.titleSource;
		fs.writeFileSync(path.join(TMP_DATA, "chats", `${legacy}.json`), JSON.stringify(record));
		for (const id of [user, legacy]) {
			const { t, modes } = titler([fauxAssistantMessage("Bayes basics")]);
			assert.deepEqual(await t.run(id, "manual"), { status: "written", title: "Bayes basics" });
			assert.deepEqual(modes, ["foreground"]);
			assert.equal(chatStore.getChat(id)!.titleSource, "generated");
			chatStore.deleteChat(id);
		}
	});

	it("a session with no conversation text is skipped", async () => {
		const id = fixture({ messages: [] });
		const { t, seen } = titler([fauxAssistantMessage("x")]);
		assert.deepEqual(await t.run(id, "manual"), { status: "skipped", reason: "empty-input" });
		assert.equal(seen.length, 0);
		chatStore.deleteChat(id);
	});

	it("a manual Regenerate joining an automatic run that was refused runs on its own", async () => {
		const id = fixture();
		const faux = createFauxCore({});
		faux.setResponses([fauxAssistantMessage("Manual title")]);
		const engine: PiEngine = { model: faux.getModel(), streamFn: (model, context, o) => faux.streamSimple(model, context, o) };
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		const t = createSessionTitler({
			chatStore,
			engineFor: async (purpose) => {
				if (purpose === "background") { await gate; return { ok: false, status: 503, body: { code: "background_use_off" } }; }
				return { ok: true, engine, modelId: "faux:faux", usageAdmitted: () => true };
			},
		});
		const auto = t.run(id, "auto");
		await new Promise((r) => setImmediate(r));
		const manual = t.run(id, "manual");
		release();
		assert.equal((await auto).status, "refused");
		assert.deepEqual(await manual, { status: "written", title: "Manual title" });
		chatStore.deleteChat(id);
	});

	it("a rename during the run wins, and the spend is still recorded", async () => {
		const id = fixture();
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		const { t } = titler([async () => (await gate, fauxAssistantMessage("Generated"))]);
		const running = t.run(id, "auto");
		await new Promise((r) => setImmediate(r));
		chatStore.renameChat(id, "My own name");
		release();
		assert.deepEqual(await running, { status: "superseded" });
		const record = chatStore.getChat(id)!;
		assert.equal(record.title, "My own name");
		assert.equal(record.titleSource, "user");
		assert.equal(record.turns?.length, 1, "money spent is recorded");
		chatStore.deleteChat(id);
	});

	it("deletion mid-run aborts, writes nothing and does not crash", async () => {
		const id = fixture();
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		const { t } = titler([async () => (await gate, fauxAssistantMessage("Late"))]);
		const running = t.run(id, "manual");
		await new Promise((r) => setImmediate(r));
		abortSessionTitle(id);
		chatStore.deleteChat(id);
		release();
		await assert.rejects(running, (error: Error) => error.name === "AbortError");
		assert.equal(chatStore.getChat(id), null);
	});

	it("two concurrent runs make one model call and share the outcome", async () => {
		const id = fixture();
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		const { t, seen } = titler([async () => (await gate, fauxAssistantMessage("Shared title"))]);
		const auto = t.run(id, "auto");
		const manual = t.run(id, "manual");
		release();
		const [a, b] = await Promise.all([auto, manual]);
		assert.deepEqual(a, { status: "written", title: "Shared title" });
		assert.deepEqual(b, a);
		assert.equal(seen.length, 1);
		assert.equal(chatStore.getChat(id)!.turns?.length, 1, "billed once");
		chatStore.deleteChat(id);
	});

	it("a refusal returns refused and does not count as a failure", async () => {
		const id = fixture();
		const { t } = titler([], { refuse: true });
		for (let i = 0; i < TITLE_AUTO_MAX_FAILURES + 2; i++) assert.equal((await t.run(id, "auto")).status, "refused");
		assert.equal(sessionTitleFailures(id), 0);
		assert.equal(chatStore.getChat(id)!.title, "Teach me Bayes");
		chatStore.deleteChat(id);
	});

	it("unusable output and provider errors count, and auto stops after three", async () => {
		const id = fixture();
		const { t, seen } = titler([
			fauxAssistantMessage('""'),
			fauxAssistantMessage("", { stopReason: "error", errorMessage: "provider down" }),
			fauxAssistantMessage("  "),
			fauxAssistantMessage("Too late"),
		]);
		assert.deepEqual(await t.run(id, "auto"), { status: "unusable" });
		await assert.rejects(t.run(id, "auto"), /provider down/);
		assert.deepEqual(await t.run(id, "auto"), { status: "unusable" });
		assert.equal(sessionTitleFailures(id), TITLE_AUTO_MAX_FAILURES);
		assert.deepEqual(await t.run(id, "auto"), { status: "skipped", reason: "not-eligible" });
		assert.equal(seen.length, 3);
		assert.equal(chatStore.getChat(id)!.title, "Teach me Bayes");
		// A manual Regenerate is not limited by the automatic budget.
		assert.deepEqual(await t.run(id, "manual"), { status: "written", title: "Too late" });
		chatStore.deleteChat(id);
	});

	it("a declined request is not recorded as spend", async () => {
		const id = fixture();
		const { t } = titler([fauxAssistantMessage("Named")], { admitted: () => false });
		await t.run(id, "auto");
		assert.equal(chatStore.getChat(id)!.turns, undefined);
		chatStore.deleteChat(id);
	});
});

describe("eligibility and gates", () => {
	it("autoTitleEligible needs the prompt provenance and failures under the cap", () => {
		assert.equal(autoTitleEligible({ titleSource: "prompt" }, 0), true);
		assert.equal(autoTitleEligible({ titleSource: "prompt" }, TITLE_AUTO_MAX_FAILURES), false);
		for (const source of ["user", "generated", undefined] as const) assert.equal(autoTitleEligible({ titleSource: source }, 0), false);
	});

	it("a turn names the session only when it reached a model and was not aborted", () => {
		assert.equal(sessionTitleDue({ dispatched: true, aborted: false }), true);
		assert.equal(sessionTitleDue({ dispatched: false, aborted: false }), false);
		assert.equal(sessionTitleDue({ dispatched: true, aborted: true }), false);
	});
});

describe("regenerateSessionTitle outcome mapping", () => {
	const stub = (run: () => Promise<unknown>) => ({ run: run as never });
	const statusOf = async (run: () => Promise<unknown>) => {
		const res = await regenerateSessionTitle("chat_x", stub(run));
		return { status: res.status, body: await res.json() as Record<string, unknown> };
	};

	it("maps every outcome to its status", async () => {
		assert.deepEqual(await statusOf(async () => ({ status: "written", title: "T" })), { status: 200, body: { title: "T" } });
		assert.deepEqual(await statusOf(async () => ({ status: "gone" })), { status: 404, body: { error: "Not found" } });
		const changed = await statusOf(async () => ({ status: "superseded" }));
		assert.equal(changed.status, 409); assert.equal(changed.body.code, "title_changed");
		const nothing = await statusOf(async () => ({ status: "skipped", reason: "empty-input" }));
		assert.equal(nothing.status, 409); assert.equal(nothing.body.code, "nothing_to_title");
		const unusable = await statusOf(async () => ({ status: "unusable" }));
		assert.equal(unusable.status, 502); assert.equal(unusable.body.code, "title_unusable");
		const refused = await statusOf(async () => ({ status: "refused", refusal: { status: 503, body: { code: "models_not_configured", missing: ["cheap"] } } }));
		assert.equal(refused.status, 503); assert.deepEqual(refused.body.missing, ["cheap"]);
	});

	it("maps a provider failure to 502 and a deletion mid-run to 404", async () => {
		const failed = await statusOf(async () => { throw new Error("boom"); });
		assert.equal(failed.status, 502); assert.equal(failed.body.code, "title_failed");
		const deleted = await statusOf(async () => { throw Object.assign(new Error("aborted"), { name: "AbortError" }); });
		assert.equal(deleted.status, 404);
	});
});
