import test from "node:test";
import assert from "node:assert/strict";
import { ExampleSessions } from "./examples";
import { SessionSource } from "./session-source";
import type { SessionSnapshot, SessionSummary } from "./contracts";
const base = "/api/mobile/chats";
const read = (store: ExampleSessions, name: string) =>
  store.request<SessionSnapshot>("GET", `${base}/example-${name}`);
const answer = (
  store: ExampleSessions,
  values: string[] = [],
  dontKnow = false,
) => {
  const q = read(store, "quiz").pendingQuestion!;
  store.request("POST", `${base}/example-quiz`, {
    type: "answer",
    toolCallId: q.toolCallId,
    occurrence: q.occurrence,
    values,
    dontKnow,
  });
  return read(store, "quiz").messages.at(-1)!.parts[0];
};

test("examples expose five native session shapes and return independent snapshots", () => {
  const store = new ExampleSessions();
  const list = store.request<{ chats: SessionSummary[] }>("GET", base).chats;
  assert.equal(list.length, 5);
  assert.equal(list.filter((c) => c.kind === "practice").length, 1);
  const lesson = read(store, "lesson");
  lesson.messages.length = 0;
  assert.equal(read(store, "lesson").messages.length, 4);
  assert.equal(
    read(store, "interactive").messages.some((m) =>
      m.parts.some((p) => p.type === "artifact"),
    ),
    true,
  );
});

test("quiz feedback handles correct, incorrect and don't-know answers locally", () => {
  const store = new ExampleSessions();
  const correct = answer(store, ["half"]);
  assert.equal(correct.type === "question-result" && correct.correct, true);
  store.reset();
  const wrong = answer(store, ["due"]);
  assert.equal(wrong.type === "question-result" && wrong.correct, false);
  store.reset();
  const unknown = answer(store, [], true);
  assert.equal(
    unknown.type === "question-result" && unknown.answer,
    "I don’t know yet",
  );
  assert.equal(read(store, "quiz").pendingQuestion, null);
});

test("practice records reasoning then reveals a prepared solution and completes next", () => {
  const store = new ExampleSessions();
  const initial = read(store, "practice");
  const p = initial.pendingProblem!;
  assert.equal(
    initial.messages.some((m) =>
      m.parts.some((part) => part.type === "problem"),
    ),
    false,
  );
  store.request("POST", `${base}/example-practice`, {
    type: "thinking",
    problemCallId: p.toolCallId,
    occurrence: p.occurrence,
    text: "60 divided by 5 is 12.",
  });
  const result = read(store, "practice");
  assert.deepEqual(result.messages.at(-3)?.parts, [
    { type: "problem", statement: p.statement },
  ]);
  assert.equal(result.messages.at(-2)?.role, "user");
  assert.equal(result.messages.at(-1)?.parts[0].type, "reveal");
  assert.equal(result.pendingProblem, null);
  assert.equal(result.canNext, true);
  store.request("POST", `${base}/example-practice`, { type: "next" });
  assert.equal(read(store, "practice").canNext, false);
});

test("free recall shows a prepared comparison without claiming arbitrary answer grading", () => {
  const store = new ExampleSessions();
  const q = read(store, "recall").pendingQuestion!;
  store.request("POST", `${base}/example-recall`, {
    type: "answer",
    toolCallId: q.toolCallId,
    occurrence: q.occurrence,
    text: "Severity affects both.",
  });
  const part = read(store, "recall").messages.at(-1)!.parts[0];
  assert.equal(part.type, "question-result");
  if (part.type === "question-result") {
    assert.equal(part.correct, undefined);
    assert.match(part.explanation!, /not an assessment/);
  }
});

test("reset restores questions; stale occurrences and arbitrary chats are rejected", () => {
  const store = new ExampleSessions();
  const q = read(store, "quiz").pendingQuestion!;
  assert.throws(
    () =>
      store.request("POST", `${base}/example-quiz`, {
        type: "answer",
        toolCallId: q.toolCallId,
        occurrence: { ...q.occurrence, messageId: "wrong" },
        values: ["half"],
      }),
    /already changed/,
  );
  answer(store, ["half"]);
  store.reset();
  assert.notEqual(read(store, "quiz").pendingQuestion, null);
  assert.equal(read(store, "quiz").messages.length, 2);
  assert.throws(
    () => store.request("POST", base, { title: "New live chat" }),
    /prepared conversations/,
  );
  assert.throws(
    () =>
      store.request("POST", `${base}/real-id`, { type: "text", text: "hello" }),
    /not part of this demo/,
  );
});

test("switching to demo invalidates pending live reads and never forwards demo actions", async () => {
  const source = new SessionSource();
  let calls = 0;
  let finish!: (value: unknown) => void;
  const live = async <T>(): Promise<T> => {
    calls++;
    return (await new Promise<unknown>((resolve) => {
      finish = resolve;
    })) as T;
  };
  const oldRequest = source.bind(live);
  const pending = oldRequest("GET", base);
  source.setDemo(true);
  finish({ chats: [{ id: "private-live-id" }] });
  await assert.rejects(pending, /source changed/);
  await assert.rejects(oldRequest("POST", base, {}), /source changed/);
  const demoRequest = source.bind(live);
  const examples = await demoRequest<{ chats: SessionSummary[] }>("GET", base);
  assert.equal(examples.chats.length, 5);
  await assert.rejects(demoRequest("POST", base, {}), /prepared conversations/);
  assert.equal(calls, 1);
  source.setDemo(false);
  await assert.rejects(demoRequest("GET", base), /source changed/);
  await assert.rejects(
    source.bind(live)("POST", `${base}/example-quiz`, {}),
    /return to your sessions/,
  );
  assert.equal(calls, 1);
});

test("reset invalidates old demo actions before they mutate the fresh examples", async () => {
  const source = new SessionSource();
  const live = async <T>(): Promise<T> => {
    throw new Error("must not call live");
  };
  source.setDemo(true);
  const before = source.bind(live);
  const q = (await before<SessionSnapshot>("GET", `${base}/example-quiz`))
    .pendingQuestion!;
  source.setDemo(true);
  await assert.rejects(
    before("POST", `${base}/example-quiz`, {
      type: "answer",
      toolCallId: q.toolCallId,
      occurrence: q.occurrence,
      values: ["half"],
    }),
    /source changed/,
  );
  assert.notEqual(
    (await source.bind(live)<SessionSnapshot>("GET", `${base}/example-quiz`))
      .pendingQuestion,
    null,
  );
});
