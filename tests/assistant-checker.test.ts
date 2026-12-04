/**
 * The teaching assistant's check, service half
 * (src/agent/subagents/assistant-checker.ts): WHEN a check runs (which turns,
 * a render failure reported during or after a turn, one check per session)
 * and WHAT HAPPENS to its findings (the note to the teacher, the repair
 * limit, the learner's card, cost). The model call is scripted; the store is
 * the real one over an isolated LH_DATA_DIR; the wake pipeline is a spy.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, afterEach, describe, it } from "node:test";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-assistant-checker-"));
process.env.LH_DATA_DIR = TMP_DATA;
process.env.LH_AUTH_FILE = path.join(TMP_DATA, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");

import type { PiEngine } from "../src/agent/models.ts";
import type { TeachingAssistantRun } from "../src/agent/subagents/teaching-assistant.ts";
import type { AssistantFinding } from "../src/core/contracts/chat.ts";
import type { LhMarkerMessage, LhMessage } from "../src/core/native-messages.ts";
import type { RenderFailure } from "../src/core/assistant-check.ts";
const { chatStore } = await import("../src/store/chats.ts");
const { subscribe } = await import("../src/core/events.ts");
const { abortAssistantCheck, createAssistantChecker } = await import("../src/agent/subagents/assistant-checker.ts");
const { ASSISTANT_STEER_INTRO, assistantSteerId, buildAssistantCheckSteer, renderFailureKey } = await import("../src/core/assistant-check.ts");

after(() => fs.rmSync(TMP_DATA, { recursive: true, force: true }));

let seq = 0;
const learner = (text: string): LhMessage => ({ id: `u${seq++}`, role: "user", content: text, timestamp: 1 } as never);
const assistant = (content: unknown[], extra: Record<string, unknown> = {}): LhMessage => ({
	id: `a${seq++}`, role: "assistant", content,
	api: "faux", provider: "faux", model: "faux", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, stopReason: "stop", timestamp: 1, ...extra,
} as never);
const prose = (text: string) => assistant([{ type: "text", text }]);

const TIKZ = "\\begin{document}\n\\draw (0,0) to[V, l=$u_O=\\pm U_Z$] (0,3);\n\\end{document}";
const failure: RenderFailure = { kind: "code-block", language: "tikz", source: TIKZ, error: "TeX compilation failed: Extra }, or forgotten $." };
const lesson = `看图：\n\n\`\`\`tikz\n${TIKZ}\n\`\`\`\n\n继续。`;
const diagnosis: AssistantFinding = { category: "render", summary: "电路图没有显示。", detail: "给标签加花括号。" };
const presentation: AssistantFinding = { category: "presentation", summary: "“见上图”没有图。", detail: "补上图。" };
const content: AssistantFinding = { category: "content", summary: "公式符号错了。", detail: "应为负号。" };
const step = { model: "faux:faux", inputTokens: 10, outputTokens: 5 } as never;

const deferred = <T = void>() => {
	let resolve!: (value: T) => void, reject!: (error: unknown) => void;
	const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
	return { promise, resolve, reject };
};

/** A checker over the real store, with everything else scripted. */
function harness(opts: {
	findings?: AssistantFinding[] | ((run: TeachingAssistantRun) => Promise<AssistantFinding[]> | AssistantFinding[]);
	engine?: "ok" | "refused" | "unbilled";
	automatic?: boolean;
} = {}) {
	const state = { running: false, runs: [] as TeachingAssistantRun[], delivered: [] as LhMarkerMessage[], deliveries: [] as Array<{ promise: Promise<void>; resolve: (value: void) => void; reject: (error: unknown) => void }>, active: 0, peak: 0 };
	let n = 0;
	const checker = createAssistantChecker({
		chatStore,
		engineFor: async () => opts.engine === "refused"
			? { ok: false as const, status: 503 as const, body: { code: "models_not_configured" } }
			: { ok: true as const, engine: {} as PiEngine, modelId: "faux:faux", usageAdmitted: () => opts.engine !== "unbilled" },
		isTurnRunning: () => state.running,
		automaticAllowed: () => opts.automatic ?? true,
		deliver: (steer) => { state.delivered.push(steer); const d = deferred(); state.deliveries.push(d); return d.promise; },
		run: async (run) => {
			state.runs.push(run);
			state.peak = Math.max(state.peak, ++state.active);
			try {
				run.onUsage?.([step]);
				const findings = opts.findings ?? [];
				return typeof findings === "function" ? await findings(run) : findings;
			} finally { state.active--; }
		},
		now: () => "2026-12-04T10:00:00.000Z",
		newId: () => `ac_test_${n++}`,
	});
	return { checker, state };
}

const chats: string[] = [];
function session(messages: LhMessage[], kind?: "practice" | "intake") {
	const chat = chatStore.createChat("Test: assistant check", kind);
	chats.push(chat.id);
	chatStore.saveMessages(chat.id, messages);
	return chat.id;
}
const record = (chatId: string) => chatStore.getChat(chatId)!;
const idsOf = (messages: LhMessage[]) => messages.map((message) => message.id);

afterEach(() => { for (const id of chats.splice(0)) { abortAssistantCheck(id); chatStore.deleteChat(id); } });

describe("when a check runs", () => {
	it("a settled teaching turn with something to show is checked once, on what it sent", async () => {
		const turn = [prose("这是迟滞比较器的原理。")];
		const chatId = session([learner("讲迟滞比较器"), ...turn]);
		const { checker, state } = harness();
		await checker.turnSettled(chatId, idsOf(turn));
		assert.equal(state.runs.length, 1);
		assert.ok(state.runs[0]!.prompt.includes("Session kind: teaching session"));
		assert.ok(state.runs[0]!.prompt.includes("[TEACHER] 这是迟滞比较器的原理。"));
		assert.ok(state.runs[0]!.prompt.includes("Earlier conversation (context only):\n\n[LEARNER] 讲迟滞比较器"));
		assert.equal(record(chatId).assistantChecks, undefined, "nothing found: nothing saved");
		assert.equal(state.delivered.length, 0);
	});

	it("a practice turn is checked; an intake interview is not", async () => {
		const practiceTurn = [prose("题目：求 T。")];
		const practice = session(practiceTurn, "practice");
		const intakeTurn = [prose("你学过模电吗？")];
		const intake = session(intakeTurn, "intake");
		const { checker, state } = harness();
		await checker.turnSettled(practice, idsOf(practiceTurn));
		await checker.turnSettled(intake, idsOf(intakeTurn));
		await checker.renderFailures(intake, [failure]);
		assert.equal(state.runs.length, 1);
		assert.ok(state.runs[0]!.prompt.includes("Session kind: practice session"));
	});

	it("a turn that showed the learner nothing, or ended in an error or an abort, is not checked", async () => {
		const silent = [assistant([{ type: "thinking", thinking: "plan" }, { type: "toolCall", id: "p1", name: "plan_init", arguments: {} }])];
		const failed = [prose("开始讲"), assistant([{ type: "text", text: "半句" }], { stopReason: "error" })];
		const aborted = [assistant([{ type: "text", text: "被打断" }], { stopReason: "aborted" })];
		const { checker, state } = harness();
		for (const turn of [silent, failed, aborted]) await checker.turnSettled(session([learner("go"), ...turn]), idsOf(turn));
		assert.equal(state.runs.length, 0);
	});

	it("a failure reported while the turn is still running waits, and joins that turn's own check", async () => {
		const chatId = session([learner("画电路")]);
		const { checker, state } = harness({ findings: [diagnosis] });
		state.running = true;
		await checker.renderFailures(chatId, [failure]); // the block finished mid-stream
		assert.equal(state.runs.length, 0, "the block is not in the record yet");
		const turn = [prose(lesson)];
		chatStore.saveMessages(chatId, [...record(chatId).messages, ...turn]);
		state.running = false;
		await checker.turnSettled(chatId, idsOf(turn));
		assert.equal(state.runs.length, 1, "one check, not one per trigger");
		assert.ok(state.runs[0]!.prompt.includes("1. The `tikz` block failed to render.\n   Error shown to the learner: TeX compilation failed"));
		assert.equal(state.runs[0]!.prompt.includes("Scope of this check"), false);
		assert.equal(state.delivered.length, 1);
	});

	it("a block still rendering when the turn settled: its failure, reported within the grace, joins the same check", async () => {
		const turn = [prose(lesson)];
		const chatId = session([learner("画电路"), ...turn]);
		const { checker, state } = harness({ findings: [diagnosis] });
		const settled = checker.turnSettled(chatId, idsOf(turn), 60);
		await new Promise((resolve) => setTimeout(resolve, 10));
		assert.equal(state.runs.length, 0, "the check waits for the browser");
		void checker.renderFailures(chatId, [failure]);
		await settled;
		assert.equal(state.runs.length, 1, "one model call for the turn, not two");
		assert.ok(state.runs[0]!.prompt.includes("1. The `tikz` block failed to render."));
		assert.equal(state.runs[0]!.prompt.includes("Scope of this check"), false);
		assert.equal(state.delivered.length, 1);
	});

	it("a failure reported after the turn settled starts a check of its own, limited to the failures", async () => {
		const turn = [prose(lesson)];
		const chatId = session([learner("画电路"), ...turn]);
		const { checker, state } = harness({ findings: [diagnosis, content] });
		await checker.renderFailures(chatId, [failure]);
		assert.equal(state.runs.length, 1);
		assert.ok(state.runs[0]!.prompt.includes("Scope of this check: the render failures listed above only."));
		const [check] = record(chatId).assistantChecks!;
		assert.deepEqual(check!.findings, [diagnosis], "anything but the render findings is out of scope");
		assert.equal(check!.messageId, turn[0]!.id, "the card sits under the message that holds the block");
		assert.equal(state.delivered.length, 1);
	});

	it("a failure that is not in what the teacher said since the learner spoke is ignored", async () => {
		const old = [prose(lesson)];
		const chatId = session([learner("画电路"), ...old, learner("谢谢，下一节"), prose("下一节讲振荡器。")]);
		const { checker, state } = harness({ findings: [diagnosis] });
		await checker.renderFailures(chatId, [failure]); // an old turn's block, rendered on reopening the session
		await checker.renderFailures(chatId, [{ ...failure, source: "\\draw (9,9) -- (1,1);" }]); // a side answer's block
		assert.equal(state.runs.length, 0);
		assert.equal(state.delivered.length, 0);
		assert.equal(record(chatId).assistantChecks, undefined);
	});

	it("the same failure reported again (a reload renders it again) is not handled twice", async () => {
		const turn = [prose(lesson)];
		const chatId = session([learner("画电路"), ...turn]);
		const { checker, state } = harness({ findings: [diagnosis] });
		await checker.renderFailures(chatId, [failure]);
		await checker.renderFailures(chatId, [{ ...failure, source: `${TIKZ}\n`, error: "worded differently" }]);
		assert.equal(state.runs.length, 1);
		assert.equal(state.delivered.length, 1);
		assert.deepEqual(record(chatId).assistantChecks![0]!.failureKeys, [`${renderFailureKey(failure)}@${turn[0]!.id}`]);
	});

	it("the same broken source written again in a later message is a new failure, not a repeat", async () => {
		const first = [prose(lesson)];
		const chatId = session([learner("画电路"), ...first]);
		const { checker, state } = harness({ findings: [diagnosis] });
		await checker.renderFailures(chatId, [failure]);
		// The note is delivered and the teacher's redo carries the identical block.
		const redo = [prose(`重画如下：\n\n${lesson}`)];
		chatStore.saveMessages(chatId, [...record(chatId).messages, state.delivered[0]!, ...redo]);
		await checker.renderFailures(chatId, [{ ...failure, messageId: redo[0]!.id }]);
		assert.equal(state.delivered.length, 2, "the second attempt is asked for");
		assert.deepEqual(record(chatId).assistantChecks!.map((check) => check.failureKeys), [[`${renderFailureKey(failure)}@${first[0]!.id}`], [`${renderFailureKey(failure)}@${redo[0]!.id}`]]);
		assert.equal(record(chatId).assistantChecks![1]!.messageId, redo[0]!.id);
		// A third identical redo: the limit, on a card.
		const again = [prose(`再画一次：\n\n${lesson}`)];
		chatStore.saveMessages(chatId, [...record(chatId).messages, state.delivered[1]!, ...again]);
		await checker.renderFailures(chatId, [failure]); // no message hint: the latest message that shows it
		assert.equal(state.delivered.length, 2);
		assert.equal(record(chatId).assistantChecks![2]!.manual, "limit");
		assert.equal(record(chatId).assistantChecks![2]!.messageId, again[0]!.id);
	});

	it("a report's message id is only a hint: an id the record does not know falls back to the message that shows the block", async () => {
		const turn = [prose(lesson)];
		const chatId = session([learner("画电路"), ...turn]);
		const { checker, state } = harness({ findings: [diagnosis] });
		// The view reported while streaming (a provisional id), then again once it adopted the saved record.
		await checker.renderFailures(chatId, [{ ...failure, messageId: "live-provisional-id" }]);
		await checker.renderFailures(chatId, [{ ...failure, messageId: turn[0]!.id }]);
		assert.equal(state.runs.length, 1);
		assert.equal(state.delivered.length, 1);
		assert.deepEqual(record(chatId).assistantChecks![0]!.failureKeys, [`${renderFailureKey(failure)}@${turn[0]!.id}`]);
	});

	it("one check per session at a time: turns that settle meanwhile are checked together afterwards", async () => {
		const first = [prose("第一轮")], second = [prose("第二轮")], third = [prose("第三轮")];
		const chatId = session([learner("go"), ...first, ...second, ...third]);
		const gate = deferred<AssistantFinding[]>();
		let call = 0;
		const { checker, state } = harness({ findings: () => (call++ === 0 ? gate.promise : []) });
		const running = checker.turnSettled(chatId, idsOf(first));
		await new Promise((resolve) => setImmediate(resolve));
		void checker.turnSettled(chatId, idsOf(second));
		void checker.turnSettled(chatId, idsOf(third));
		assert.equal(state.runs.length, 1, "the second and third wait");
		gate.resolve([]);
		await running;
		assert.equal(state.runs.length, 2);
		assert.equal(state.peak, 1, "never two model calls at once");
		assert.ok(state.runs[1]!.prompt.includes("第二轮") && state.runs[1]!.prompt.includes("第三轮"));
	});

	it("a session deleted mid-check is dropped: the call is cancelled and nothing is saved or sent", async () => {
		const turn = [prose(lesson)];
		const chatId = session([learner("画电路"), ...turn]);
		const { checker, state } = harness({
			findings: (run) => new Promise((_, reject) => run.signal!.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })))),
		});
		const running = checker.turnSettled(chatId, idsOf(turn));
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(abortAssistantCheck(chatId), true);
		await running;
		assert.equal(record(chatId).assistantChecks, undefined);
		assert.equal(state.delivered.length, 0);
	});
});

describe("what happens to the findings", () => {
	it("a render failure and a presentation finding go to the teacher as one note; no content card is made", async () => {
		const turn = [prose(lesson)];
		const chatId = session([learner("画电路"), ...turn]);
		const { checker, state } = harness({ findings: [diagnosis, presentation] });
		const events: string[] = [];
		const stop = subscribe((event) => { if (event.type === "assistant-checks-changed" && event.chatId === chatId) events.push(event.type); });
		await checker.renderFailures(chatId, []); // nothing reported: no-op
		state.running = true;
		await checker.renderFailures(chatId, [failure]);
		state.running = false;
		await checker.turnSettled(chatId, idsOf(turn));
		stop();
		assert.equal(state.delivered.length, 1);
		const note = state.delivered[0]!;
		assert.equal(note.customType, "assistant-check");
		assert.equal(note.id, assistantSteerId("ac_test_0"));
		assert.deepEqual(note.details, { chatId, checkId: "ac_test_0", failureKeys: [`${renderFailureKey(failure)}@${turn[0]!.id}`] });
		assert.ok(note.content.startsWith(ASSISTANT_STEER_INTRO));
		assert.ok(note.content.includes("TeX compilation failed: Extra }, or forgotten $."));
		assert.ok(note.content.includes("Likely cause and fix (from the teaching assistant): 给标签加花括号。"));
		assert.ok(note.content.includes("\\draw (0,0) to[V, l=$u_O=\\pm U_Z$] (0,3);"));
		assert.ok(note.content.includes("2. (presentation) “见上图”没有图。"));
		const [check] = record(chatId).assistantChecks!;
		assert.deepEqual(check, {
			id: "ac_test_0", messageId: turn[0]!.id, at: "2026-12-04T10:00:00.000Z", findings: [diagnosis, presentation],
			failureKeys: [`${renderFailureKey(failure)}@${turn[0]!.id}`], repair: { steerId: note.id, content: note.content },
		});
		assert.deepEqual(events, ["assistant-checks-changed"]);
		assert.deepEqual(checker.list(chatId), [{ id: "ac_test_0", messageId: turn[0]!.id, at: "2026-12-04T10:00:00.000Z", findings: [diagnosis, presentation], repair: "queued" }]);
	});

	it("a content finding only makes a card: the teacher is not woken", async () => {
		const turn = [prose("所以 $T_2 \\approx (R_{w1}+R_3)C\\ln(\\dots)$。")];
		const chatId = session([learner("推导周期"), ...turn]);
		const { checker, state } = harness({ findings: [content] });
		await checker.turnSettled(chatId, idsOf(turn));
		assert.equal(state.delivered.length, 0);
		assert.deepEqual(record(chatId).assistantChecks, [{ id: "ac_test_0", messageId: turn[0]!.id, at: "2026-12-04T10:00:00.000Z", findings: [content] }]);
	});

	it("after two repairs in a row the third stays on the card for the learner to send", async () => {
		const redo = [prose(lesson)];
		const chatId = session([
			learner("画电路"), prose(lesson), buildAssistantCheckSteer("x", "ac_old_1", "fix"), prose(lesson),
			buildAssistantCheckSteer("x", "ac_old_2", "fix"), ...redo,
		]);
		const { checker, state } = harness({ findings: [diagnosis, content] });
		await checker.renderFailures(chatId, [failure]);
		assert.equal(state.delivered.length, 0, "no third automatic wake");
		const [check] = record(chatId).assistantChecks!;
		assert.equal(check!.manual, "limit");
		assert.equal(check!.repair, undefined);
		assert.deepEqual(check!.findings, [diagnosis]);
	});

	it("the learner's next input resets the count: the following failure is repaired automatically again", async () => {
		const turn = [prose(lesson)];
		const chatId = session([
			learner("画电路"), prose("x"), buildAssistantCheckSteer("x", "ac_old_1", "fix"), prose("x"),
			buildAssistantCheckSteer("x", "ac_old_2", "fix"), prose("x"), learner("算了，换个画法"), ...turn,
		]);
		const { checker, state } = harness({ findings: [diagnosis] });
		await checker.renderFailures(chatId, [failure]);
		assert.equal(state.delivered.length, 1);
		assert.equal(record(chatId).assistantChecks![0]!.manual, undefined);
	});

	it("notes still waiting to be delivered count toward the limit", async () => {
		const other = "\\begin{document}\\draw (1,1);\\end{document}", third = "\\begin{document}\\draw (2,2);\\end{document}";
		const turn = [prose(`${lesson}\n\n\`\`\`tikz\n${other}\n\`\`\`\n\n\`\`\`tikz\n${third}\n\`\`\``)];
		const chatId = session([learner("画电路"), ...turn]);
		const { checker, state } = harness({ findings: [] });
		await checker.renderFailures(chatId, [failure]);
		await checker.renderFailures(chatId, [{ ...failure, source: other }]);
		await checker.renderFailures(chatId, [{ ...failure, source: third }]); // an open question holds both notes back
		assert.equal(state.delivered.length, 2);
		assert.deepEqual(record(chatId).assistantChecks!.map((check) => check.manual), [undefined, undefined, "limit"]);
	});

	it("when automatic turns are not allowed for the connection, the findings stay on the card", async () => {
		const turn = [prose(lesson)];
		const chatId = session([learner("画电路"), ...turn]);
		const { checker, state } = harness({ findings: [diagnosis], automatic: false });
		await checker.renderFailures(chatId, [failure]);
		assert.equal(state.delivered.length, 0);
		assert.equal(record(chatId).assistantChecks![0]!.manual, "background-off");
	});

	it("with no assistant model, a recorded failure still reaches the teacher, undiagnosed, and nothing is billed", async () => {
		const turn = [prose(lesson)];
		const chatId = session([learner("画电路"), ...turn]);
		const { checker, state } = harness({ engine: "refused" });
		await checker.renderFailures(chatId, [failure]);
		assert.equal(state.runs.length, 0);
		assert.equal(state.delivered.length, 1);
		assert.ok(state.delivered[0]!.content.includes("TeX compilation failed: Extra }, or forgotten $."));
		assert.equal(state.delivered[0]!.content.includes("Likely cause"), false);
		assert.deepEqual(record(chatId).assistantChecks![0]!.findings, [{ category: "render", summary: "The `tikz` block failed to render.", detail: failure.error }]);
		assert.equal(record(chatId).turns, undefined);
		// With no model and no failure there is nothing to say.
		const quiet = [prose("没有图的一轮")];
		const other = session([learner("go"), ...quiet]);
		await checker.turnSettled(other, idsOf(quiet));
		assert.equal(record(other).assistantChecks, undefined);
	});

	it("when the assistant's call fails, a recorded failure still reaches the teacher and the spent tokens are recorded", async () => {
		const turn = [prose(lesson)];
		const chatId = session([learner("画电路"), ...turn]);
		const { checker, state } = harness({ findings: () => { throw new Error("provider exploded"); } });
		const logged = console.error;
		console.error = () => undefined;
		try { await checker.renderFailures(chatId, [failure]); } finally { console.error = logged; }
		assert.equal(state.delivered.length, 1);
		assert.equal(record(chatId).turns!.length, 1);
	});

	it("each check's cost is recorded on the session as an assistant-check entry, unless the connection declined the request", async () => {
		const turn = [prose("讲解")];
		const chatId = session([learner("go"), ...turn]);
		const { checker } = harness({ findings: [] });
		await checker.turnSettled(chatId, idsOf(turn));
		const [usage] = record(chatId).turns!;
		assert.equal(usage!.kind, "assistant-check");
		assert.equal(usage!.messageId, turn[0]!.id);
		assert.equal(usage!.model, "faux:faux");
		assert.deepEqual(usage!.steps, [step]);
		const unbilledTurn = [prose("讲解")];
		const unbilled = session([learner("go"), ...unbilledTurn]);
		await harness({ engine: "unbilled" }).checker.turnSettled(unbilled, idsOf(unbilledTurn));
		assert.equal(record(unbilled).turns, undefined);
	});
});

describe("the card's life", () => {
	it("a queued note cannot be dismissed; once it is in the transcript the card reads delivered and can be hidden", async () => {
		const turn = [prose(lesson)];
		const chatId = session([learner("画电路"), ...turn]);
		const { checker, state } = harness({ findings: [diagnosis] });
		await checker.renderFailures(chatId, [failure]);
		assert.equal(checker.dismiss(chatId, "ac_test_0"), "queued");
		chatStore.saveMessages(chatId, [...record(chatId).messages, state.delivered[0]!]); // the wake persisted it
		assert.equal(checker.list(chatId)![0]!.repair, "delivered");
		assert.equal(checker.dismiss(chatId, "ac_test_0"), "ok");
		assert.deepEqual(checker.list(chatId), []);
		assert.equal(record(chatId).assistantChecks![0]!.dismissedAt, "2026-12-04T10:00:00.000Z", "kept, so its failure is not handled again");
		await checker.renderFailures(chatId, [failure]);
		assert.equal(state.delivered.length, 1);
		assert.equal(checker.dismiss(chatId, "nope"), "not_found");
		assert.equal(checker.list("chat_missing"), null);
	});

	it("Send to teacher is recorded once on the card", async () => {
		const turn = [prose("错的公式")];
		const chatId = session([learner("go"), ...turn]);
		const { checker } = harness({ findings: [content] });
		await checker.turnSettled(chatId, idsOf(turn));
		assert.equal(checker.markSent(chatId, "ac_test_0"), "ok");
		assert.equal(checker.list(chatId)![0]!.sentAt, "2026-12-04T10:00:00.000Z");
		assert.equal(checker.markSent(chatId, "nope"), "not_found");
	});

	it("a note that never reached the transcript is queued again before the next turn; a delivered one is not", async () => {
		const turn = [prose(lesson)];
		const chatId = session([learner("画电路"), ...turn]);
		const first = harness({ findings: [diagnosis] });
		await first.checker.renderFailures(chatId, [failure]);
		const note = first.state.delivered[0]!;
		// A restart: a fresh checker, the queue gone, the check record still there.
		const second = harness();
		second.checker.restoreRepairs(chatId);
		assert.equal(second.state.delivered.length, 1);
		assert.equal(second.state.delivered[0]!.id, note.id);
		assert.equal(second.state.delivered[0]!.content, note.content);
		chatStore.saveMessages(chatId, [...record(chatId).messages, note]);
		second.checker.restoreRepairs(chatId);
		assert.equal(second.state.delivered.length, 1);
	});
});
