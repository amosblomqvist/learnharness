import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { Compile } from "typebox/compile";
import { DB_FILE } from "../src/repository/backend.ts";
import { Store } from "../src/repository/db/store.ts";
import { TARGET_SCHEMA } from "../src/repository/questions/declare.ts";
import { questionSchema } from "../src/speech/contract.ts";
import { dialogueQuestionSchema } from "../src/speech/dialogue-contract.ts";
import { harness, ID, speechReady } from "./harness.ts";

const listening = { audio: { text: "hola", language: "es" }, format: "recall", correctAnswer: "hi" };
const dialogue = {
  language: "es",
  speakers: [{ role: "Friend 1", voiceId: "voice-a" }, { role: "Friend 2", voiceId: "voice-b" }],
  lines: [{ speaker: "Friend 1", text: "¿Vienes?" }, { speaker: "Friend 2", text: "Ya veremos." }],
  questions: [{ format: "recall", prompt: "Is Friend 2 coming?", correctAnswer: "Probably not." }],
};
const without = <T extends object>(value: T) => { const { target: _target, ...rest } = value as T & { target?: unknown }; return rest; };

test("both Listening payloads require a target in the repository's shape", () => {
  for (const [schema, payload] of [[questionSchema, listening], [dialogueQuestionSchema, dialogue]] as const) {
    assert.deepEqual((schema.properties as Record<string, unknown>).target, TARGET_SCHEMA);
    assert.ok((schema.required as readonly string[]).includes("target"));
    const check = Compile(schema as never);
    assert.equal(check.Check(payload), false, "missing target is refused");
    assert.equal(check.Check({ ...payload, target: [] }), true, "[] is accepted");
    assert.equal(check.Check({ ...payload, target: [{ id: 3 }, { form: "ir" }] }), true);
    assert.equal(check.Check({ ...payload, target: [{ form: "casa", meaning: "family line", new: true }] }), true, "a meaning and new");
  }
});

test("a Listening pose is checked with the repository's validateDeclared", async t => {
  const h = harness(t, undefined, { languages: ["es"], sessions: { lesson: `${ID}:es-lesson` } });
  const store = new Store(path.join(h.directory, DB_FILE));
  const casa = Number(store.db.prepare("INSERT INTO symbol_item (language, kind, form, form_key, meaning) VALUES ('es', 'word', 'casa', 'casa', 'house')").run().lastInsertRowid);
  store.close();
  await speechReady(h);
  await h.call("save-speech-settings", { dialogueModelId: "eleven_v3" });
  await h.call("list-voices");
  await h.call("choose-voice", { target: "dialogue", voiceId: "voice-a" });
  await h.call("choose-voice", { target: "dialogue", voiceId: "voice-b" });
  for (const [type, payload] of [["listening", listening], ["listening-dialogue", dialogue]] as const) {
    const validate = h.questionTypes.get(type)!.validateQuestion as (context: unknown) => string[] | undefined;
    const pose = (target?: unknown) => validate({ chatId: "lesson", variant: "probe", contractVersion: 1, input: { question: "?", payload: target === undefined ? without(payload) : { ...payload, target } } }) ?? [];
    assert.deepEqual(pose(), ["target must be a list of entries."], `${type}: missing refused`);
    assert.deepEqual(pose([]), [], `${type}: [] accepted`);
    assert.deepEqual(pose([{ id: casa }, { form: "ir" }]), [], `${type}: a saved id and a form`);
    assert.deepEqual(pose([{ id: 999 }]), ["id 999 is not a saved item in this language. Use an id from lookup_items or due_items, or declare the word by its dictionary form."], `${type}: unknown id refused`);
    assert.deepEqual(pose([{ form: "把 + O + V" }]), ['"把 + O + V" is a pattern. Declare the fixed word or phrase it tests, and join the fixed words of a paired phrase with … ("一…就").'], `${type}: slot pattern refused`);
    assert.deepEqual(pose([{ form: "casa", meaning: "home" }]), [`target entry 1: "casa" is already saved: [${casa}] casa "house". Use its id. For another word with the same letters, add "new": true.`], `${type}: a saved form with a meaning`);
    assert.deepEqual(pose([{ form: "casa", meaning: "family line", new: true }]), [], `${type}: a second word marked new`);
  }
});
