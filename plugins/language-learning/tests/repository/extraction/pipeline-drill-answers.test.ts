// Drill, listening, slow-playback, unprompted-use and first-answer-only answers.
import assert from "node:assert/strict";
import { it } from "node:test";
import type { ChatRecord } from "learnharness-plugin-api";
import { dueItems, ladderPlace, nextHeard } from "../../../src/repository/tools.ts";
import { EXTRACT_INSTRUCTIONS } from "../../../src/repository/extraction/workers/extract.ts";
import { fakeConclude, fakePose, fakeSubmit, withFakeType } from "../questions/fake-practice-type.ts";
import { PRACTICE, harness, user, teacher, freeRecall, bounds } from "./pipeline-harness.ts";
import { posed, concluded, dismissed, occurrence } from "../practice-messages.ts";

it("takes modality and task of a drill's items from the drill's form, not from the extractor", async t => {
  const h = await harness([], (def, given) => {
    if (def === "extract-v1") return { items: [
      // The extractor guesses "read" and "free_recall" for a hear_type drill; the declared item takes the form's values.
      { id: given.candidateIds[0], basis: "tested", observations: [{ message_id: "s1", modality: "read", task: "free_recall", help: "none", outcome: "right", used_form: "米饭", quote: "一碗米饭" }] },
      // A new word declared by form on the drill takes them too.
      { kind: "word", form: "碗", meaning: "bowl", basis: "tested", observations: [{ message_id: "s1", modality: "wrote", task: "free_recall", help: "none", outcome: "right", used_form: "碗", quote: "一碗" }] },
      // A word the drill did not test keeps what the extractor said.
      { kind: "word", form: "我", meaning: "I", basis: "tested", observations: [{ message_id: "s1", modality: "wrote", task: "unprompted", help: "none", outcome: "right", used_form: "我", quote: "我要" }] },
    ] };
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  });
  t.after(h.dispose);
  const { itemIds: [rice] } = await h.store.saveBatch("old", "x1", [{ ref: "a", language: "es", kind: "word", form: "米饭", form_key: "米饭", meaning: "rice" }], [
    { ...freeRecall("x1", "米饭"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "a" } as never,
  ]);
  const input = { statement: "Listen and type what you hear.", payload: { form: "hear_type", target: [{ id: rice }, { form: "碗" }], audio: { text: "我要一碗米饭", language: "zh" }, modelSolution: "我要一碗米饭" } };
  const envelope = { kind: "plugin-problem-submission", problemId: "pp1", pluginId: "language-learning", typeId: "drill", contractVersion: 1,
    submission: { status: "answered", text: "我要一碗米饭", playbackRates: [1] }, thinking: "", processing: { result: { form: "hear_type", modality: "heard", task: "cued_recall" } }, submittedAt: "2026-11-18T00:00:00Z" };
  h.record.kind = PRACTICE as never;
  h.record.messages = [
    { id: "a1", role: "assistant", content: [{ type: "toolCall", id: "c1", name: "drill", arguments: input }], stopReason: "toolUse", timestamp: 1 },
    { id: "r1", role: "toolResult", toolCallId: "c1", toolName: "drill", content: [], isError: false, timestamp: 1,
      ...posed({ protocolVersion: 1, problemId: "pp1", pluginId: "language-learning", typeId: "drill", label: "Drill", contractVersion: 1, input }) },
    { id: "s1", role: "custom", customType: "plugin-problem-submission", content: JSON.stringify(envelope), display: true, details: envelope, timestamp: 1_763_200_000_000 },
    ...concluded("pp1", { outcome: "solved", verdict: "Right.", rung: null, missClass: null }, { call: "a2", result: "r2", toolCall: "k1" }, 2),
    teacher("a3", "对。"),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  assert.match(h.calls[0]!.prompt, new RegExp(`\\[${rice}\\] 米饭 \\(word\\): rice\\. Found as: declared in \\[c1\\]`));
  const latest = (form: string) => { const item = h.store.itemSummaries("es").find(i => i.form === form)!; return h.store.allObservations(item.id)[0]!; }; // newest first
  assert.deepEqual([latest("米饭").modality, latest("米饭").task], ["heard", "cued_recall"]);
  // On a hear_type drill the extractor's "wrote" stands: the learner wrote the language.
  assert.deepEqual([latest("碗").modality, latest("碗").task], ["wrote", "cued_recall"]);
  assert.deepEqual([latest("我").modality, latest("我").task], ["wrote", "unprompted"]);
  // The drill's form is saved with the declared items' observations only.
  assert.deepEqual([latest("米饭").question_form, latest("碗").question_form, latest("我").question_form], ["hear_type", "hear_type", null]);
});

it("takes a hear_type drill's modality from the extractor: written in the language is wrote and teaches the spelling the extractor marks, a typed meaning is heard and teaches none", async t => {
  const h = await harness([], (def, given) => {
    if (def === "extract-v1") return { items: [{ id: given.candidateIds[0], basis: "tested", observations: [
      { message_id: "s1", modality: "wrote", task: "cued_recall", help: "none", outcome: "right", used_form: "我要一碗麵", quote: "我要一碗麵", spelling: true },
      { message_id: "s2", modality: "heard", task: "cued_recall", help: "none", outcome: "right", used_form: "I want a bowl of noodles", quote: "I want a bowl of noodles" },
    ] }] };
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  });
  t.after(h.dispose);
  const { itemIds: [mian] } = await h.store.saveBatch("old", "x1", [{ ref: "a", language: "es", kind: "expression", form: "我要一碗面", form_key: "我要一碗面", meaning: "I want a bowl of noodles" }], [
    { ...freeRecall("x1", "我要一碗面"), modality: "read", task: "options", claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "a" } as never,
  ]);
  const drill = (n: number, text: string) => {
    const input = { statement: "Listen and type what you hear, or what it means.", payload: { form: "hear_type", target: [{ id: mian }], audio: { text: "我要一碗面", language: "zh" }, modelSolution: "我要一碗面" } };
    const envelope = { kind: "plugin-problem-submission", problemId: `pp${n}`, pluginId: "language-learning", typeId: "drill", contractVersion: 1,
      submission: { status: "answered", text, playbackRates: [1] }, thinking: "", processing: { result: { form: "hear_type", modality: "heard", task: "cued_recall" } }, submittedAt: "2026-11-18T00:00:00Z" };
    return [
      { id: `a${n}`, role: "assistant", content: [{ type: "toolCall", id: `c${n}`, name: "drill", arguments: input }], stopReason: "toolUse", timestamp: n },
      { id: `r${n}`, role: "toolResult", toolCallId: `c${n}`, toolName: "drill", content: [], isError: false, timestamp: n,
        ...posed({ protocolVersion: 1, problemId: `pp${n}`, pluginId: "language-learning", typeId: "drill", label: "Drill", contractVersion: 1, input }) },
      { id: `s${n}`, role: "custom", customType: "plugin-problem-submission", content: JSON.stringify(envelope), display: true, details: envelope, timestamp: 1_763_200_000_000 + n },
      ...concluded(`pp${n}`, { outcome: "solved", verdict: "Right.", rung: null, missClass: null }, { call: `k${n}`, result: `kr${n}`, toolCall: `kc${n}` }, n),
      teacher(`t${n}`, "对。"),
    ];
  };
  h.record.kind = PRACTICE as never;
  h.record.messages = [...drill(1, "我要一碗麵"), ...drill(2, "I want a bowl of noodles")] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const byMessage = new Map(h.store.allObservations(mian!).map(o => [o.message_id, o]));
  assert.deepEqual([byMessage.get("s1")!.modality, byMessage.get("s1")!.question_form], ["wrote", "hear_type"]);
  assert.deepEqual([byMessage.get("s2")!.modality, byMessage.get("s2")!.question_form], ["heard", "hear_type"]);
  assert.deepEqual(h.store.aliases(mian!), ["我要一碗麵"], "only the answer written in the language teaches a spelling");
  assert.equal(bounds(h.store, mian!).highest, "understands", "a hear_type answer asks for no written recall, so the ceiling is not produces");
  assert.deepEqual(nextHeard(h.store.datedAttempts(mian!), h.store.reliableSince()), { modality: "heard", task: "cued_recall", form: "hear_type" }, "both answers pass hear_type, which is not reliable yet: it stays there");
});

it("saves an answer given after slow playback as hinted where the extractor says none; the extractor cannot overrule it", async t => {
  const h = await harness([], (def, given) => {
    if (def === "extract-v1") return { items: [{ id: given.candidateIds[0], basis: "tested", observations: [
      { message_id: "s1", modality: "heard", task: "cued_recall", help: "none", outcome: "right", used_form: "米饭", quote: "米饭" },
      { message_id: "s2", modality: "heard", task: "cued_recall", help: "none", outcome: "right", used_form: "米饭", quote: "米饭" },
    ] }] };
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  });
  t.after(h.dispose);
  const { itemIds: [rice] } = await h.store.saveBatch("old", "x1", [{ ref: "a", language: "es", kind: "word", form: "米饭", form_key: "米饭", meaning: "rice" }], [
    { ...freeRecall("x1", "米饭"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "a" } as never,
  ]);
  const drill = (n: number, rates: number[]) => {
    const input = { statement: "Listen and type what you hear.", payload: { form: "hear_type", target: [{ id: rice }], audio: { text: "米饭", language: "zh" }, modelSolution: "米饭" } };
    const envelope = { kind: "plugin-problem-submission", problemId: `pp${n}`, pluginId: "language-learning", typeId: "drill", contractVersion: 1,
      submission: { status: "answered", text: "米饭", playbackRates: rates }, thinking: "", processing: { result: { form: "hear_type", modality: "heard", task: "cued_recall", playbackRates: rates, slowPlaybackUsed: rates.includes(0.75) } }, submittedAt: "2026-11-18T00:00:00Z" };
    return [
      { id: `a${n}`, role: "assistant", content: [{ type: "toolCall", id: `c${n}`, name: "drill", arguments: input }], stopReason: "toolUse", timestamp: n },
      { id: `r${n}`, role: "toolResult", toolCallId: `c${n}`, toolName: "drill", content: [], isError: false, timestamp: n,
        ...posed({ protocolVersion: 1, problemId: `pp${n}`, pluginId: "language-learning", typeId: "drill", label: "Drill", contractVersion: 1, input }) },
      { id: `s${n}`, role: "custom", customType: "plugin-problem-submission", content: JSON.stringify(envelope), display: true, details: envelope, timestamp: 1_763_200_000_000 + n },
      ...concluded(`pp${n}`, { outcome: "solved", verdict: "Right.", rung: null, missClass: null }, { call: `k${n}`, result: `kr${n}`, toolCall: `kc${n}` }, n),
      teacher(`t${n}`, "对。"),
    ];
  };
  h.record.kind = PRACTICE as never;
  h.record.messages = [...drill(1, [0.75, 1]), ...drill(2, [1])] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const help = new Map(h.store.allObservations(rice!).map(o => [o.message_id, o.help]));
  assert.equal(help.get("s1"), "hinted", "slow playback makes the answer helped");
  assert.equal(help.get("s2"), "none", "normal speed stays as the extractor says");
});

it("records nothing from a drill whose audio was unavailable, even when the learner wrote thinking", async t => {
  const h = await harness([], (def, given) => {
    if (def === "extract-v1") return { items: [{ id: given.candidateIds[0], basis: "tested", observations: [{ message_id: "s1", modality: "heard", task: "cued_recall", help: "none", outcome: "right", used_form: "米饭", quote: "米饭" }] }] };
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  });
  t.after(h.dispose);
  const { itemIds: [rice] } = await h.store.saveBatch("old", "x1", [{ ref: "a", language: "es", kind: "word", form: "米饭", form_key: "米饭", meaning: "rice" }], [
    { ...freeRecall("x1", "米饭"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "a" } as never,
  ]);
  const input = { statement: "Listen and type what you hear.", payload: { form: "hear_type", target: [{ id: rice }], audio: { text: "我要一碗米饭", language: "zh" }, modelSolution: "我要一碗米饭" } };
  const envelope = { kind: "plugin-problem-submission", problemId: "pp1", pluginId: "language-learning", typeId: "drill", contractVersion: 1,
    submission: { status: "audio_unavailable" }, thinking: "I think it said 米饭", processing: { result: { outcome: "audio_unavailable" } }, submittedAt: "2026-11-18T00:00:00Z" };
  h.record.kind = PRACTICE as never;
  h.record.messages = [
    { id: "a1", role: "assistant", content: [{ type: "toolCall", id: "c1", name: "drill", arguments: input }], stopReason: "toolUse", timestamp: 1 },
    { id: "r1", role: "toolResult", toolCallId: "c1", toolName: "drill", content: [], isError: false, timestamp: 1,
      ...posed({ protocolVersion: 1, problemId: "pp1", pluginId: "language-learning", typeId: "drill", label: "Drill", contractVersion: 1, input }) },
    { id: "s1", role: "custom", customType: "plugin-problem-submission", content: JSON.stringify(envelope), display: true, details: envelope, timestamp: 1_763_200_000_000 },
    dismissed("r2", "pp1", 2),
    teacher("a3", "Audio failed; let's move on."),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  assert.equal(h.calls.length, 0, "the extractor is never asked");
  assert.equal(h.store.allObservations(rice!).length, 1, "only the old observation");
});

const assessOk = (given: any) => ({ level: "recognizes", reason: "ok", cited_observation_ids: given.shownIds });

it("never remembers the English label a learner picked as a spelling of a Chinese word", async t => {
  const h = await harness([teacher("a1", "What does 你好 mean? A) Hello B) Thank you"), user("u1", "Hello"), teacher("a2", "Right!")], (def, given) => {
    if (def === "assess-v1") return assessOk(given);
    return { items: [{ kind: "word", form: "你好", meaning: "hello", basis: "tested",
      observations: [{ message_id: "u1", modality: "read", task: "options", help: "none", outcome: "right", used_form: "Hello", quote: "Hello" }] }] };
  });
  t.after(h.dispose);
  await h.deliver(undefined, { sessionKindId: "language-learning:zh-lesson" });
  assert.equal(h.pipeline.status.lastError, null);
  const nihao = h.store.itemByKey("zh", "你好");
  assert.ok(nihao, "the word is saved");
  assert.deepEqual(h.store.aliases(nihao.id), []);
  assert.deepEqual(h.store.itemsByAliasKeys("zh", ["hello"]), []);
  assert.deepEqual(h.store.allObservations(nihao.id).map(o => [o.task, o.outcome, o.used_form]), [["options", "right", "Hello"]]);
});

it("saves I don't know on a typed listening answer as the dont_know claim of the declared word", async t => {
  const marker = '(pressed "I don\'t know")';
  const h = await harness([], (def, given) => {
    if (def === "extract-v1") return { items: [{ id: given.candidateIds[0], basis: "self_report", observations: [{ message_id: "r1", claim: "dont_know", quote: marker }] }] };
    return { level: "unknown", reason: "Said they don't know it.", cited_observation_ids: given.shownIds };
  });
  t.after(h.dispose);
  const { itemIds: [cafe] } = await h.store.saveBatch("old", "x1", [{ ref: "a", language: "es", kind: "word", form: "café", form_key: "café", meaning: "coffee" }], [
    { ...freeRecall("x1", "café"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "a" } as never,
  ]);
  const payload = { target: [{ id: cafe }], audio: { text: "Quiero un café.", language: "es" }, format: "recall", correctAnswer: "I want a coffee." };
  h.record.messages = [
    { id: "a1", role: "assistant", content: [{ type: "toolCall", id: "c1", name: "listening_question", arguments: {} }], stopReason: "toolUse", timestamp: 1,
      lhQuestions: { "0": { questionId: "q1", pluginId: "language-learning", typeId: "listening", label: "Listening question", input: { question: "What does she want?", payload } } } },
    { id: "r1", role: "toolResult", toolCallId: "c1", toolName: "listening_question", content: [], isError: false, timestamp: 1_763_200_000_000,
      details: { kind: "plugin-question", questionId: "q1", pluginId: "language-learning", typeId: "listening", contractVersion: 1, answer: { status: "answered", dontKnow: true, playbackRates: [1] } } },
    teacher("a2", "Quiero un café: I want a coffee."),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  assert.equal(h.calls[0]!.input.evidence.r1, marker);
  const saved = h.store.allObservations(cafe!)[0]!;
  assert.deepEqual([saved.claim, saved.quote, saved.message_id], ["dont_know", marker, "r1"]);
});

it("saves a drill's \"I don't know\" on one word as that word's dont_know claim with no question type, and on several words saves nothing", async t => {
  const marker = '(pressed "I don\'t know")';
  const h = await harness([], (def, given) => {
    if (def === "extract-v1") return { items: given.evidence.s1 ? [{ id: given.candidateIds[0], basis: "self_report", observations: [{ message_id: "s1", claim: "dont_know", quote: marker }] }] : [] };
    return { level: "unknown", reason: "Said they don't know it.", cited_observation_ids: given.shownIds };
  });
  t.after(h.dispose);
  const { itemIds } = await h.store.saveBatch("old", "x1", ["当地", "碗", "杯", "米饭"].map((form, i) => ({ ref: `i${i}`, language: "es", kind: "word", form, form_key: form, meaning: form })),
    ["当地", "碗", "杯", "米饭"].map((form, i) => ({ ...freeRecall(`x${i}`, form), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: `i${i}` }) as never));
  const [dangdi, ...three] = itemIds;
  const drill = (n: number, target: object[], ts: number) => {
    const input = { statement: "Write the word for: local", payload: { form: "write_cued", target, modelSolution: "当地" } };
    const envelope = { kind: "plugin-problem-submission", problemId: `pp${n}`, pluginId: "language-learning", typeId: "drill", contractVersion: 1,
      submission: { status: "answered", dontKnow: true }, thinking: "", processing: { result: { form: "write_cued", modality: "wrote", task: "cued_recall", dontKnow: true } }, submittedAt: "2026-11-18T00:00:00Z" };
    return [
      { id: `a${n}`, role: "assistant", content: [{ type: "toolCall", id: `c${n}`, name: "drill", arguments: input }], stopReason: "toolUse", timestamp: ts },
      { id: `r${n}`, role: "toolResult", toolCallId: `c${n}`, toolName: "drill", content: [], isError: false, timestamp: ts,
        ...posed({ protocolVersion: 1, problemId: `pp${n}`, pluginId: "language-learning", typeId: "drill", label: "Drill", contractVersion: 1, input }) },
      { id: `s${n}`, role: "custom", customType: "plugin-problem-submission", content: JSON.stringify(envelope), display: true, details: envelope, timestamp: ts },
      teacher(`t${n}`, "当地 means local."),
      ...concluded(`pp${n}`, { outcome: "movedOn" }, { call: `k${n}`, result: `kr${n}`, toolCall: `kc${n}` }, ts),
    ];
  };
  h.record.kind = PRACTICE as never;
  h.record.messages = drill(1, [{ id: dangdi }], 1_763_200_000_000) as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  assert.equal(h.calls[0]!.input.evidence.s1, marker);
  const claim = h.store.allObservations(dangdi!).find(o => o.message_id === "s1")!;
  assert.deepEqual([claim.claim, claim.quote, claim.question_form, claim.question_type], ["dont_know", marker, "write_cued", null]);
  h.record.messages = [...h.record.messages, ...drill(2, three.map(id => ({ id })), 1_763_200_100_000)] as unknown as ChatRecord["messages"];
  await h.deliver(["a2", "r2", "s2", "t2", "k2", "kr2"]);
  assert.equal(h.pipeline.status.lastError, null);
  assert.ok(!h.calls.some(call => call.input?.evidence?.s2 !== undefined), "a press on several words is no evidence");
  for (const id of three) assert.ok(!h.store.allObservations(id!).some(o => o.message_id === "s2"), "and saves nothing");
});

it("saves a Listening or drill answer with the form and question type the code set; a claim saves no type; slow playback is still hinted", async t => {
  const marker = '(pressed "I don\'t know")';
  const h = await harness([], (def, given) => {
    if (def === "extract-v1") return { items: [
      { id: given.candidateIds[0], basis: "tested", observations: [
        // The extractor reads a meaning typed in English as a reading; the code's label makes it heard and puts it on the heard ladder.
        { message_id: "r1", modality: "read", task: "free_recall", help: "none", outcome: "right", used_form: "I want a coffee", quote: "I want a coffee" },
        { message_id: "r2", modality: "heard", task: "options", help: "none", outcome: "right", used_form: "Un café", quote: "Un café" },
        { message_id: "s1", modality: "read", task: "options", help: "none", outcome: "right", used_form: "coffee", quote: "coffee" },
      ] },
      { id: given.candidateIds[1], basis: "self_report", observations: [{ message_id: "r3", claim: "dont_know", quote: marker }] },
    ] };
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  });
  t.after(h.dispose);
  const { itemIds: [cafe, te] } = await h.store.saveBatch("old", "x1", [
    { ref: "a", language: "es", kind: "word", form: "café", form_key: "café", meaning: "coffee" }, { ref: "b", language: "es", kind: "word", form: "té", form_key: "té", meaning: "tea" }], [
    { ...freeRecall("x1", "café"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "a" } as never,
    { ...freeRecall("x2", "té"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "b" } as never,
  ]);
  const audio = { text: "Quiero un café.", language: "es" };
  const listen = (id: string, payload: object, answer: object, ts: number) => [
    { id: `a-${id}`, role: "assistant", content: [{ type: "toolCall", id, name: "listening_question", arguments: {} }], stopReason: "toolUse", timestamp: ts,
      lhQuestions: { "0": { questionId: `q-${id}`, pluginId: "language-learning", typeId: "listening", label: "Listening question", input: { question: "What does she want?", payload } } } },
    { id: `r${id.slice(1)}`, role: "toolResult", toolCallId: id, toolName: "listening_question", content: [], isError: false, timestamp: ts,
      details: { kind: "plugin-question", questionId: `q-${id}`, pluginId: "language-learning", typeId: "listening", contractVersion: 1, answer } },
    teacher(`t${id.slice(1)}`, "Bien."),
  ];
  const input = { statement: "Pick the meaning.", payload: { form: "read_pick", target: [{ id: cafe }], options: [{ label: "coffee" }, { label: "tea" }], correctAnswer: "coffee", modelSolution: "coffee" } };
  const envelope = { kind: "plugin-problem-submission", problemId: "pp1", pluginId: "language-learning", typeId: "drill", contractVersion: 1,
    submission: { status: "answered", choice: "coffee" }, thinking: "", processing: { result: { form: "read_pick", modality: "read", task: "options", correct: true } }, submittedAt: "2026-11-18T00:00:00Z" };
  h.record.messages = [
    ...listen("c1", { target: [{ id: cafe }], audio, format: "recall", correctAnswer: "I want a coffee." }, { status: "answered", text: "I want a coffee", playbackRates: [1] }, 1_763_200_000_000),
    ...listen("c2", { target: [{ id: cafe }], audio, format: "choice", options: [{ label: "Un café", value: "coffee" }, { label: "Un té" }], correctAnswer: "coffee" },
      { status: "answered", choice: "coffee", playbackRates: [0.75, 1] }, 1_763_200_000_100),
    ...listen("c3", { target: [{ id: te }], audio, format: "recall", correctAnswer: "Tea." }, { status: "answered", dontKnow: true, playbackRates: [1] }, 1_763_200_000_200),
    { id: "a4", role: "assistant", content: [{ type: "toolCall", id: "d1", name: "drill", arguments: input }], stopReason: "toolUse", timestamp: 1_763_200_000_300 },
    { id: "r4", role: "toolResult", toolCallId: "d1", toolName: "drill", content: [], isError: false, timestamp: 1_763_200_000_300,
      ...posed({ protocolVersion: 1, problemId: "pp1", pluginId: "language-learning", typeId: "drill", label: "Drill", contractVersion: 1, input }) },
    { id: "s1", role: "custom", customType: "plugin-problem-submission", content: JSON.stringify(envelope), display: true, details: envelope, timestamp: 1_763_200_000_400 },
    teacher("t4", "Bien."),
    ...concluded("pp1", { outcome: "solved" }, { call: "k4", result: "kr4", toolCall: "kc4" }, 1_763_200_000_500),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const byMessage = (item: number) => new Map(h.store.allObservations(item).map(o => [o.message_id, o]));
  const c = byMessage(cafe!);
  const typed = c.get("r1")!;
  assert.deepEqual([typed.modality, typed.task, typed.question_form, typed.question_type], ["heard", "cued_recall", "hear_type", "lesson"]);
  assert.deepEqual(ladderPlace(typed), { track: "heard", form: "hear_type" }, "on the heard ladder, not on write_cued");
  const picked = c.get("r2")!;
  assert.deepEqual([picked.modality, picked.task, picked.question_form, picked.question_type, picked.help], ["heard", "options", "hear_pick", "lesson", "hinted"], "slow playback is still hinted");
  const drill = c.get("s1")!;
  assert.deepEqual([drill.question_form, drill.question_type], ["read_pick", "drill"]);
  const claim = byMessage(te!).get("r3")!;
  assert.deepEqual([claim.claim, claim.question_form, claim.question_type], ["dont_know", "hear_type", null], "a claim carries the form as on a typed task, and no question type");
});

it("saves a word that a code-labelled answer did not declare as unprompted use with no form or type, never a pass; a claim on it stays a claim and a message with no test is unchanged", async t => {
  const h = await harness([], (def, given) => {
    if (def === "extract-v1") return { items: [
      { kind: "word", form: "碗", meaning: "bowl", basis: "tested", observations: [{ message_id: "s1", modality: "wrote", task: "cued_recall", help: "none", outcome: "right", used_form: "碗", quote: "一碗" }] },
      // The extractor also returns 菜单 from the drill's answer, as a free recall; the drill did not declare it.
      { kind: "word", form: "菜单", meaning: "menu", basis: "tested", observations: [{ message_id: "s1", modality: "wrote", task: "free_recall", help: "none", outcome: "right", used_form: "菜单", quote: "菜单" }] },
      { kind: "word", form: "汤", meaning: "soup", basis: "self_report", observations: [
        { message_id: "s1", claim: "dont_know", quote: "汤?" },
        // A chat line carries no test, so the extractor's task stands there.
        { message_id: "u1", modality: "wrote", task: "free_recall", help: "none", outcome: "right", used_form: "汤", quote: "我要汤" },
      ] },
    ] };
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  });
  t.after(h.dispose);
  const input = { statement: "Type the word for bowl.", payload: { form: "write_cued", target: [{ form: "碗" }], modelSolution: "碗" } };
  const envelope = { kind: "plugin-problem-submission", problemId: "pp1", pluginId: "language-learning", typeId: "drill", contractVersion: 1,
    submission: { status: "answered", text: "一碗，菜单，汤?" }, thinking: "", processing: { result: { form: "write_cued", modality: "wrote", task: "cued_recall" } }, submittedAt: "2026-11-18T00:00:00Z" };
  h.record.kind = PRACTICE as never;
  h.record.messages = [
    { id: "a1", role: "assistant", content: [{ type: "toolCall", id: "c1", name: "drill", arguments: input }], stopReason: "toolUse", timestamp: 1 },
    { id: "r1", role: "toolResult", toolCallId: "c1", toolName: "drill", content: [], isError: false, timestamp: 1,
      ...posed({ protocolVersion: 1, problemId: "pp1", pluginId: "language-learning", typeId: "drill", label: "Drill", contractVersion: 1, input }) },
    { id: "s1", role: "custom", customType: "plugin-problem-submission", content: JSON.stringify(envelope), display: true, details: envelope, timestamp: 1_763_200_000_000 },
    ...concluded("pp1", { outcome: "solved", verdict: "Right.", rung: null, missClass: null }, { call: "a2", result: "r2", toolCall: "k1" }, 2),
    teacher("a3", "对。"),
    user("u1", "我要汤", 1_763_200_000_100),
    teacher("a4", "好。"),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const of = (form: string) => { const item = h.store.itemByKey("es", form)!; return new Map(h.store.allObservations(item.id).map(o => [o.message_id, o])); };
  const bowl = of("碗").get("s1")!;
  assert.deepEqual([bowl.task, bowl.question_form, bowl.question_type], ["cued_recall", "write_cued", "drill"], "the declared word is the drill's answer");
  const menu = of("菜单").get("s1")!;
  assert.deepEqual([menu.modality, menu.task, menu.question_form, menu.question_type, menu.outcome], ["wrote", "unprompted", null, null, "right"]);
  assert.equal(ladderPlace(menu), null, "never a pass");
  const soup = of("汤");
  assert.deepEqual([soup.get("s1")!.claim, soup.get("s1")!.task, soup.get("s1")!.question_form, soup.get("s1")!.question_type], ["dont_know", null, null, null], "a claim stays a claim");
  assert.deepEqual([soup.get("u1")!.task, soup.get("u1")!.question_form], ["free_recall", null], "a chat line is as today");
});

it("a word the learner only names in a request is no unprompted use: the extractor is told so and sees the line, and a mention it leaves out saves nothing", async t => {
  // The fix rests on the extractor following this rule; the code cannot tell a mention from a use for certain.
  assert.ok(EXTRACT_INSTRUCTIONS.includes("Using it in a sentence of the language being learned counts. Naming, quoting, listing or asking about it does not (\"Please include 碗 too.\")."));
  const h = await harness([user("u1", "Please include 碗 and 杯 too."), teacher("a1", "好的。")], () => ({ items: [] }), { languages: ["zh"] });
  t.after(h.dispose);
  h.record.kind = "language-learning:zh-practice" as never;
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  assert.equal(h.calls.length, 1);
  assert.ok(h.calls[0]!.prompt.includes("Please include 碗 and 杯 too."), "the extractor sees the learner's line");
  assert.equal(h.store.itemByKey("zh", "碗"), undefined, "no item and no unprompted use for a word only named");
  assert.equal(h.store.itemByKey("zh", "杯"), undefined);
});

for (const path of ["the resolver's look-alike match", "the extractor's candidate id for a mark variant", "the extractor's candidate id for a known spelling"] as const) {
  it(`a declared word whose declared form differs from the saved key keeps the question's task and form when ${path} links the answer to the saved item (the undeclared-words rule does not apply)`, async t => {
    // A mark variant is café with a soft hyphen, which markFold drops; an accent variant is another word.
    const declared = path.endsWith("known spelling") ? "caffe" : path.endsWith("mark variant") ? "ca\u00ADfé" : "cafe";
    const typed = declared === "caffe" ? "caffe" : "café";
    const h = await harness([], (def, given) => {
      if (def === "extract-v1") {
        const observations = [{ message_id: "r1", modality: "wrote", task: "free_recall", help: "none", outcome: "right", used_form: typed, quote: typed }];
        return { items: [path.startsWith("the resolver") ? { kind: "word", form: "cafe", meaning: "coffee", basis: "tested", observations } : { id: given.candidateIds[0], basis: "tested", observations }] };
      }
      if (def === "resolve-v1") return { decisions: given.items.map((i: any) => ({ index: i.index, match: i.candidates[0].id })) };
      return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
    });
    t.after(h.dispose);
    // The saved item is café; an earlier right answer written "caffe" taught it that spelling.
    const { itemIds: [cafe] } = await h.store.saveBatch("old", "x1", [{ ref: "a", language: "es", kind: "word", form: "café", form_key: "café", meaning: "coffee" }], [
      { ...freeRecall("x1", "caffe"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "a" } as never,
    ]);
    h.record.messages = [
      { id: "a-c1", role: "assistant", content: [{ type: "toolCall", id: "c1", name: "typed_question", arguments: {} }], stopReason: "toolUse", timestamp: 1,
        lhQuestions: { "0": { questionId: "q-c1", pluginId: "language-learning", typeId: "typed", label: "Typed task", variant: "teach",
          input: { question: "Type the word for coffee.", type: "check", nodeId: "n1", payload: { kind: "recall", target: [{ form: declared }], correctAnswer: "café", explanation: "." } } } } },
      { id: "r1", role: "toolResult", toolCallId: "c1", toolName: "typed_question", content: [], isError: false, timestamp: 1_763_200_000_000,
        details: { kind: "plugin-question", questionId: "q-c1", pluginId: "language-learning", typeId: "typed", contractVersion: 1, answer: { text: typed } } },
      teacher("t1", "Bien."),
    ] as unknown as ChatRecord["messages"];
    await h.deliver();
    assert.equal(h.pipeline.status.lastError, null);
    const saved = h.store.allObservations(cafe!).find(o => o.message_id === "r1");
    assert.ok(saved, "the answer is saved on café");
    assert.deepEqual([saved.task, saved.question_form, saved.question_type], ["cued_recall", "recall", "lesson"], "the declared word is the typed task's answer, not unprompted use");
  });
}

it("a chat message before the drill's first submission is never an unaided pass on the drill's items; the submission still counts", async t => {
  const h = await harness([], (def, given) => {
    if (def === "extract-v1") return { items: [
      { id: given.candidateIds[0], basis: "tested", observations: [
        { message_id: "u1", modality: "wrote", task: "free_recall", help: "none", outcome: "right", used_form: "taza", quote: "taza" },
        { message_id: "s1", modality: "wrote", task: "free_recall", help: "none", outcome: "right", used_form: "taza", quote: "taza" },
      ] },
      { kind: "word", form: "café", meaning: "coffee", basis: "tested", observations: [
        { message_id: "u1", modality: "wrote", task: "free_recall", help: "none", outcome: "right", used_form: "café", quote: "café" },
      ] },
      { kind: "word", form: "vaso", meaning: "glass", basis: "tested", observations: [
        { message_id: "u0", modality: "wrote", task: "free_recall", help: "none", outcome: "wrong", used_form: "vaso", quote: "vaso" },
      ] },
    ] };
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  });
  t.after(h.dispose);
  const { itemIds: [cup] } = await h.store.saveBatch("old", "x1", [{ ref: "a", language: "es", kind: "word", form: "taza", form_key: "taza", meaning: "cup" }], [
    { ...freeRecall("x1", "taza"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "a" } as never,
  ]);
  const input = { statement: "Write: cup", payload: { form: "write_free", target: [{ id: cup }, { form: "vaso" }], modelSolution: "taza" } };
  const envelope = { kind: "plugin-problem-submission", problemId: "pp1", pluginId: "language-learning", typeId: "drill", contractVersion: 1, submission: { status: "answered", text: "taza" }, thinking: "", submittedAt: "2026-11-18T00:00:00Z" };
  h.record.kind = PRACTICE as never;
  h.record.messages = [
    { id: "a1", role: "assistant", content: [{ type: "toolCall", id: "c1", name: "drill", arguments: input }], stopReason: "toolUse", timestamp: 1 },
    { id: "r1", role: "toolResult", toolCallId: "c1", toolName: "drill", content: [], isError: false, timestamp: 1,
      ...posed({ protocolVersion: 1, problemId: "pp1", pluginId: "language-learning", typeId: "drill", label: "Drill", contractVersion: 1, input }) },
    user("u0", "vaso?"), teacher("h0", "Ask me anything."),
    user("u1", "taza, like in café?"), teacher("h1", "Answer in the box."),
    { id: "s1", role: "custom", customType: "plugin-problem-submission", content: JSON.stringify(envelope), display: true, details: envelope, timestamp: 1_763_200_000_000 },
    ...concluded("pp1", { outcome: "solved", verdict: "taza", rung: null, missClass: null }, { call: "k1", result: "kr1", toolCall: "kc1" }, 2),
    teacher("t1", "Taza."),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const help = new Map(h.store.allObservations(cup!).map(o => [o.message_id, o.help]));
  assert.equal(help.get("u1"), "hinted", "a right chat answer on a drill target before the submission is no unaided pass");
  assert.equal(help.get("s1"), "none", "the first submission is the answer that counts");
  const coffee = h.store.itemByKey("es", "café")!.id;
  assert.equal(h.store.allObservations(coffee)[0]!.help, "none", "an item the drill does not test is saved as the extractor says");
  const glass = h.store.itemByKey("es", "vaso")!.id;
  assert.deepEqual([h.store.allObservations(glass)[0]!.help, h.store.allObservations(glass)[0]!.outcome], ["none", "wrong"], "a chat miss is saved as the extractor says");
});

for (const path of ["the resolver's look-alike match", "the extractor's candidate id for a mark variant", "the extractor's candidate id for a known spelling"] as const) {
  it(`a chat message before the drill's first submission is never an unaided pass on a declared word whose declared form differs from the saved key, when ${path} links it to the saved item`, async t => {
    // A mark variant is café with a soft hyphen, which markFold drops; an accent variant is another word.
    const declared = path.endsWith("known spelling") ? "caffe" : path.endsWith("mark variant") ? "ca\u00ADfé" : "cafe";
    const typed = declared === "caffe" ? "caffe" : "café";
    const h = await harness([], (def, given) => {
      if (def === "extract-v1") {
        const observations = [{ message_id: "u1", modality: "wrote", task: "free_recall", help: "none", outcome: "right", used_form: typed, quote: typed }];
        return { items: [path.startsWith("the resolver") ? { kind: "word", form: "cafe", meaning: "coffee", basis: "tested", observations } : { id: given.candidateIds[0], basis: "tested", observations }] };
      }
      if (def === "resolve-v1") return { decisions: given.items.map((i: any) => ({ index: i.index, match: i.candidates[0].id })) };
      return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
    });
    t.after(h.dispose);
    // The saved item is café; an earlier right answer written "caffe" taught it that spelling.
    const { itemIds: [cafe] } = await h.store.saveBatch("old", "x1", [{ ref: "a", language: "es", kind: "word", form: "café", form_key: "café", meaning: "coffee" }], [
      { ...freeRecall("x1", "caffe"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "a" } as never,
    ]);
    const input = { statement: "Write: coffee", payload: { form: "write_free", target: [{ form: declared }], modelSolution: "café" } };
    h.record.kind = PRACTICE as never;
    h.record.messages = [
      // due_items handed café out, so it is on the extractor's candidate list.
      { id: "a0", role: "assistant", content: [{ type: "toolCall", id: "d0", name: "due_items", arguments: {} }], stopReason: "toolUse", timestamp: 1 },
      { id: "r0", role: "toolResult", toolCallId: "d0", toolName: "due_items", content: [], isError: false, timestamp: 1, details: { items: [{ id: cafe }] } },
      { id: "a1", role: "assistant", content: [{ type: "toolCall", id: "c1", name: "drill", arguments: input }], stopReason: "toolUse", timestamp: 1 },
      { id: "r1", role: "toolResult", toolCallId: "c1", toolName: "drill", content: [], isError: false, timestamp: 1,
        ...posed({ protocolVersion: 1, problemId: "pp1", pluginId: "language-learning", typeId: "drill", label: "Drill", contractVersion: 1, input }) },
      user("u1", `${typed}?`), teacher("h1", "Answer in the box."),
      ...concluded("pp1", { outcome: "movedOn" }, { call: "k1", result: "kr1", toolCall: "kc1" }, 2),
    ] as unknown as ChatRecord["messages"];
    await h.deliver();
    assert.equal(h.pipeline.status.lastError, null);
    const saved = h.store.allObservations(cafe!).find(o => o.message_id === "u1");
    assert.ok(saved, "the chat answer is saved on café");
    assert.equal(saved.help, "hinted", "a right chat answer on a declared word before the submission is no unaided pass");
  });
}

it("inside an open drill only the first answer counts: the code saves every later one as helped, whatever the extractor says", async t => {
  const h = await harness([], (def, given) => {
    if (def === "extract-v1") return { items: [{ id: given.candidateIds[0], basis: "tested", observations: [
      { message_id: "s1", modality: "wrote", task: "free_recall", help: "none", outcome: "wrong", used_form: "vaso", quote: "vaso", fix: "taza" },
      { message_id: "u1", modality: "wrote", task: "free_recall", help: "none", outcome: "right", used_form: "taza", quote: "taza" },
      { message_id: "s2", modality: "wrote", task: "free_recall", help: "primed", outcome: "right", used_form: "taza", quote: "taza" },
      { message_id: "s3", modality: "wrote", task: "free_recall", help: "none", outcome: "right", used_form: "taza", quote: "taza" },
    ] }] };
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  });
  t.after(h.dispose);
  const { itemIds: [cup] } = await h.store.saveBatch("old", "x1", [{ ref: "a", language: "es", kind: "word", form: "taza", form_key: "taza", meaning: "cup" }], [
    { ...freeRecall("x1", "taza"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "a" } as never,
  ]);
  const pose = (n: number) => {
    const input = { statement: "Write: cup", payload: { form: "write_free", target: [{ id: cup }], modelSolution: "taza" } };
    return [
      { id: `a${n}`, role: "assistant", content: [{ type: "toolCall", id: `c${n}`, name: "drill", arguments: input }], stopReason: "toolUse", timestamp: n },
      { id: `r${n}`, role: "toolResult", toolCallId: `c${n}`, toolName: "drill", content: [], isError: false, timestamp: n,
        ...posed({ protocolVersion: 1, problemId: `pp${n}`, pluginId: "language-learning", typeId: "drill", label: "Drill", contractVersion: 1, input }) },
    ];
  };
  const submit = (id: string, problem: string, text: string) => {
    const envelope = { kind: "plugin-problem-submission", problemId: problem, pluginId: "language-learning", typeId: "drill", contractVersion: 1, submission: { status: "answered", text }, thinking: "", submittedAt: "2026-11-18T00:00:00Z" };
    return { id, role: "custom", customType: "plugin-problem-submission", content: JSON.stringify(envelope), display: true, details: envelope, timestamp: 1_763_200_000_000 };
  };
  const conclude = (n: number) => [
    ...concluded(`pp${n}`, { outcome: "solvedWithHints", verdict: "taza", rung: "R1", missClass: null }, { call: `k${n}`, result: `kr${n}`, toolCall: `kc${n}` }, n),
    teacher(`t${n}`, "Taza."),
  ];
  h.record.kind = PRACTICE as never;
  h.record.messages = [
    ...pose(1), submit("s1", "pp1", "vaso"), teacher("h1", "Not a glass. Think of coffee."), user("u1", "taza"), submit("s2", "pp1", "taza"), ...conclude(1),
    ...pose(2), submit("s3", "pp2", "taza"), ...conclude(2),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const help = new Map(h.store.allObservations(cup!).map(o => [o.message_id, o.help]));
  assert.equal(help.get("s1"), "none", "the first answer in the drill counts as given");
  assert.equal(help.get("u1"), "hinted", "a later answer in the chat is helped");
  assert.equal(help.get("s2"), "primed", "the extractor's own help stays when it is not none");
  assert.equal(help.get("s3"), "none", "the next drill's first answer counts again");
  assert.ok(EXTRACT_INSTRUCTIONS.includes("In a practice problem, the app saves every answer after the first one to the same question as helped, whatever help you give it;"));
});

it("a read drill answer decides the word's retest: an extracted right answer is done, a batch the extractor found nothing in still counts as read, and an audio-failed batch with no evidence changes nothing", async t => {
  let extracted: unknown[] = [];
  const h = await harness([], (def, given) => (def === "extract-v1" ? { items: extracted.map(item => ({ ...(item as object), id: given.candidateIds[0] })) } : { level: "understands", reason: "ok", cited_observation_ids: given.shownIds }));
  t.after(h.dispose);
  const { itemIds: [cafe] } = await h.store.saveBatch("old", "x1", [{ ref: "a", language: "es", kind: "word", form: "café", form_key: "café", meaning: "coffee" }], [
    { ...freeRecall("x1", "café"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "a" } as never,
  ]);
  const drill = (n: number, submission: object) => {
    const input = { statement: "Type the word for coffee.", payload: { form: "write_cued", target: [{ id: cafe }], modelSolution: "café" } };
    const envelope = { kind: "plugin-problem-submission", problemId: `pp${n}`, pluginId: "language-learning", typeId: "drill", contractVersion: 1, submission, thinking: "", submittedAt: "2026-11-18T00:00:00Z" };
    return [
      { id: `a${n}`, role: "assistant", content: [{ type: "toolCall", id: `c${n}`, name: "drill", arguments: input }], stopReason: "toolUse", timestamp: n },
      { id: `r${n}`, role: "toolResult", toolCallId: `c${n}`, toolName: "drill", content: [], isError: false, timestamp: n,
        ...posed({ protocolVersion: 1, problemId: `pp${n}`, pluginId: "language-learning", typeId: "drill", label: "Drill", contractVersion: 1, input }) },
      { id: `s${n}`, role: "custom", customType: "plugin-problem-submission", content: JSON.stringify(envelope), display: true, details: envelope, timestamp: 1_763_200_000_000 + n },
      ...concluded(`pp${n}`, { outcome: "solved", verdict: "Right.", rung: null, missClass: null }, { call: `k${n}`, result: `kr${n}`, toolCall: `kc${n}` }, n),
      teacher(`t${n}`, "Bien."),
    ];
  };
  h.record.kind = PRACTICE as never;
  const progress = () => dueItems(h.store, "es", {}, Date.now(), { chatId: "chat1", messages: h.record.messages }).session!;
  h.record.messages = drill(1, { status: "answered", text: "café" }) as unknown as ChatRecord["messages"];
  assert.deepEqual(progress().retest, [{ id: cafe, form: "café" }], "not read yet");
  extracted = [{ basis: "tested", observations: [{ message_id: "s1", modality: "wrote", task: "cued_recall", help: "none", outcome: "right", used_form: "café", quote: "café" }] }];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  assert.deepEqual(progress(), { done: [{ id: cafe, form: "café" }], retest: [], to_do: [] });
  // A later drill whose answer the extractor found nothing in: the batch is read, no right answer is saved, so it owes one.
  extracted = [];
  h.record.messages = [...h.record.messages, ...drill(2, { status: "answered", text: "cafe?" })] as unknown as ChatRecord["messages"];
  await h.deliver(drill(2, {}).map(m => m.id));
  assert.equal(h.store.processedMessage("chat1", "s2"), true);
  assert.deepEqual(progress(), { done: [], retest: [{ id: cafe, form: "café" }], to_do: [] });
  // A drill whose audio failed: its batch has no evidence, so no extract call and no message recorded; it changes nothing.
  h.record.messages = [...h.record.messages, ...drill(3, { status: "audio_unavailable" })] as unknown as ChatRecord["messages"];
  const calls = h.calls.length;
  await h.deliver(drill(3, {}).map(m => m.id));
  assert.equal(h.calls.length, calls, "an evidence-free batch makes no call");
  assert.equal(h.store.processedMessage("chat1", "s3"), false);
  assert.deepEqual(progress(), { done: [], retest: [{ id: cafe, form: "café" }], to_do: [] }, "the earlier retest stands");
});

it("on a card of questions, a chat line after the first question's answer and before the second's is helped on the first word and never an unaided pass on the second; each question's first answer counts as given", async t => {
  withFakeType(t);
  const picked = (message_id: string, quote: string) => ({ message_id, modality: "read", task: "options", help: "none", outcome: "right", used_form: quote, quote });
  const wrote = (message_id: string, quote: string) => ({ message_id, modality: "wrote", task: "free_recall", help: "none", outcome: "right", used_form: quote, quote });
  let ids: number[] = [];
  const h = await harness([], (def, given) => {
    if (def === "extract-v1") return { items: [
      { id: ids[0], basis: "tested", observations: [picked("s1", "A museum"), wrote("u1", "博物馆")] },
      { id: ids[1], basis: "tested", observations: [wrote("u1", "菜单"), picked("s2", "The menu")] },
    ] };
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  });
  t.after(h.dispose);
  const item = (ref: string, form: string, meaning: string) => ({ ref, language: "zh", kind: "word" as const, form, form_key: form, meaning });
  ids = (await h.store.saveBatch("old", "x1", [item("a", "博物馆", "museum"), item("b", "菜单", "menu")], [
    { ...wrote("x1", "博物馆"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "a" } as never,
    { ...wrote("x2", "菜单"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "b" } as never,
  ])).itemIds;
  h.record.kind = "language-learning:zh-practice" as never;
  h.record.messages = [
    ...fakePose(1, { target: [{ id: ids[0]! }, { id: ids[1]! }], questions: ["Where?", "What?"] }),
    fakeSubmit("s1", "fp1", { status: "answered", question: 0, choice: "A museum" }),
    teacher("h1", "Next question."),
    user("u1", "菜单 is on the table at the 博物馆"),
    teacher("h2", "Answer on the card."),
    fakeSubmit("s2", "fp1", { status: "answered", question: 1, choice: "The menu" }),
    ...fakeConclude(1),
    teacher("t1", "Done."),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const help = (itemId: number) => new Map(h.store.allObservations(itemId).map(o => [o.message_id, o.help]));
  assert.equal(help(ids[0]!).get("s1"), "none", "the first answer to question 1 counts as given");
  assert.equal(help(ids[0]!).get("u1"), "hinted", "after its first answer the first word is helped");
  assert.equal(help(ids[1]!).get("u1"), "hinted", "before its first answer the second word is never an unaided pass");
  assert.equal(help(ids[1]!).get("s2"), "none", "the first answer to question 2 counts as given");
  const s2 = h.store.allObservations(ids[1]!).find(o => o.message_id === "s2")!;
  assert.deepEqual([s2.question_form, s2.question_type], ["read_pick", "lesson"], "the form and type its descriptor gives");
});

for (const end of ["concluded", "dismissed"] as const) {
  it(`reads a practice question's answers only once it is ${end}, together with how it ended, though the host delivered them in an earlier batch`, async t => {
    const h = await harness([], (def, given) => {
      if (def === "extract-v1") return { items: [{ id: given.candidateIds[0], basis: "tested", observations: [
        { message_id: "s1", modality: "wrote", task: "cued_recall", help: "none", outcome: "wrong", used_form: "vaso", quote: "vaso", fix: "taza" },
      ] }] };
      return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
    });
    t.after(h.dispose);
    const { itemIds: [cup] } = await h.store.saveBatch("old", "x1", [{ ref: "a", language: "es", kind: "word", form: "taza", form_key: "taza", meaning: "cup" }], [
      { ...freeRecall("x1", "taza"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "a" } as never,
    ]);
    const input = { statement: "Write: cup", payload: { form: "write_cued", target: [{ id: cup }], modelSolution: "taza" } };
    const envelope = { kind: "plugin-problem-submission", problemId: "pp1", pluginId: "language-learning", typeId: "drill", contractVersion: 1,
      submission: { status: "answered", text: "vaso" }, thinking: "", processing: { result: { form: "write_cued", modality: "wrote", task: "cued_recall" } }, submittedAt: "2026-11-18T00:00:00Z" };
    const open = [
      { id: "pp1-call", role: "assistant", content: [{ type: "toolCall", id: "pp1-tool", name: "drill", arguments: input }], stopReason: "toolUse", timestamp: 1 },
      { id: "r1", role: "toolResult", toolCallId: "pp1-tool", toolName: "drill", content: [], isError: false, timestamp: 1,
        ...posed({ protocolVersion: 2, problemId: "pp1", pluginId: "language-learning", typeId: "drill", label: "Drill", contractVersion: 1, input, submissionSchema: { type: "object" } }) },
      { id: "s1", role: "custom", customType: "plugin-problem-submission", content: JSON.stringify(envelope), display: true, details: envelope, timestamp: 1_763_200_000_000,
        lhPracticeAttempt: occurrence("pp1") },
      teacher("h1", "Not that one. Try once more."),
    ];
    const close = end === "dismissed" ? [dismissed("k1", "pp1", 2)]
      : concluded("pp1", { outcome: "movedOn", verdict: "It was taza.", rung: "R2" }, { call: "k1", result: "kr1", toolCall: "kc1" }, 2);
    h.record.kind = PRACTICE as never;
    h.record.messages = open as unknown as ChatRecord["messages"];
    await h.deliver();
    assert.equal(h.pipeline.status.lastError, null);
    assert.equal(h.calls.length, 0, "nothing is read while the question is open");
    assert.equal(h.store.processedMessage("chat1", "s1"), false);
    h.record.messages = [...open, ...close] as unknown as ChatRecord["messages"];
    await h.deliver(close.map(m => m.id));
    assert.equal(h.pipeline.status.lastError, null);
    const extractions = h.calls.filter(call => call.definitionId === "extract-v1");
    assert.equal(extractions.length, 1);
    assert.match(extractions[0]!.prompt, /SUBMISSION \[s1\] vaso[\s\S]*VERDICT \[k[cr]?1\] \{"outcome":"(movedOn|dismissed)"/);
    assert.deepEqual(h.store.allObservations(cup!).filter(o => o.chat_id === "chat1").map(o => [o.message_id, o.outcome]), [["s1", "wrong"]]);
  });
}
