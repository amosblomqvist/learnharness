import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import type { LhMessage, PluginBackendContext, PluginRecordBatch } from "../src/core/index.ts";
import { captureRecordTranscript, fingerprintRecordMessage, planRecordExtraction, recordTranscriptStillCurrent } from "../src/core/record-extraction-plan.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-session-kind-practice-"));
process.env.LH_DATA_DIR = path.join(root, "data");
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
process.env.OPENROUTER_API_KEY = "isolated-presence-only";
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => { throw Error("No network in selected practice tests"); };
const owner = "practice-owner", outside = "practice-outsider", kindId = `${owner}:selected` as const;
for (const id of [owner, outside]) {
  const dir = path.join(root, "data", "plugins", id, "dist");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ apiVersion: 1, id, name: id, version: "1.0.0", minAppVersion: "0.4.1", backend: "backend.cjs" }));
  fs.writeFileSync(path.join(dir, "backend.cjs"), 'exports.activate = ctx => ctx.handle("context", () => ctx);');
}
const { getPluginHost } = await import("../src/server/plugins.ts");
const { handleChatRequest } = await import("../src/server/chat-handler.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { POST: createChat } = await import("../app/api/chats/route.ts");
const { POST: dismissChat } = await import("../app/api/chats/[id]/dismiss/route.ts");
const { stores } = await import("../src/server/stores.ts");
const { classifyChatSessionKind, sessionKindStillCurrent } = await import("../src/server/session-kinds.ts");
const { boundPracticeTargetSource } = await import("../src/server/record-kinds.ts");
const { createPracticeAgent } = await import("../src/agent/teacher-agent.ts");
const { activeProblemOf, endsInDismissal, problemInputForConclude, selectedPracticeHistoryOf, toLlmMessages } = await import("../src/core/native-messages.ts");
const { sideChatLessonDocument } = await import("../src/core/side-chat.ts");
const { sessionMarkdown } = await import("../src/core/session-markdown.ts");
const { projectView } = await import("../src/core/view.ts");
const host = await getPluginHost();
await host.setCommunityEnabled(true);
for (const id of [owner, outside]) await host.setEnabled(id, true);
let ctx = await host.call(owner, "context") as PluginBackendContext;
const other = await host.call(outside, "context") as PluginBackendContext;
after(async () => { await host.dispose(); globalThis.fetch = originalFetch; fs.rmSync(root, { recursive: true, force: true }); });

const tool = (toolName: string) => ({ toolName, description: `Practice action ${toolName}` });
const problem = (id: string, name: string) => ({ id, label: id, contractVersion: 1, tool: tool(name), problemSchema: Type.Object({ committed: Type.String() }), submissionSchema: Type.String() });
const conclusion = (id: string, name: string) => ({ id, label: id, contractVersion: 1, tool: tool(name), conclusionSchema: Type.Object({ privateAssessment: Type.Number() }) });
const selected = (ids: string[] = ["first", "second"], practiceTools = {}, record?: string) => ctx.registerSessionKind({ id: "selected", label: "Selected practice", shape: "practice",
  prompts: { practice: "Selected practice prompt" }, practiceLifecycle: { problems: ids.map(problemTypeId => ({ problemTypeId, concludeTypeId: "close" })) }, tools: { practice: practiceTools }, record });
const post = () => createChat(new Request("http://fixture/api/chats", { method: "POST", body: JSON.stringify({ kind: kindId }) }));
const read = (id: string) => stores.chatStore.getChat(id)!;
async function start() {
  const response = await post(); assert.equal(response.status, 200, await response.clone().text());
  const { id } = await response.json() as { id: string };
  stores.chatStore.saveSettings(id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
  return id;
}
const pose = { statement: "Public practice statement", payload: { committed: "PRIVATE-POSE-COMMITMENT" } };
const close = { statement: "Public conclusion statement", payload: { privateAssessment: 42 } };
const call = (name: string, args: Parameters<typeof fauxToolCall>[1], id = "reused") => fauxAssistantMessage([fauxToolCall(name, args, { id })], { stopReason: "toolUse" });
async function send(id: string, input: unknown, frames: Parameters<ReturnType<typeof createFauxCore>["setResponses"]>[0], observe?: (names: string[]) => void) {
  const faux = createFauxCore({}); faux.setResponses(frames);
  const response = await handleChatRequest(new Request("http://fixture/api/chat", { method: "POST", body: JSON.stringify({ chatId: id, input }) }), options => {
    const record = read(id), session = classifyChatSessionKind(record, host);
    assert.equal(session.status, "plugin");
    const agent = createPracticeAgent({ chatId: id, chatStore: stores.chatStore,
      practiceTargetSource: boundPracticeTargetSource(record, session, host, current => sessionKindStillCurrent(session, record, current)),
    }, { ...options, pluginContributions: host.agentContributions, engine: { model: faux.getModel(), streamFn: faux.streamSimple } });
    observe?.(agent.state.tools.map(tool => tool.name));
    return agent;
  });
  assert.equal(response.status, 200, await response.clone().text());
  const run = runningTurn(id); if (run) await new Response(run.subscribe()).text();
  return read(id).messages;
}

const text = { type: "text", text: "Start" };

async function openForReview(processSubmission?: (context: { input: { payload: { committed: string } }; submission: string }) => string, record?: string) {
  const disposers = [selected(["first"], {}, record), ctx.registerProblemType({ ...problem("first", "first_pose"), availability: "selected", processSubmission }), ctx.registerConcludeType(conclusion("close", "paired_close"))];
  const id = await start();
  const posed = await send(id, text, [call("first_pose", pose)]);
  const active = selectedPracticeHistoryOf(posed)?.active;
  assert.ok(active?.pluginProblem?.protocolVersion === 2);
  return { id, posed, active: { ...active, pluginProblem: active.pluginProblem }, disposers };
}

const duplicateOf = (message: LhMessage) => ({ id: message.id, role: "user", content: "An ambiguous message ID", timestamp: 1 } as const);
const noId = (message: LhMessage) => ({ ...message, id: "" });

function assertAdmittedAttempt(messages: LhMessage[], visible: boolean) {
  const display = [sessionMarkdown(messages), sideChatLessonDocument(messages), JSON.stringify(projectView(messages))];
  for (const output of display) assert.equal(output.includes("Unique learner notes"), visible);
}

const reviewAttempt = (active: Awaited<ReturnType<typeof openForReview>>["active"]) => ({ type: "plugin-problem-submission",
  problemId: active.pluginProblem.problemId, occurrence: active.occurrence, submission: "Actual attempt", thinking: "Unique learner notes" });

for (const ownRecord of [true, false]) test(`extraction ${ownRecord ? "links the batch's accepted close to already covered context" : "preserves the externally bound record's raw read"}`, async () => {
  const recordCtx = ownRecord ? ctx : other;
  const batches: PluginRecordBatch[] = [];
  const unload = recordCtx.registerRecordKind({ id: "practice-record", label: "Practice record", extract(batch) { batches.push(batch); } });
  const { id, active, disposers } = await openForReview(undefined, `${ownRecord ? owner : outside}:practice-record`);
  try {
    const earlier = await send(id, reviewAttempt(active), [fauxAssistantMessage("Try once more.")]);
    const priorAttempt = selectedPracticeHistoryOf(earlier)!.attempts[0]!;
    assert.deepEqual(await recordCtx.records.extractNow(id), { status: "done", batches: 1 });
    assert.deepEqual(batches[0]?.context.practiceProblems?.map(({ end }) => end), ownRecord ? [undefined] : undefined, "an open problem has no end");
    const finished = await send(id, { ...reviewAttempt(active), submission: "Actual second attempt" }, [call("paired_close", close), fauxAssistantMessage("Done.")]);
    const canonical = selectedPracticeHistoryOf(finished)!.accepted[0]!;
    assert.deepEqual(await recordCtx.records.extractNow(id), { status: "done", batches: 1 });
    const batch = batches[1]!;
    assert.equal(batch.context.messages[priorAttempt.messageIndex]?.id, priorAttempt.messageId);
    assert.ok(batch.context.batchMessageIndexes.includes(canonical.resultMessageIndex));
    assert.ok(batch.context.batchMessageIndexes.every(index => index >= earlier.length), "prefix is not delivered twice");
    assert.deepEqual(batch.context.messages[canonical.resultMessageIndex]?.lhPracticeClose?.input, close);
    if (ownRecord) {
      const relation = batch.context.practiceProblems?.[0];
      assert.equal(batch.context.practiceProblems?.length, 1);
      assert.ok(relation?.end?.kind === "concluded");
      const { close: concluded } = relation.end;
      assert.deepEqual(relation.problem, { problemId: active.pluginProblem.problemId, pluginId: owner, typeId: "first", contractVersion: 1,
        occurrence: active.occurrence, resultMessageIndex: active.messageIndex + 1, input: pose });
      assert.deepEqual(concluded, { typeId: "close", contractVersion: 1, occurrence: canonical.close.occurrence,
        resultMessageId: finished[canonical.resultMessageIndex]!.id, resultMessageIndex: canonical.resultMessageIndex, input: close });
      assert.deepEqual(relation.attempts, canonical.attempts.map(({ messageId, messageIndex }) => ({ messageId, messageIndex })));
      for (const value of [batch.context.practiceProblems, relation, relation.problem, relation.end, concluded.input.payload, relation.problem.input.payload, relation.attempts[0]]) assert.ok(Object.isFrozen(value));
      assert.notEqual(relation.problem.input.payload, active.pluginProblem.input.payload);
      assert.notEqual(concluded.input, canonical.close.input);
      const capture = captureRecordTranscript(finished);
      const index = canonical.resultMessageIndex;
      const { fingerprint: fp, tokens } = capture.slots[index]!;
      const coveredClose = planRecordExtraction(capture, [{ chatId: id, fp, tokens, foldedAt: "now" }], id, 1, owner);
      assert.ok(coveredClose.batches.length > 1);
      assert.ok(coveredClose.batches.every(item => !item.context.batchMessageIndexes.includes(index) && item.context.practiceProblems?.[0]?.end?.kind === "concluded"), "a covered close stays listed without being delivered again");
      const result = finished[index]!;
      const { lhPracticeClose, ...ordinary } = result;
      assert.ok(lhPracticeClose);
      const wrongAttempts: LhMessage = { ...result, lhPracticeClose: { ...lhPracticeClose, attemptIds: [] } };
      assert.notEqual(fingerprintRecordMessage(result), fingerprintRecordMessage(ordinary));
      assert.notEqual(fingerprintRecordMessage(result), fingerprintRecordMessage(wrongAttempts));
      for (const invalid of [ordinary, wrongAttempts]) {
        const malformed = captureRecordTranscript(finished.map(message => message === result ? invalid : message));
        const plan = planRecordExtraction(malformed, [], id, 1, owner);
        assert.ok(plan.batches.every(item => item.context.practiceProblems?.length === 1 && item.context.practiceProblems[0]!.end === undefined), "a refused close ends nothing");
      }
    } else assert.equal(batch.context.practiceProblems, undefined);
    assert.deepEqual(await recordCtx.records.extractNow(id), { status: "nothing" });
  } finally { for (const off of disposers.reverse()) off(); unload(); }
});

for (const change of ["saved close metadata", "ambiguous append", "ordinary append"] as const) test(`extraction lease rechecks selected close evidence: ${change}`, { timeout: 5000 }, async () => {
  const entered = Promise.withResolvers<AbortSignal>(), release = Promise.withResolvers<void>();
  const batches: PluginRecordBatch[] = [];
  const unload = ctx.registerRecordKind({ id: "leased-practice", label: "Leased practice", async extract(batch) {
    batches.push(batch);
    if (batches.length === 1) { entered.resolve(batch.signal); await release.promise; }
  } });
  const { id, active, disposers } = await openForReview(undefined, `${owner}:leased-practice`);
  let extraction: ReturnType<typeof ctx.records.extractNow> | undefined;
  try {
    const finished = await send(id, reviewAttempt(active), [call("paired_close", close), fauxAssistantMessage("Done.")]);
    const index = selectedPracticeHistoryOf(finished)!.accepted[0]!.resultMessageIndex;
    const result = finished[index]!;
    const annotation = result.lhPracticeClose!;
    extraction = ctx.records.extractNow(id);
    const signal = await entered.promise;
    assert.equal(batches[0]?.context.practiceProblems?.[0]?.end?.kind, "concluded");
    const validAppend = { ...duplicateOf(result), id: "fresh-suffix" };
    if (change === "saved close metadata") {
      stores.chatStore.saveMessages(id, finished.map(message => message === result
        ? { ...result, lhPracticeClose: { ...annotation, input: { ...annotation.input, statement: "Changed saved conclusion" } } } : message));
      stores.chatStore.saveMessages(id, finished); // Restoring cannot revive a revoked lease.
    } else stores.chatStore.saveMessages(id, [...finished, change === "ambiguous append" ? duplicateOf(result) : validAppend]);
    await new Promise<void>(resolve => queueMicrotask(resolve));
    assert.equal(signal.aborted, change !== "ordinary append");
    release.resolve();
    if (change === "ordinary append") {
      assert.deepEqual(await extraction, { status: "done", batches: 1 });
      assert.deepEqual(await ctx.records.extractNow(id), { status: "done", batches: 1 });
      assert.deepEqual(batches[1]?.messages.map(message => message.id), ["fresh-suffix"], "the unseen suffix alone is delivered next");
    } else {
      assert.deepEqual(await extraction, { status: "aborted", batches: 0, error: "Record extraction cancelled" });
      stores.chatStore.saveMessages(id, finished);
      assert.deepEqual(await ctx.records.extractNow(id), { status: "done", batches: 1 }, "the revoked batch was not checkpointed");
    }
  } finally { release.resolve(); await extraction; for (const off of disposers.reverse()) off(); unload(); }
});

const dismissActive = async (id: string, active: Awaited<ReturnType<typeof openForReview>>["active"]) => {
  const { problemId } = active.pluginProblem, { occurrence } = active;
  const response = await dismissChat(new Request("http://fixture/dismiss", { method: "POST", body: JSON.stringify({ input: { type: "dismiss-problem", problemCallId: occurrence.toolCallId, selected: { problemId, occurrence } } }) }), { params: Promise.resolve({ id }) });
  assert.equal(response.status, 200);
  return read(id).messages;
};
const problemsIn = (messages: readonly LhMessage[], recordOwner = owner) => planRecordExtraction(captureRecordTranscript(messages), [], "chat", 1, recordOwner).batches[0]!.context.practiceProblems;

test("extraction lists the owner's accepted problems across the session, with their attempts and ends", async () => {
  const batches: PluginRecordBatch[] = [];
  const unload = ctx.registerRecordKind({ id: "problem-list", label: "Problem list", extract(batch) { batches.push(batch); } });
  const { id, posed, active, disposers } = await openForReview(undefined, `${owner}:problem-list`);
  const extract = async () => { const before = batches.length; assert.deepEqual(await ctx.records.extractNow(id), { status: "done", batches: 1 }); return batches[before]!; };
  try {
    const poseIndex = posed.findIndex(message => message.lhPracticePose);
    const answered = await send(id, reviewAttempt(active), [fauxAssistantMessage("Try once more.")]);
    const attemptIndex = answered.findIndex(message => message.lhPracticeAttempt);
    const problem = { problemId: active.pluginProblem.problemId, pluginId: owner, typeId: "first", contractVersion: 1, occurrence: active.occurrence, resultMessageIndex: poseIndex, input: pose };
    const attempts = [{ messageId: answered[attemptIndex]!.id, messageIndex: attemptIndex }];
    assert.deepEqual((await extract()).context.practiceProblems, [{ problem, attempts }], "an open problem has no end");

    const dismissed = await dismissActive(id, active);
    const marker = dismissed.at(-1)!;
    const first = { problem, attempts, end: { kind: "dismissed", messageId: marker.id, messageIndex: dismissed.length - 1 } };
    const alone = await extract();
    assert.deepEqual(alone.messages, [marker], "the dismissal is the only new member");
    assert.deepEqual(alone.context.practiceProblems, [first]);

    await send(id, text, [call("first_pose", pose, "second-pose")]);
    const second = selectedPracticeHistoryOf(read(id).messages)!.active!;
    assert.ok(second.pluginProblem?.protocolVersion === 2);
    const finished = await send(id, reviewAttempt({ ...second, pluginProblem: second.pluginProblem }), [call("paired_close", close, "second-close"), fauxAssistantMessage("Done.")]);
    const batch = await extract(), list = batch.context.practiceProblems!;
    const canonical = selectedPracticeHistoryOf(finished)!.accepted[0]!;
    assert.equal(list.length, 2);
    assert.deepEqual(list[0], first, "an earlier batch's dismissal stays listed");
    assert.deepEqual(list[1], { problem: { problemId: second.pluginProblem.problemId, pluginId: owner, typeId: "first", contractVersion: 1, occurrence: second.occurrence, resultMessageIndex: second.messageIndex + 1, input: pose },
      attempts: canonical.attempts.map(({ messageId, messageIndex }) => ({ messageId, messageIndex })),
      end: { kind: "concluded", close: { typeId: "close", contractVersion: 1, occurrence: canonical.close.occurrence, resultMessageId: finished[canonical.resultMessageIndex]!.id, resultMessageIndex: canonical.resultMessageIndex, input: close } } });
    assert.equal(list[1]!.attempts.length, 1);
    const end = list[1]!.end!;
    assert.ok(end.kind === "concluded");
    for (const value of [list, list[0], list[0]!.end, list[0]!.attempts[0], end.close.input.payload, list[1]!.problem.input.payload]) assert.ok(Object.isFrozen(value));
    const plan = planRecordExtraction(captureRecordTranscript(finished), [], id, 1, owner);
    assert.ok(plan.batches.length > 1);
    assert.ok(plan.batches.every(item => item.context.practiceProblems === plan.batches[0]!.context.practiceProblems), "every batch in a run shares the list");
    assert.equal(problemsIn(finished, outside), undefined, "another plugin's record gets no list");
  } finally { for (const off of disposers.reverse()) off(); unload(); }
});

test("extraction lists no pose, attempt or end the host refused, and drops a run whose evidence became ambiguous", async () => {
  const { id, active, disposers } = await openForReview();
  try {
    const open = await send(id, reviewAttempt(active), [fauxAssistantMessage("Try once more.")]);
    const saved = await dismissActive(id, active);
    const poseIndex = saved.findIndex(message => message.lhPracticePose), attemptIndex = saved.findIndex(message => message.lhPracticeAttempt);
    const witness = saved[poseIndex]!, answer = saved[attemptIndex]!, marker = saved.at(-1)!;
    assert.ok(witness.role === "toolResult" && witness.lhPracticePose && answer.role === "custom");
    const summary = (messages: readonly LhMessage[]) => problemsIn(messages)?.map(({ attempts, end }) => [attempts.map(({ messageId }) => messageId), end?.kind]);
    const swap = (target: LhMessage, next: unknown) => saved.map(message => message === target ? next as LhMessage : message);
    assert.deepEqual(summary(saved), [[[answer.id], "dismissed"]]);
    assert.deepEqual(summary(swap(answer, { ...answer, details: { ...answer.details as object, processing: { result: 1, extra: 2 } } })), [[[], "dismissed"]], "malformed processing");
    assert.equal(summary(swap(saved[active.messageIndex]!, { ...saved[active.messageIndex]!, stopReason: "error" })), undefined, "orphan pose");
    assert.equal(summary(swap(witness, { ...witness, lhPracticePose: { ...witness.lhPracticePose, snapshot: { ...witness.lhPracticePose.snapshot, requiresProcessing: "yes" } } })), undefined, "unreadable pose");
    assert.deepEqual(summary(swap(marker, noId(marker))), [[[answer.id], undefined]], "refused dismissal");
    const { snapshot, occurrence: problem } = witness.lhPracticePose;
    const lookalike: LhMessage = { ...witness, id: "lookalike", toolCallId: "nobody", toolName: "paired_close", lhPracticePose: undefined,
      lhPracticeClose: { protocolVersion: 1, problemId: snapshot.problemId, problem, occurrence: { messageId: "nobody", contentIndex: 0, toolCallId: "nobody", toolName: "paired_close" },
        pluginId: owner, typeId: "close", contractVersion: 1, input: close, attemptIds: [answer.id] } };
    assert.deepEqual(summary([...saved.slice(0, -1), lookalike, marker]), [[[answer.id], "dismissed"]], "a lookalike close ends nothing");

    const current = (captured: readonly LhMessage[], next: readonly LhMessage[], recordOwner = owner) => recordTranscriptStillCurrent(captureRecordTranscript(captured), next, recordOwner);
    assert.ok(current(open, saved), "a later dismissal extends an open problem");
    assert.ok(current(open.slice(0, attemptIndex), open), "so does a later attempt");
    for (const target of [witness, answer, marker]) {
      assert.equal(current(saved, [...saved, duplicateOf(target)]), false);
      assert.ok(current(saved, [...saved, duplicateOf(target)], outside), "another plugin's record holds none of this evidence");
    }

    // An older native problem holds the slot, so nothing selected after it is admitted
    // until a repeated message id discredits it.
    const nativeCall: LhMessage = { ...fauxAssistantMessage([fauxToolCall("problem", { statement: "Native problem" }, { id: "native" })], { stopReason: "toolUse" }), id: "native-owner" };
    const nativeResult: LhMessage = { role: "toolResult", id: "native-result", toolCallId: "native", toolName: "problem", content: [{ type: "text", text: "Posed." }], details: undefined, isError: false, timestamp: 1 };
    const held = [nativeCall, nativeResult, ...saved];
    assert.equal(summary(held), undefined);
    const released = [...held, duplicateOf(nativeCall)];
    assert.deepEqual(summary(released), [[[answer.id], "dismissed"]]);
    assert.equal(current(held, released), false, "captured messages that become evidence end the run too");
    assert.ok(current(held, released, outside));
    assert.ok(current(held, [...held, { ...duplicateOf(nativeCall), id: "fresh" }]), "an ordinary append doesn't");
  } finally { for (const off of disposers.reverse()) off(); }
});

test("learner Markdown requires the selected pose marker, not a v2 snapshot under additive details", async () => {
  const { posed, disposers } = await openForReview();
  try {
    const witness = posed.at(-1)!;
    assert.ok(witness.role === "toolResult" && witness.lhPracticePose);
    assert.match(sessionMarkdown(posed, { learnerRecord: true }), /Public practice statement/);
    const { lhPracticePose: marker, ...withoutMarker } = witness;
    const unbound: LhMessage = JSON.parse(JSON.stringify({ ...withoutMarker, details: { pluginProblem: marker.snapshot } }));
    assert.doesNotMatch(sessionMarkdown([...posed.slice(0, -1), unbound], { learnerRecord: true }), /Public practice statement|PRIVATE-POSE-COMMITMENT/);
  } finally { for (const off of disposers.reverse()) off(); }
});

test("review: same-batch result cannot close a newly posed problem that was not yet saved", async () => {
  const { posed, active, disposers } = await openForReview();
  try {
    const witness = posed.at(-1)!;
    assert.ok(witness.role === "toolResult" && witness.lhPracticePose);
    const original = posed[active.messageIndex]!;
    assert.equal(original.role, "assistant");
    const { snapshot, occurrence: problem } = witness.lhPracticePose;
    const occurrence = { messageId: original.id, contentIndex: original.content.length, toolName: "paired_close", toolCallId: "same-batch-close" };
    const assistant: LhMessage = { ...original, content: [...original.content, fauxToolCall(occurrence.toolName, close, { id: occurrence.toolCallId })], lhPracticeCloseAttempts: [occurrence.contentIndex] };
    const result: LhMessage = { ...witness, id: "close-result", toolCallId: occurrence.toolCallId, toolName: occurrence.toolName, lhPracticePose: undefined,
      lhPracticeClose: { protocolVersion: 1, problemId: snapshot.problemId, problem, occurrence, pluginId: snapshot.pluginId,
        typeId: snapshot.conclude.typeId, contractVersion: snapshot.conclude.contractVersion, input: close, attemptIds: [] } };
    const malformed = [...posed.slice(0, active.messageIndex), assistant, ...posed.slice(active.messageIndex + 1), result];
    assert.equal(selectedPracticeHistoryOf(malformed)?.accepted.length, 0);
    assert.ok(activeProblemOf(malformed));
    assert.doesNotMatch(sessionMarkdown(malformed), /Public conclusion statement/);
  } finally { for (const off of disposers.reverse()) off(); }
});

test("review: removing the selected pair hides a still-registered closer and keeps exact Dismiss available", async () => {
  const { id, active, disposers } = await openForReview();
  try {
    disposers[0]!();
    disposers.push(selected(["second"]), ctx.registerProblemType({ ...problem("second", "second_pose"), availability: "selected" }));
    let offered: string[] = [];
    const updated = await send(id, reviewAttempt(active), [fauxAssistantMessage("No conclusion tool for the old problem.")], names => offered = names);
    assert.ok(activeProblemOf(updated));
    assertAdmittedAttempt(updated, true);
    assert.ok(!offered.includes("paired_close") && !offered.includes("second_pose"), offered.join(", "));
    const { problemId } = active.pluginProblem, { occurrence } = active;
    const dismissed = await dismissChat(new Request("http://fixture/dismiss", { method: "POST", body: JSON.stringify({ input: { type: "dismiss-problem", problemCallId: occurrence.toolCallId, selected: { problemId, occurrence } } }) }), { params: Promise.resolve({ id }) });
    assert.equal(dismissed.status, 200);
    const saved = read(id).messages, marker = saved.at(-1)!;
    assert.ok(marker.role === "custom" && marker.customType === "selected-practice-dismissed");
    assert.equal(activeProblemOf(saved), null);
    assertAdmittedAttempt(saved, true);
    assert.ok(activeProblemOf([...saved, duplicateOf(marker)]));
    assert.ok(activeProblemOf([...saved.slice(0, -1), noId(marker)]));
  } finally { for (const off of disposers.reverse()) off(); }
});

for (const additiveReplacement of [false, true]) test(`a saved closer survives ${additiveReplacement ? "an additive replacement" : "removal of its problem type"}`, async () => {
  const { id, active, disposers } = await openForReview();
  try {
    // Keep an unrelated runnable pair on the kind to prove the pending pose
    // suppresses competitors, not just the missing problem's own tool.
    disposers[0]!();
    disposers.push(selected(), ctx.registerProblemType({ ...problem("second", "second_pose"), availability: "selected" }));
    const attempt = reviewAttempt(active);
    const saved = await send(id, attempt, [fauxAssistantMessage("Try once more.")]);
    const admitted = selectedPracticeHistoryOf(saved)!.attempts;
    assert.equal(admitted.length, 1);
    disposers[1]!();
    if (additiveReplacement) disposers.push(ctx.registerProblemType(problem("first", "additive_pose")));

    const refused = await handleChatRequest(new Request("http://fixture/api/chat", { method: "POST",
      body: JSON.stringify({ chatId: id, input: { ...attempt, submission: "Must not be accepted" } }) }), () => assert.fail("An unavailable problem must not start a submission turn"));
    assert.equal(refused.status, 400);
    assert.deepEqual(await refused.json(), { error: "Problem unavailable" });
    assert.deepEqual(read(id).messages, saved);

    const onlyMatchingCloser = (names: string[]) => {
      assert.ok(names.includes("paired_close"));
      for (const name of ["problem", "conclude", "first_pose", "second_pose", "additive_pose"]) assert.ok(!names.includes(name), name);
    };
    const stillOpen = await send(id, { type: "text", text: "Review the saved attempt." }, [call("conclude", {
      outcome: "solved", verdict: "Wrong tool", rung: null, missClass: null, retest: false,
    }, "native-try"), fauxAssistantMessage("Still open.")], onlyMatchingCloser);
    assert.equal(problemInputForConclude(stillOpen, "native-try"), undefined);
    assert.equal(activeProblemOf(stillOpen)?.pluginProblem?.problemId, active.pluginProblem.problemId);
    assert.equal(selectedPracticeHistoryOf(stillOpen)?.accepted.length, 0);

    const closed = await send(id, { type: "text", text: "Close the saved problem." }, [call("paired_close", close), fauxAssistantMessage("Done.")], onlyMatchingCloser);
    assert.equal(activeProblemOf(closed), null);
    const [canonical] = selectedPracticeHistoryOf(closed)!.accepted;
    assert.ok(canonical);
    assert.deepEqual(canonical.close.problem, active.occurrence);
    assert.deepEqual(canonical.close.attemptIds, [admitted[0]!.messageId]);
    assert.deepEqual(canonical.attempts, admitted);
  } finally { for (const off of disposers.reverse()) off(); }
});

test("review: malformed selected attempt is not counted by saved fold", async () => {
  const { id, active, disposers } = await openForReview();
  try {
    const saved = await send(id, reviewAttempt(active), [fauxAssistantMessage("Keep going.")]);
    const attempt = saved.find(message => message.lhPracticeAttempt)!;
    assert.ok(attempt.role === "custom" && attempt.customType === "plugin-problem-submission");
    const invalid = saved.map(message => message === attempt ? { ...attempt, details: { ...attempt.details as object, submission: 345 } } : message);
    assert.equal(selectedPracticeHistoryOf(saved)?.attempts.length, 1);
    assert.equal(selectedPracticeHistoryOf(invalid)?.attempts.length, 0);
    assertAdmittedAttempt(invalid, false);
  } finally { for (const off of disposers.reverse()) off(); }
});

for (const missing of [false, true]) test(missing ? "an untagged submission for a real selected pose remains hidden" : "review: a wrong selected attempt occurrence is not shown in public and side lessons", async () => {
  const { id, active, disposers } = await openForReview();
  try {
    const saved = await send(id, reviewAttempt(active), [fauxAssistantMessage("Keep going.")]);
    const invalid = saved.map(message => {
      if (!message.lhPracticeAttempt) return message;
      const { lhPracticeAttempt, ...untagged } = message;
      return missing ? untagged : { ...untagged, lhPracticeAttempt: { ...lhPracticeAttempt, contentIndex: 2 } };
    });
    assert.equal(selectedPracticeHistoryOf(invalid)?.attempts.length, 0);
    assertAdmittedAttempt(invalid, false);
    assert.doesNotMatch(sessionMarkdown(invalid), /Actual attempt/);
  } finally { for (const off of disposers.reverse()) off(); }
});

test("review: additive submission isn't reclassified by an unrelated malformed surviving pose annotation", async () => {
  const clearKind = ctx.registerSessionKind({ id: "selected", label: "Legacy practice", shape: "practice", prompts: { practice: "Old prompt" } });
  const clearProblem = ctx.registerProblemType(problem("first", "additive_pose"));
  try {
    const id = await start();
    const posed = await send(id, text, [call("additive_pose", { ...pose, mode: "recall", modelSolution: "Old model solution" })]);
    const active = activeProblemOf(posed)!;
    assert.ok(active.pluginProblem?.protocolVersion === 1);
    const { problemId } = active.pluginProblem;
    const owner = posed.find(message => message.role === "assistant")!;
    const occurrence = { messageId: owner.id, toolName: "additive_pose", toolCallId: active.toolCallId, contentIndex: 0 };
    const history = await send(id, { type: "plugin-problem-submission", problemId, occurrence, submission: "Unchanged additive submission", thinking: "Unchanged additive notes" }, [fauxAssistantMessage("Keep going.")]);
    const malformedPose = { id: "malformed-selected-append", role: "user", content: "Unrelated follow-up", timestamp: 1,
      lhPracticePose: { snapshot: { protocolVersion: 2, problemId } } } as unknown as LhMessage;
    const tagged = history.map(message => message.role === "custom" && message.customType === "plugin-problem-submission" ? { ...message, lhPracticeAttempt: occurrence } : message);
    const projections = [sessionMarkdown, sideChatLessonDocument, (messages: LhMessage[]) => JSON.stringify(projectView(messages))];
    for (const output of projections) {
      assert.match(output(history), /Unchanged additive notes/);
      assert.match(output([...history, malformedPose]), /Unchanged additive notes/);
      assert.doesNotMatch(output([...tagged, malformedPose]), /Unchanged additive notes/);
    }
  } finally { clearProblem(); clearKind(); }
});

test("review: numeric saved assistant identity cannot own a selected pose", async () => {
  const { posed, active, disposers } = await openForReview();
  try {
    const badId = 42 as unknown as string;
    const bad = posed.map((message, index) => index === active.messageIndex ? { ...message, id: badId } : message.lhPracticePose
      ? { ...message, lhPracticePose: { ...message.lhPracticePose, occurrence: { ...message.lhPracticePose.occurrence, messageId: badId } } } : message);
    assert.equal(activeProblemOf(bad), null);
  } finally { for (const off of disposers.reverse()) off(); }
});

test("selected processor returns and throws private data without publishing it in the learner record", async () => {
  const { id, active, disposers } = await openForReview(({ input, submission }) => {
    if (submission === "throw") throw new Error(input.payload.committed);
    return input.payload.committed;
  });
  try {
    await send(id, reviewAttempt(active), [fauxAssistantMessage("First attempt saved.")]);
    const saved = await send(id, { ...reviewAttempt(active), submission: "throw" }, [fauxAssistantMessage("Second attempt saved.")]);
    assert.deepEqual(selectedPracticeHistoryOf(saved)?.attempts.map(attempt => attempt.data.processing),
      [{ result: pose.payload.committed }, { error: pose.payload.committed }]);
    const learnerRecord = sessionMarkdown(saved, { learnerRecord: true });
    assert.match(learnerRecord, /Actual attempt/);
    assert.match(learnerRecord, /throw/);
    assert.doesNotMatch(learnerRecord, /PRIVATE-POSE-COMMITMENT|processing/);
    const marker = saved.find(message => message.lhPracticeAttempt)!;
    assert.equal(marker.role, "custom");
    const { lhPracticeAttempt: _, ...untagged } = marker;
    const additive: LhMessage = { ...untagged, details: { ...untagged.details as object, problemId: "additive-control" } };
    assert.match(sessionMarkdown([...saved, additive], { learnerRecord: true }), /"processing": \{\n\s*"result": "PRIVATE-POSE-COMMITMENT"/);
  } finally { for (const off of disposers.reverse()) off(); }
});

test("review: ambiguously identified result cannot pose or close the selected slot", async () => {
  const { id, posed, active, disposers } = await openForReview();
  try {
    const poseResult = posed.at(-1)!;
    assert.ok(poseResult.lhPracticePose);
    assert.equal(activeProblemOf([...posed, duplicateOf(poseResult)]), null);
    assert.equal(activeProblemOf([...posed.slice(0, -1), noId(poseResult)]), null);
    const settled = await send(id, reviewAttempt(active), [call("paired_close", close), fauxAssistantMessage("Done.")]);
    const accepted = selectedPracticeHistoryOf(settled)!.accepted[0]!;
    assertAdmittedAttempt(settled, true);
    const result = settled[accepted.resultMessageIndex]!;
    for (const invalid of [[...settled, duplicateOf(result)], settled.map(message => message === result ? noId(result) : message)]) {
      assert.equal(selectedPracticeHistoryOf(invalid)?.accepted.length, 0);
      assert.ok(activeProblemOf(invalid));
    }
  } finally { for (const off of disposers.reverse()) off(); }
});

test("review: failed close save does not release the durable slot or duplicate a subsequent conclusion", async t => {
  const { id, active, disposers } = await openForReview();
  const append = stores.chatStore.saveMessages;
  try {
    const pending = reviewAttempt(active);
    const fail = t.mock.method(stores.chatStore, "saveMessages", (chatId: string, messages: LhMessage[], options?: Parameters<typeof append>[2]) => {
      if (chatId === id && messages.some(message => message.lhPracticeClose)) throw Error("Synthetic disk error before atomic replace");
      return append(chatId, messages, options);
    });
    const afterFailure = await send(id, pending, [call("paired_close", close), fauxAssistantMessage("Done but not durable.")]);
    assert.ok(fail.mock.callCount() > 0);
    assert.equal(selectedPracticeHistoryOf(afterFailure)?.accepted.length, 0);
    assert.ok(activeProblemOf(afterFailure));
    const diskMessages = JSON.parse(fs.readFileSync(path.join(root, "data", "chats", `${id}.json`), "utf8")).messages as LhMessage[];
    assert.equal(selectedPracticeHistoryOf(diskMessages)?.active?.pluginProblem?.problemId, active.pluginProblem.problemId);
    fail.mock.restore();
    const recovered = await send(id, { ...pending, submission: "Retry after failed save" }, [call("paired_close", close), fauxAssistantMessage("Saved.")]);
    assert.equal(selectedPracticeHistoryOf(recovered)?.accepted.length, 1);
    assert.equal(activeProblemOf(recovered), null);
  } finally { for (const off of disposers.reverse()) off(); }
});

test("review: reopening disk and disabling the owner do not alter the pending problem", async () => {
  const { id, active, disposers } = await openForReview();
  try {
    const pathOnDisk = path.join(root, "data", "chats", `${id}.json`);
    const initialBytes = fs.readFileSync(pathOnDisk);
    const reopened = JSON.parse(initialBytes.toString()).messages as LhMessage[];
    assert.equal(selectedPracticeHistoryOf(reopened)?.active?.pluginProblem?.problemId, active.pluginProblem.problemId);
    await host.setEnabled(owner, false);
    assert.equal(classifyChatSessionKind(read(id), host).status, "unavailable");
    assert.ok(activeProblemOf(read(id).messages));
    assert.deepEqual(fs.readFileSync(pathOnDisk), initialBytes);
  } finally {
    for (const off of disposers.reverse()) off();
    await host.setEnabled(owner, true);
    ctx = await host.call(owner, "context") as PluginBackendContext;
  }
});

test("selected practice runs owner pairs alongside native defaults; only an exact acknowledged close ends the saved pose", async () => {
  const offKind = selected();
  const offForeign = other.registerProblemType({ ...problem("first", "foreign_selected"), availability: "selected" });
  const offAdditive = other.registerProblemType(problem("foreign", "foreign_additive"));
  const offOwnAdditive = ctx.registerProblemType(problem("first", "own_additive"));
  const offClose = ctx.registerConcludeType(conclusion("close", "paired_close"));
  try {
    assert.equal((await post()).status, 400, "same type of another owner and an additive same-owner type are not selectable");
    offOwnAdditive();
    const offOne = ctx.registerProblemType({ ...problem("first", "first_pose"), availability: "selected" });
    try {
      const id = await start(); // second type is absent, but at least one pair can run
      const offTwo = ctx.registerProblemType({ ...problem("second", "second_pose"), availability: "selected" });
      try {
        assert.deepEqual(read(id).sessionKindBinding, { shape: "practice", lifecycle: "selected" });
        const native = host.agentContributions({ chatId: "native", agent: "practice", sessionKindId: "practice" }, []);
        assert.deepEqual(native.problemTypes?.filter(item => item.pluginId === owner || item.pluginId === outside).map(item => item.definition.id), ["foreign"]);
        const posed = await send(id, text, [fauxAssistantMessage([fauxToolCall("first_pose", { ...pose, target: ["not-allowed"] }, { id: "injected" }),
          fauxToolCall("first_pose", pose, { id: "reused" })], { stopReason: "toolUse" })], names => {
          for (const name of ["problem", "conclude", "first_pose", "second_pose", "paired_close"]) assert.ok(names.includes(name), `${name}: ${names.join(", ")}`);
          assert.equal(names.filter(name => name === "paired_close").length, 1);
          assert.ok(!names.includes("foreign_additive") && !names.includes("foreign_selected"));
        });
        const active = selectedPracticeHistoryOf(posed)?.active;
        assert.ok(active?.pluginProblem?.protocolVersion === 2, JSON.stringify(posed));
        assert.deepEqual(active.pluginProblem.input, pose);
        assert.equal(active.occurrence.toolCallId, "reused");
        assert.equal(active.pluginProblem.conclude.typeId, "close");
        assert.ok(posed.some(m => m.role === "toolResult" && m.toolCallId === "injected" && m.isError));
        assert.doesNotMatch(JSON.stringify(projectView(posed)), /PRIVATE-POSE-COMMITMENT/);
        const attempt = { type: "plugin-problem-submission", problemId: active.pluginProblem.problemId, occurrence: active.occurrence, submission: "Attempt one" };
        const first = await send(id, attempt, [fauxAssistantMessage("Try once more.")]);
        assert.ok(activeProblemOf(first));
        assert.equal(selectedPracticeHistoryOf(first)?.attempts.length, 1);
        const last = await send(id, { ...attempt, submission: "Attempt two" }, [fauxAssistantMessage([
          fauxToolCall("conclude", { verdict: "Wrong tool" }, { id: "native-try" }),
          fauxToolCall("paired_close", { ...close, payload: { privateAssessment: "bad" } }, { id: "bad-close" }),
          fauxToolCall("paired_close", close, { id: "reused" }),
        ], { stopReason: "toolUse" }), fauxAssistantMessage("Ready for another problem.")], names => {
          assert.ok(names.includes("paired_close"));
          for (const name of ["problem", "conclude", "first_pose", "second_pose"]) assert.ok(!names.includes(name), name);
        });
        assert.equal(activeProblemOf(last), null);
        assert.equal(problemInputForConclude(last, "native-try"), undefined);
        assert.equal(selectedPracticeHistoryOf(last)?.accepted.length, 1);
        const canonical = selectedPracticeHistoryOf(last)!.accepted[0]!;
        assert.notEqual(canonical.close.occurrence.toolCallId, "reused");
        assert.deepEqual(canonical.close.problem, active.occurrence);
        assert.deepEqual(canonical.close.input, close);
        assert.deepEqual(canonical.attempts.map(entry => entry.data.submission), ["Attempt one", "Attempt two"]);
        assert.deepEqual(canonical.close.attemptIds, canonical.attempts.map(entry => entry.messageId));
        assert.ok(last.some(m => m.role === "assistant" && m.content.some(block => block.type === "text" && block.text === "Ready for another problem.")), "close does not terminate the turn");
        for (const output of [JSON.stringify(projectView(last)), sessionMarkdown(last), sideChatLessonDocument(last)]) {
          assert.match(output, /Public practice statement/);
          assert.match(output, /Public conclusion statement/);
          assert.doesNotMatch(output, /PRIVATE-POSE-COMMITMENT|privateAssessment/);
        }
        // Same physical call and otherwise clean result, but no host ACK, never concludes.
        const witness = last[canonical.resultMessageIndex]!;
        const { lhPracticeClose: _witness, ...ordinary } = witness;
        const lookalike = last.map(m => m === witness ? ordinary : m) as LhMessage[];
        assert.ok(activeProblemOf(lookalike));
        const repeated = [...last.slice(0, canonical.resultMessageIndex + 1), { ...witness, id: "duplicate-ack" }, ...last.slice(canonical.resultMessageIndex + 1)];
        assert.ok(activeProblemOf(repeated));
        assert.doesNotMatch(JSON.stringify(projectView(lookalike)), /Public conclusion statement|privateAssessment/);
      } finally { offTwo(); }
    } finally { offOne(); }
  } finally { offKind(); offForeign(); offAdditive(); offOwnAdditive(); offClose(); }
});

test("a revoked or incompatible selected closer cannot publish; native poses and conclusions still pair normally", async () => {
  const offKind = selected(["first"]);
  const offProblem = ctx.registerProblemType({ ...problem("first", "first_pose"), availability: "selected" });
  const registerClose = () => ctx.registerConcludeType(conclusion("close", "paired_close"));
  let offClose = registerClose();
  try {
    const id = await start();
    const nativePose = { statement: "Native statement", mode: "recall", modelSolution: "Native solution" };
    await send(id, text, [call("problem", nativePose, "native-pose")]);
    const native = await send(id, { type: "thinking", problemCallId: "native-pose", text: "Thinking" }, [call("conclude", { outcome: "solved", verdict: "Done", rung: null, missClass: null, retest: false }, "native-close"), fauxAssistantMessage("Done.")]);
    assert.equal(activeProblemOf(native), null);
    assert.equal(problemInputForConclude(native, "native-close")?.modelSolution, nativePose.modelSolution);
    const posed = await send(id, text, [call("first_pose", pose)]);
    const active = selectedPracticeHistoryOf(posed)?.active;
    assert.ok(active?.pluginProblem?.protocolVersion === 2);
    const attempt = { type: "plugin-problem-submission", problemId: active.pluginProblem.problemId, occurrence: active.occurrence, submission: "Attempt" };
    const revoked = await send(id, attempt, [call("paired_close", close), () => { offClose(); return fauxAssistantMessage("Transport has delivered the local result."); }]);
    assert.equal(selectedPracticeHistoryOf(revoked)?.accepted.length, 0);
    assert.ok(activeProblemOf(revoked), "owner scope must survive all the way to canonical save");
    offClose = ctx.registerConcludeType({ ...conclusion("close", "paired_close"), conclusionSchema: Type.String() });
    const incompatible = await send(id, attempt, [fauxAssistantMessage("The older assessment is still pending.")], names => assert.ok(!names.includes("paired_close")));
    assert.ok(activeProblemOf(incompatible));
    offClose(); offClose = registerClose();
    const closes = await send(id, attempt, [call("paired_close", close), fauxAssistantMessage("Done.")]);
    assert.equal(selectedPracticeHistoryOf(closes)?.accepted.length, 1);
    assert.equal(activeProblemOf(closes), null);
    assert.equal(problemInputForConclude(closes, "native-close")?.modelSolution, nativePose.modelSolution, "the native reveal stays bound after a selected lifecycle is appended");
  } finally { offKind(); offProblem(); offClose(); }
});

test("selected dismissal targets a saved occurrence without calling the plugin or synthesizing a close", async () => {
  const disposers = [selected(["first"], { problem: false }), ctx.registerProblemType({ ...problem("first", "first_pose"), availability: "selected" }),
    ctx.registerConcludeType(conclusion("close", "paired_close"))];
  try {
    const id = await start();
    const posed = await send(id, text, [call("first_pose", pose)], names => {
      assert.ok(!names.includes("problem") && !names.includes("conclude"));
    });
    const active = selectedPracticeHistoryOf(posed)?.active;
    assert.ok(active?.pluginProblem?.protocolVersion === 2);
    const { occurrence } = active, { problemId } = active.pluginProblem;
    disposers[2]!();
    const dismiss = (input: unknown) => dismissChat(new Request("http://fixture/dismiss", { method: "POST", body: JSON.stringify({ input }) }), { params: Promise.resolve({ id }) });
    const input = { type: "dismiss-problem", problemCallId: occurrence.toolCallId };
    assert.equal((await dismiss(input)).status, 400);
    assert.equal((await dismiss({ ...input, selected: { occurrence: { ...occurrence, contentIndex: 1 }, problemId } })).status, 400);
    assert.equal((await dismiss({ ...input, selected: { occurrence, problemId } })).status, 200);
    const { messages } = read(id);
    assert.equal(activeProblemOf(messages), null);
    assert.equal(endsInDismissal(messages), true);
    assert.deepEqual(selectedPracticeHistoryOf(messages)?.accepted, []);
    assert.match(JSON.stringify(toLlmMessages(messages)), /dismissed the active practice problem/);
    assert.doesNotMatch(JSON.stringify(projectView(messages)), /PRIVATE-POSE-COMMITMENT|Public conclusion statement/);
  } finally { for (const unregister of disposers.reverse()) unregister(); }
});
