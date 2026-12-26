import assert from "node:assert/strict";
import { test } from "node:test";
import { Compile } from "typebox/compile";
import {
  DRILL_AUDIO_MAX, DRILL_DIALOGUE_MAX, DRILL_FORMS, DRILL_TOOL, DRILL_TYPE_ID, FORM_TESTS, drillDefinition, drillProblems, drillSubmissionProblems, processDrill,
  type DrillChecks, type DrillPayload, type DrillSubmission,
} from "../../../src/repository/questions/drill.ts";

const problem = Compile(drillDefinition.problemSchema as never);
const submission = Compile(drillDefinition.submissionSchema as never);

/** Checks that accept everything, so each test sees only the contract's own problems. */
const open: DrillChecks = { target: () => [], audio: () => [], dialogue: () => [] };

const pick = { options: [{ label: "bowl" }, { label: "cup" }, { label: "plate" }], correctAnswer: "bowl" };
const audio = { text: "一碗米饭", language: "zh" };
const dialogue = { language: "zh", speakers: [{ role: "Waiter", voiceId: "v1" }, { role: "Guest", voiceId: "v2" }],
  lines: [{ speaker: "Waiter", text: "您要什么？" }, { speaker: "Guest", text: "[hesitant] 我要一碗米饭。" }] };

/** One valid pose per form. */
const POSES: Record<string, { payload: DrillPayload; modelSolution: string }> = {
  read_pick: { payload: { form: "read_pick", target: [{ id: 1 }], ...pick }, modelSolution: "bowl" },
  hear_pick: { payload: { form: "hear_pick", target: [{ id: 1 }], audio, ...pick }, modelSolution: "Transcript: 一碗米饭. 碗 is bowl." },
  write_cued: { payload: { form: "write_cued", target: [{ id: 1 }] }, modelSolution: "一碗米饭" },
  hear_type: { payload: { form: "hear_type", target: [{ id: 1 }, { form: "米饭" }], dialogue }, modelSolution: "您要什么？ 我要一碗米饭。" },
  write_free: { payload: { form: "write_free", target: [{ id: 1 }] }, modelSolution: "碗" },
  own_sentence: { payload: { form: "own_sentence", target: [{ id: 1 }, { id: 2 }, { id: 3 }] }, modelSolution: "我要一碗米饭。" },
};

test("one problem type, six forms, each tied to one step of the ladder", () => {
  assert.equal(drillDefinition.id, DRILL_TYPE_ID);
  assert.equal(DRILL_TYPE_ID, "drill");
  assert.equal(drillDefinition.tool.toolName, DRILL_TOOL);
  assert.deepEqual(DRILL_FORMS, ["read_pick", "hear_pick", "write_cued", "hear_type", "write_free", "own_sentence"]);
  assert.deepEqual(Object.fromEntries(DRILL_FORMS.map(form => [form, [FORM_TESTS[form].modality, FORM_TESTS[form].task, FORM_TESTS[form].answer, FORM_TESTS[form].audio]])), {
    read_pick: ["read", "options", "pick", false],
    hear_pick: ["heard", "options", "pick", true],
    write_cued: ["wrote", "cued_recall", "type", false],
    hear_type: ["heard", "cued_recall", "type", true],
    write_free: ["wrote", "free_recall", "type", false],
    own_sentence: ["wrote", "free_recall", "type", false],
  });
});

test("problem schema: a form and one to three target entries; options, audio and dialogue as shaped; nothing else", () => {
  for (const { payload } of Object.values(POSES)) assert.ok(problem.Check(payload), JSON.stringify(payload));
  assert.equal(problem.Check({ form: "read_pick" }), false, "target is required");
  assert.equal(problem.Check({ form: "read_pick", target: [] }), false, "at least one entry");
  assert.equal(problem.Check({ form: "read_pick", target: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }] }), false, "at most three");
  assert.equal(problem.Check({ form: "read_aloud", target: [{ id: 1 }] }), false, "unknown form");
  assert.equal(problem.Check({ form: "read_pick", target: [{ id: 1 }], options: [{ label: "only" }] }), false, "two options or more");
  assert.equal(problem.Check({ form: "hear_pick", target: [{ id: 1 }], audio: { text: "hola", language: "spanish" } }), false, "a language code");
  assert.equal(problem.Check({ form: "write_free", target: [{ id: 1 }], hint: "x" }), false);
});

test("submission schema: a picked option, typed text or \"I don't know\", with started speeds for audio, or audio unavailable", () => {
  for (const value of [{ status: "answered", choice: "bowl" }, { status: "answered", text: "一碗米饭" }, { status: "answered", choice: "bowl", playbackRates: [1, 0.75] },
    { status: "answered", text: "x", playbackRates: [1] }, { status: "audio_unavailable" },
    { status: "answered", dontKnow: true }, { status: "answered", dontKnow: true, playbackRates: [1] }]) assert.ok(submission.Check(value), JSON.stringify(value));
  for (const value of [{ status: "answered" }, { status: "answered", choice: "" }, { status: "answered", text: " " }, { status: "answered", choice: "a", text: "b" },
    { status: "answered", choice: "a", playbackRates: [] }, { status: "answered", choice: "a", playbackRates: [2] },
    { status: "answered", dontKnow: false }, { status: "answered", dontKnow: true, text: "x" }, { status: "answered", dontKnow: true, choice: "bowl" }]) assert.equal(submission.Check(value), false, JSON.stringify(value));
});

test("a well-formed pose of every form has no problems", () => {
  for (const [form, pose] of Object.entries(POSES)) assert.deepEqual(drillProblems(pose.payload, pose.modelSolution, open), [], form);
});

test("pick forms need distinct options and a correctAnswer among them; type forms take neither", () => {
  assert.deepEqual(drillProblems({ form: "read_pick", target: [{ id: 1 }] }, "x", open), ["read_pick drills need options (2 or more) and a correctAnswer."]);
  assert.deepEqual(drillProblems({ form: "read_pick", target: [{ id: 1 }], options: [{ label: "bowl" }, { label: " bowl" }], correctAnswer: "cup" }, "x", open), [
    'options[1] has the same label "bowl" as an earlier option; options must be distinct.',
    'correctAnswer "cup" does not match any option label. Valid labels: "bowl".',
  ]);
  assert.deepEqual(drillProblems({ form: "write_cued", target: [{ id: 1 }], ...pick }, "x", open), ["write_cued drills take no options or correctAnswer; payload.modelSolution is the committed answer."]);
});

test("hear forms need exactly one of audio and dialogue; the others take neither", () => {
  assert.deepEqual(drillProblems({ form: "hear_pick", target: [{ id: 1 }], ...pick }, "bowl", open), ["hear_pick drills need payload.audio (one voice) or payload.dialogue (two voices)."]);
  assert.deepEqual(drillProblems({ form: "hear_type", target: [{ id: 1 }], audio, dialogue }, "一碗米饭 您要什么？ 我要一碗米饭。", open), ["Give payload.audio or payload.dialogue, not both."]);
  assert.deepEqual(drillProblems({ form: "write_free", target: [{ id: 1 }], audio }, "一碗米饭", open), ["write_free drills take no audio or dialogue."]);
});

test("the spoken text of a hear drill is capped, checked by the speech part, and quoted in modelSolution", () => {
  const long = "好".repeat(DRILL_AUDIO_MAX + 1);
  assert.deepEqual(drillProblems({ form: "hear_type", target: [{ id: 1 }], audio: { text: long, language: "zh" } }, long, open),
    [`The spoken text has ${DRILL_AUDIO_MAX + 1} characters; a drill speaks at most ${DRILL_AUDIO_MAX}.`]);
  // A drill dialogue speaks up to 2,000 characters, the lesson dialogue's ceiling; one voice stays at 200.
  assert.equal(DRILL_DIALOGUE_MAX, 2000);
  const spoken = (total: number) => [{ speaker: "Waiter", text: "好".repeat(total - 1) }, { speaker: "Guest", text: "好" }];
  const lines = spoken(1500);
  assert.deepEqual(drillProblems({ form: "hear_type", target: [{ id: 1 }], dialogue: { ...dialogue, lines } }, lines.map(l => l.text).join(" "), open), []);
  const over = spoken(DRILL_DIALOGUE_MAX + 1);
  assert.deepEqual(drillProblems({ form: "hear_type", target: [{ id: 1 }], dialogue: { ...dialogue, lines: over } }, over.map(l => l.text).join(" "), open),
    ["The dialogue has 2,001 characters; a drill dialogue speaks at most 2,000."]);
  const checks: DrillChecks = { target: () => [], audio: a => [`audio ${a.language}`], dialogue: d => [`dialogue ${d.speakers.length}`] };
  assert.deepEqual(drillProblems(POSES.hear_pick!.payload, POSES.hear_pick!.modelSolution, checks), ["audio zh"]);
  assert.deepEqual(drillProblems(POSES.hear_type!.payload, POSES.hear_type!.modelSolution, checks), ["dialogue 2"]);
  assert.deepEqual(drillProblems(POSES.hear_pick!.payload, "碗 is bowl.", open),
    ['payload.modelSolution must quote the spoken text exactly; the learner sees it only when the drill concludes. Missing: "一碗米饭".']);
  // Whitespace may differ; audio tags are not spoken words and need not be quoted.
  assert.deepEqual(drillProblems(POSES.hear_type!.payload, "您要什么？\n我要一碗米饭。", open), []);
  assert.deepEqual(drillProblems(POSES.hear_type!.payload, "您要什么？", open),
    ['payload.modelSolution must quote the spoken text exactly; the learner sees it only when the drill concludes. Missing: "我要一碗米饭。".']);
});

test("the declared target is checked by the repository", () => {
  const checks: DrillChecks = { ...open, target: value => [`target ${JSON.stringify(value)}`] };
  assert.deepEqual(drillProblems(POSES.write_free!.payload, "碗", checks), ['target [{"id":1}]']);
});

test("submissions must fit the form: an option label, typed text, speeds for audio only", () => {
  const rows: [string, DrillSubmission, string[]][] = [
    ["read_pick", { status: "answered", choice: "cup" }, []],
    ["read_pick", { status: "answered", choice: "spoon" }, ["That option is not part of this drill."]],
    ["read_pick", { status: "answered", text: "bowl" }, ["Choose one of the options."]],
    ["read_pick", { status: "answered", choice: "cup", playbackRates: [1] }, ["This drill has no audio."]],
    ["read_pick", { status: "audio_unavailable" }, ["This drill has no audio."]],
    ["hear_pick", { status: "answered", choice: "bowl", playbackRates: [1] }, []],
    ["hear_pick", { status: "answered", choice: "bowl" }, ["Listen all the way through once before submitting."]],
    ["hear_pick", { status: "audio_unavailable" }, []],
    ["write_cued", { status: "answered", text: "碗" }, []],
    ["write_cued", { status: "answered", choice: "bowl" }, ["Write your answer."]],
    ["hear_type", { status: "answered", text: "我要一碗米饭", playbackRates: [0.75] }, []],
    ["hear_type", { status: "answered", text: "我要一碗米饭" }, ["Listen all the way through once before submitting."]],
    ["own_sentence", { status: "answered", text: "我要一碗米饭。" }, []],
    // "I don't know" on every form; a hear drill needs one full playback first, a read drill takes no speeds.
    ["read_pick", { status: "answered", dontKnow: true }, []],
    ["read_pick", { status: "answered", dontKnow: true, playbackRates: [1] }, ["This drill has no audio."]],
    ["write_cued", { status: "answered", dontKnow: true }, []],
    ["hear_pick", { status: "answered", dontKnow: true }, ["Listen all the way through once before submitting."]],
    ["hear_pick", { status: "answered", dontKnow: true, playbackRates: [1] }, []],
    ["hear_type", { status: "answered", dontKnow: true, playbackRates: [0.75] }, []],
  ];
  for (const [form, value, problems] of rows) assert.deepEqual(drillSubmissionProblems(POSES[form]!.payload, value), problems, `${form} ${JSON.stringify(value)}`);
});

test("processing reports the form's modality and task, correct for pick forms, and how the learner listened", () => {
  assert.deepEqual(processDrill(POSES.read_pick!.payload, { status: "answered", choice: "bowl" }), { form: "read_pick", modality: "read", task: "options", correct: true });
  assert.deepEqual(processDrill(POSES.hear_pick!.payload, { status: "answered", choice: "cup", playbackRates: [1, 0.75] }),
    { form: "hear_pick", modality: "heard", task: "options", correct: false, playbackRates: [1, 0.75], slowPlaybackUsed: true });
  assert.deepEqual(processDrill(POSES.hear_type!.payload, { status: "answered", text: "我要", playbackRates: [1] }),
    { form: "hear_type", modality: "heard", task: "cued_recall", playbackRates: [1], slowPlaybackUsed: false });
  assert.deepEqual(processDrill(POSES.write_free!.payload, { status: "answered", text: "碗" }), { form: "write_free", modality: "wrote", task: "free_recall" });
  assert.deepEqual(processDrill(POSES.hear_pick!.payload, { status: "audio_unavailable" }),
    { form: "hear_pick", modality: "heard", task: "options", outcome: "audio_unavailable", assessment: "unassessed" });
  // "I don't know" is reported as dontKnow, never as correct or not.
  assert.deepEqual(processDrill(POSES.read_pick!.payload, { status: "answered", dontKnow: true }), { form: "read_pick", modality: "read", task: "options", dontKnow: true });
  assert.deepEqual(processDrill(POSES.hear_type!.payload, { status: "answered", dontKnow: true, playbackRates: [1] }),
    { form: "hear_type", modality: "heard", task: "cued_recall", dontKnow: true, playbackRates: [1], slowPlaybackUsed: false });
});

test("the tool description names every form and payload.target", () => {
  assert.equal(drillDefinition.contractVersion, 1);
  assert.match(drillDefinition.tool.description, /payload\.target/);
  for (const form of DRILL_FORMS) assert.match(drillDefinition.tool.description, new RegExp(form));
  assert.match(drillDefinition.tool.description, /Choose payload\.form from the item's next_test or next_heard:/);
  assert.equal(drillDefinition.problemSchema.properties.form.description, "The kind of drill. Use the form in the item's next_test or next_heard.");
  // The learner can press "I don't know"; the contract version stays 1.
  assert.match(drillDefinition.tool.description, /The learner can press "I don't know" instead of answering; on a hear drill, after one full playback\./);
  assert.match(drillDefinition.tool.description, /playbackRates, dontKnow, or outcome "audio_unavailable"/);
});
