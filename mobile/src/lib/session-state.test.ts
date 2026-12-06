import test from "node:test";
import assert from "node:assert/strict";
import {
  appendDictation,
  draftAfterSend,
  filterSessions,
  toggleValue,
} from "./session-state";
import type { SessionSummary } from "./contracts";
const sessions: SessionSummary[] = [
  {
    id: "1",
    title: "Greek reading",
    kind: "teach",
    updatedAt: "2026-12-01",
    busy: false,
  },
  {
    id: "2",
    title: "Greek verbs",
    kind: "practice",
    updatedAt: "2026-12-02",
    busy: true,
  },
  {
    id: "3",
    title: "Probability",
    kind: "teach",
    updatedAt: "2026-12-03",
    busy: false,
  },
];
test("search and kind filters intersect, keeping newest sessions first", () => {
  assert.deepEqual(
    filterSessions(sessions, "all", " GREEK ").map((s) => s.id),
    ["2", "1"],
  );
  assert.deepEqual(
    filterSessions(sessions, "teach", "Greek").map((s) => s.id),
    ["1"],
  );
  assert.deepEqual(
    sessions.map((s) => s.id),
    ["1", "2", "3"],
  );
});
test("single and multiple answer selection retain exact option values", () => {
  assert.deepEqual(toggleValue(["one"], "two", false), ["two"]);
  assert.deepEqual(toggleValue(["one"], "two", true), ["one", "two"]);
  assert.deepEqual(toggleValue(["one", "two"], "one", true), ["two"]);
});
test("acknowledging a sent draft does not erase edits made while awaiting the computer", () => {
  assert.equal(draftAfterSend("question", "question"), "");
  assert.equal(
    draftAfterSend("question, and another thought", "question"),
    "question, and another thought",
  );
  assert.equal(
    appendDictation("Typed introduction. ", "Spoken thought."),
    "Typed introduction. Spoken thought.",
  );
  assert.equal(appendDictation("", " Hello "), "Hello");
});
