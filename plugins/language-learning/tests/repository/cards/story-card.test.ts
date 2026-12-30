import assert from "node:assert/strict";
import { answerWidgets } from "../../option-widgets.ts";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { giveStart, mountStoryEditor, mountStorySubmitted, readStoryDraft, storyRenderer, storyState } from "../../../src/repository/cards/story-card.ts";
import type { StoryPayload } from "../../../src/repository/questions/story-relay.ts";
import { mountDisclosure, newDocument, press, trackFocus } from "../words-dom.ts";

const story: StoryPayload = {
  target: [{ id: 1 }], form: "own_sentence", cue: "逛",
  story: [{ by: "tutor", text: "周六早上，小明去了北京。" }, { by: "learner", text: "他先去吃了早饭。" }],
  line: "吃完以后，他有一点累。", start: "下午他去",
};

it("the editor's state: empty, a sentence, a start put in the box, and a typed \"I don't know\", each saying whether the start was shown", () => {
  assert.deepEqual(storyState({ text: "", startShown: false }), { status: "empty" });
  assert.deepEqual(storyState({ text: "  ", startShown: false }), { status: "unready", value: { status: "answered", text: "  ", startShown: false } });
  assert.deepEqual(storyState({ text: "下午他去逛了公园。", startShown: false }), { status: "ready", value: { status: "answered", text: "下午他去逛了公园。", startShown: false } });
  const started = giveStart({ text: "", startShown: false }, "下午他去");
  assert.deepEqual(started, { text: "下午他去", startShown: true }, "the start goes into an empty box");
  assert.deepEqual(storyState(started), { status: "ready", value: { status: "answered", text: "下午他去", startShown: true } });
  assert.deepEqual(giveStart({ text: "逛了公园。", startShown: false }, "下午他去"), { text: "下午他去 逛了公园。", startShown: true }, "typed text stays after the start");
  assert.deepEqual(storyState({ text: "I don't know", startShown: true }), { status: "ready", value: { status: "answered", dontKnow: true, startShown: true } });
  assert.deepEqual(storyState({ text: "I don't know", startShown: false }, "answer"), { status: "ready", value: { status: "answered", text: "I don't know", startShown: false } }, "a sentence when the question is about \"know\"");
  assert.equal(storyState({ text: "I don't know", startShown: false }, "unsure").status, "unready");
  assert.deepEqual(readStoryDraft({ status: "ready", value: { status: "answered", text: "他累了。", startShown: true } }, { text: "", startShown: false }), { text: "他累了。", startShown: true }, "the host's value is adopted");
  assert.deepEqual(readStoryDraft({ status: "ready", value: { status: "answered", dontKnow: true, startShown: false } }, { text: "", startShown: true }), { text: "I don't know", startShown: true, dontKnow: true },
    "given back as the words; a start once shown stays shown");
  assert.deepEqual(storyState({ text: "I don't know", startShown: false, dontKnow: true }, "answer"), { status: "ready", value: { status: "answered", dontKnow: true, startShown: false } }, "saved as not knowing, it stays that, also about \"know\"");
  assert.deepEqual(giveStart({ text: "I don't know", startShown: false, dontKnow: true }, "下午他去"), { text: "下午他去", startShown: true }, "a start takes its place");
  assert.deepEqual(readStoryDraft({ status: "empty" }, { text: "x", startShown: true }), { text: "x", startShown: true });
});

const ui = () => {
  const badges: string[] = [];
  return { badges, ui: { ...answerWidgets, mountDisclosure, mountBadge: (slot: HTMLElement, props: { text: string }) => { badges.push(props.text); slot.textContent = props.text; return { update() {}, dispose() {} }; }, mountMarkdown: () => ({ update() {}, dispose() {} }) } };
};

function mount(payload: StoryPayload, active = true) {
  const document = newDocument();
  const container = document.createElement("div"), submitRowContainer = document.createElement("div");
  document.body.append(container, submitRowContainer);
  const states: unknown[] = [];
  const handle = mountStoryEditor(container, { chatId: "c1", problemId: "p1", contractVersion: 1, signal: new AbortController().signal, active, submitRowContainer, submission: { status: "empty" },
    input: { statement: "Continue the story.", payload: { ...payload, modelSolution: "下午他去逛了公园。" } }, onChange: (state: unknown) => states.push(state) } as never);
  const buttons = [...container.querySelectorAll("button")] as HTMLButtonElement[];
  const click = (node: HTMLElement) => node.dispatchEvent(new document.defaultView!.Event("click"));
  return { document, container, states, handle, click, box: container.querySelector("textarea")!,
    start: buttons.find(b => b.textContent === "Give me a start")!, submitRowContainer };
}

it("\"Give me a start\" is remembered in the backend, so a card mounted again after a reload keeps the start and the turn helped", async () => {
  const flush = () => new Promise(resolve => setTimeout(resolve, 0));
  const mountWith = (started: boolean) => {
    const document = newDocument();
    const container = document.createElement("div");
    document.body.append(container);
    const states: unknown[] = [];
    const calls: { operation: string; input: unknown }[] = [];
    const call = async (operation: string, input?: unknown) => {
      calls.push({ operation, input });
      if (operation === "story-start-shown") return { startShown: started };
      if (operation === "story-start") { started = true; return { startShown: true }; }
      throw new Error(`unexpected ${operation}`);
    };
    const handle = mountStoryEditor(container, { chatId: "c1", problemId: "p1", contractVersion: 1, signal: new AbortController().signal, active: true, submission: { status: "empty" },
      input: { statement: "Continue the story.", payload: { ...story, modelSolution: "下午他去逛了公园。" } }, onChange: (state: unknown) => states.push(state) } as never, { call });
    const start = [...container.querySelectorAll("button")].find(b => b.textContent === "Give me a start") as HTMLButtonElement;
    return { container, states, calls, handle, start, click: () => start.dispatchEvent(new document.defaultView!.Event("click")) };
  };
  const first = mountWith(false);
  await flush();
  first.click();
  await flush();
  assert.deepEqual(first.calls.filter(c => c.operation === "story-start").map(c => c.input), [{ problemId: "p1" }], "the press is sent to the backend");
  first.handle.dispose();

  const reloaded = mountWith(true);
  await flush();
  assert.deepEqual(reloaded.states.at(-1), { status: "ready", value: { status: "answered", text: "下午他去", startShown: true } }, "the start is back in the box and the turn helped");
  assert.equal(reloaded.start.disabled, true);
  assert.equal((reloaded.container.querySelector(".lh-story__helped") as HTMLElement).hidden, false);
  reloaded.handle.dispose();
});

it("a \"Give me a start\" the backend does not keep puts nothing in the box and says so", async () => {
  const document = newDocument();
  const container = document.createElement("div");
  document.body.append(container);
  const call = async (operation: string) => { if (operation === "story-start") throw new Error("Lost."); return { startShown: false }; };
  const handle = mountStoryEditor(container, { chatId: "c1", problemId: "p1", contractVersion: 1, signal: new AbortController().signal, active: true, submission: { status: "empty" },
    input: { statement: "Continue the story.", payload: { ...story, modelSolution: "下午他去逛了公园。" } }, onChange: () => {} } as never, { call });
  const start = [...container.querySelectorAll("button")].find(b => b.textContent === "Give me a start") as HTMLButtonElement;
  start.dispatchEvent(new document.defaultView!.Event("click"));
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(container.querySelector("textarea")!.value, "");
  assert.equal((container.querySelector(".lh-story__helped") as HTMLElement).hidden, true);
  assert.equal((container.querySelector(".lh-story__failed") as HTMLElement).hidden, false);
  assert.equal(start.disabled, false);
  handle.dispose();
});

it("shows the story so far with the learner's lines marked, the tutor's new line, the cue above the box, and never the start before the press", () => {
  const { container, box, start, handle, submitRowContainer } = mount(story);
  const heading = container.querySelector(".lh-story__heading")!;
  assert.equal(heading.textContent, "The story so far");
  const list = container.querySelector("ol.lh-story__text")!;
  assert.equal(list.getAttribute("aria-labelledby"), heading.id, "the story is named by its heading");
  const lines = [...list.querySelectorAll("li")];
  assert.deepEqual(lines.map(li => li.getAttribute("data-by")), ["tutor", "learner", "tutor"], "every line of the story, then the tutor's new line");
  assert.equal(lines[1]!.querySelector(".lh-story__who")!.textContent, "Your sentence", "the learner's line carries its name for screen readers, not colour alone");
  assert.equal(lines[1]!.querySelector(".lh-story__said")!.textContent, "他先去吃了早饭。");
  assert.equal(lines[0]!.textContent, "The tutor's sentence周六早上，小明去了北京。", "every line has a name for screen readers");
  assert.equal(lines[2]!.textContent, "The tutor's sentence吃完以后，他有一点累。");
  assert.equal(lines[2]!.querySelector(".lh-story__who")!.textContent, "The tutor's sentence");
  assert.ok(!container.textContent!.includes("Continue the story"), "the question already says it");
  assert.equal(container.querySelector(".lh-story__cue")!.textContent, "Your sentence must use: 逛");
  assert.equal(box.placeholder, "Write the next sentence");
  assert.equal(box.getAttribute("aria-label"), "Your sentence");
  assert.ok(!container.textContent!.includes("下午他去"), "the start stays hidden until the press");
  const hint = container.querySelector(`#${start.getAttribute("aria-describedby")}`)!;
  assert.equal(hint.textContent, "Puts the first words of a sentence in the box. A right answer then counts as correct with help.");
  assert.equal(start.type, "button");
  assert.equal(submitRowContainer.childElementCount, 0, "nothing beside Submit");
  handle.dispose();
  assert.equal(container.children.length, 0);
  const cued = mount({ ...story, form: "write_cued", cue: "to stroll" });
  assert.equal(cued.container.querySelector(".lh-story__cue")!.textContent, "Your sentence must use the word for: to stroll");
  cued.handle.dispose();
});

it("the story's marks come from the payload, then from story-lines: a struck line shows the learner's sentence in <s>, then the tutor's fix, the turn's word in bold in learner lines and the struck sentence, never in a tutor line", async () => {
  const flush = () => new Promise(resolve => setTimeout(resolve, 0));
  const three: StoryPayload = { ...story, story: [{ by: "tutor", text: "周六早上，小明去了北京。" }, { by: "learner", text: "下午他去逛了公园。" }, { by: "tutor", text: "晚上他饿了。" }, { by: "learner", text: "朋友给他推荐了一家饭馆。" }] };
  const document = newDocument();
  const container = document.createElement("div");
  document.body.append(container);
  const calls: { operation: string; input: unknown }[] = [];
  let reply!: (value: unknown) => void;
  const call = (operation: string, input?: unknown) => {
    calls.push({ operation, input });
    return operation === "story-lines" ? new Promise(done => { reply = done; }) : Promise.resolve({});
  };
  const handle = mountStoryEditor(container, { chatId: "c1", problemId: "p3", contractVersion: 1, signal: new AbortController().signal, active: true, submission: { status: "empty" },
    input: { statement: "Continue the story.", payload: { ...three, modelSolution: "x" } }, onChange: () => {} } as never, { call });
  const lines = () => [...container.querySelectorAll("ol li")];
  assert.deepEqual(lines().map(li => li.getAttribute("data-by")), ["tutor", "learner", "tutor", "learner", "tutor"], "the payload's marks first");
  assert.deepEqual(calls.find(c => c.operation === "story-lines")?.input, { chatId: "c1", problemId: "p3" });
  reply({ lines: [{ by: "tutor", bold: [] }, { by: "learner", bold: [{ start: 4, end: 5 }] }, { by: "tutor", bold: [] }, { by: "tutor", struck: "朋友推荐他一家饭馆。", bold: [{ start: 2, end: 4 }] }] });
  await flush();
  assert.deepEqual(lines().map(li => li.getAttribute("data-by")), ["tutor", "learner", "tutor", "tutor", "tutor"], "the fix is the tutor's");
  assert.deepEqual([...lines()[1]!.querySelectorAll("strong")].map(node => node.textContent), ["逛"], "the word in bold in the learner's line");
  assert.equal(lines()[1]!.textContent, "Your sentence下午他去逛了公园。");
  const struck = lines()[3]!;
  assert.equal(struck.querySelector("s")!.textContent, "朋友推荐他一家饭馆。", "the learner's sentence struck through");
  assert.deepEqual([...struck.querySelectorAll("s strong")].map(node => node.textContent), ["推荐"], "bold in the struck sentence");
  assert.equal(struck.textContent, "Your sentence, missed朋友推荐他一家饭馆。The tutor's fix朋友给他推荐了一家饭馆。", "then the fix, each named for screen readers");
  assert.ok(struck.querySelector("s")!.compareDocumentPosition(struck.querySelector(".lh-story__said")!) & 4, "the fix after the struck sentence");
  assert.equal(struck.querySelector(".lh-story__said strong"), null, "never bold in a tutor line");
  handle.dispose();

  // A reply that does not fit the story keeps the payload's marks.
  const other = document.createElement("div");
  const kept = mountStoryEditor(other, { chatId: "c1", problemId: "p3", contractVersion: 1, signal: new AbortController().signal, active: true, submission: { status: "empty" },
    input: { statement: "?", payload: { ...story, modelSolution: "x" } }, onChange: () => {} } as never, { call: async operation => (operation === "story-lines" ? { lines: [{ by: "learner", bold: [] }] } : {}) });
  await flush();
  assert.deepEqual([...other.querySelectorAll("ol li")].map(li => li.getAttribute("data-by")), ["tutor", "learner", "tutor"], "a reply of another length is ignored");
  kept.dispose();

  // After "I don't know" the tutor's sentence is the tutor's, with nothing struck, and only tutor lines remain.
  const after = document.createElement("div");
  const dk = mountStoryEditor(after, { chatId: "c1", problemId: "p2", contractVersion: 1, signal: new AbortController().signal, active: true, submission: { status: "empty" },
    input: { statement: "?", payload: { ...story, story: [{ by: "tutor", text: "周六早上，小明去了北京。" }, { by: "learner", text: "他先去吃了早饭。" }], modelSolution: "x" } }, onChange: () => {} } as never,
  { call: async operation => (operation === "story-lines" ? { lines: [{ by: "tutor", bold: [] }, { by: "tutor", bold: [] }] } : {}) });
  await flush();
  assert.deepEqual([...after.querySelectorAll("ol li")].map(li => li.getAttribute("data-by")), ["tutor", "tutor", "tutor"]);
  assert.equal(after.querySelector("s"), null);
  dk.dispose();
});

it("\"Give me a start\" puts the start in the box once and makes the turn helped; a typed \"I don't know\" goes out as that with the start's state, and the box stays open", () => {
  const { container, box, start, states, click, document } = mount(story);
  box.value = "逛了公园。"; box.dispatchEvent(new document.defaultView!.Event("input"));
  assert.deepEqual(states.at(-1), { status: "ready", value: { status: "answered", text: "逛了公园。", startShown: false } });
  click(start);
  assert.equal(box.value, "下午他去 逛了公园。");
  assert.equal(start.disabled, true, "a start is given once");
  assert.equal(container.querySelector(".lh-story__helped")!.textContent, "Start given, so a right answer counts as correct with help.");
  assert.equal(container.querySelector(".lh-story__helped")!.getAttribute("role"), "status");
  assert.deepEqual(states.at(-1), { status: "ready", value: { status: "answered", text: "下午他去 逛了公园。", startShown: true } });
  assert.equal((container.querySelector(`#${start.getAttribute("aria-describedby")}`) as HTMLElement).hidden, true, "what the button does is no longer news");
  box.value = "I don't know"; box.dispatchEvent(new document.defaultView!.Event("input"));
  assert.equal(box.disabled, false);
  assert.deepEqual(states.at(-1), { status: "ready", value: { status: "answered", dontKnow: true, startShown: true } });
});

it("a typed \"I don't know\" waits while the turn's word is still being looked up, and other sentences do not", async () => {
  const document = newDocument(), container = document.createElement("div"), states: { status: string }[] = [];
  let reply!: (value: unknown) => void;
  mountStoryEditor(container, { chatId: "c1", problemId: "p1", contractVersion: 1, signal: new AbortController().signal, active: true, submission: { status: "empty" },
    input: { statement: "Continue the story.", payload: { ...story, form: "write_cued", cue: "a place with old things", modelSolution: "I know the museum." } }, onChange: (state: never) => states.push(state) } as never,
  { call: operation => (operation === "word-forms" ? new Promise(resolve => { reply = resolve; }) : Promise.resolve({})) });
  const box = container.querySelector("textarea")!;
  const type = (text: string) => { box.value = text; box.dispatchEvent(new document.defaultView!.Event("input")); return states.at(-1)!.status; };
  assert.deepEqual([type("We saw it."), type("I don't know")], ["ready", "unready"]);
  reply({ forms: { 1: "museum" } });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(states.at(-1), { status: "ready", value: { status: "answered", dontKnow: true, startShown: false } });
});

it("Tab walks to Give me a start, then on to the host's next field", () => {
  const { box, start, handle, document, submitRowContainer } = mount(story);
  trackFocus(document);
  assert.equal(handle.handleKeyDown?.("Tab"), "pass", "nothing of the card is focused: the host's Tab");
  box.focus();
  assert.equal(handle.handleKeyDown!("Tab"), "handled");
  assert.equal(document.activeElement, start, "the card's one button");
  assert.equal(handle.handleKeyDown!("Tab"), "pass", "past the last button the host's Tab goes on to Your thinking");
  assert.equal(handle.handleKeyDown!("Enter"), "handled", "Enter on a walked button is the button's");
  assert.equal(box.value, story.start, "it pressed Give me a start");
  assert.equal(document.activeElement, box);
  assert.equal(handle.handleKeyDown!("Enter"), "pass", "Enter in the box goes to the host, which sends a ready sentence");
  assert.equal(handle.handleKeyDown!("Tab"), "pass", "a used Give me a start is skipped");
  Object.assign(box, { selectionStart: box.value.length, selectionEnd: box.value.length });
  assert.equal(press(box, "ArrowDown").defaultPrevented, false, "Down is the box's own");
  handle.dispose();
  assert.equal(submitRowContainer.childElementCount, 0);
});

it("an inactive card locks the box and the button", () => {
  const { box, start, handle } = mount(story, false);
  assert.ok(box.disabled && start.disabled);
  handle.update({ active: true, submission: { status: "empty" } } as never);
  assert.ok(!box.disabled && !start.disabled);
});

it("the submitted card shows the unquoted sentence or the muted skip line, with its one badge", () => {
  const document = newDocument();
  const submitted = (submission: object) => {
    const container = document.createElement("div"), header = document.createElement("div");
    const { ui: host, badges } = ui();
    mountStorySubmitted(container, { chatId: "c1", problemId: "p1", contractVersion: 1, signal: new AbortController().signal, headerContainer: header,
      input: { statement: "?", payload: { ...story, modelSolution: "x" } }, submission } as never, { ui: host as never });
    return { text: container.querySelector("[data-test-learner-answer], .lh-skipped-answer")?.textContent,
      badges };
  };
  assert.deepEqual(submitted({ status: "answered", text: "下午他去逛了公园。", startShown: false }), { text: "下午他去逛了公园。", badges: ["Checking…"] });
  assert.deepEqual(submitted({ status: "answered", text: "下午他去逛了公园。", startShown: true }), { text: "下午他去逛了公园。", badges: ["Checking…"] });
  assert.deepEqual(submitted({ status: "answered", dontKnow: true, startShown: false }), { text: "Answered “I don't know”.", badges: ["Didn't know"] });
  const renderer = storyRenderer({ ui: ui().ui as never });
  assert.equal(renderer.id, "story_relay");
  assert.deepEqual(renderer.supportedContractVersions, [1]);
});

/** A turn's submitted card with a fake backend for practice-results and a fake changed notice. */
function submittedCard(submission: object, replies: unknown[]) {
  const document = newDocument();
  const container = document.createElement("div"), header = document.createElement("div");
  document.body.append(container);
  const { ui: host, badges } = ui();
  let notify: (event: { topic: string }) => void = () => {};
  let looks = 0;
  const queue = [...replies];
  let last: unknown = { answers: [] };
  const dispose = mountStorySubmitted(container, { chatId: "c1", problemId: "p1", contractVersion: 1, signal: new AbortController().signal, headerContainer: header,
    input: { statement: "?", payload: { ...story, modelSolution: "x" } }, submission } as never,
  { ui: host as never, call: async operation => {
      if (operation === "practice-results") { looks++; if (queue.length) last = queue.shift(); return last; }
      if (operation === "story-lines") return { lines: [{ by: "tutor", bold: [] }, { by: "tutor", struck: "他先吃早餐。", bold: [{ start: 2, end: 3 }] }] };
      if (operation === "chat-language") return { language: "zh" };
      return {};
    },
    onNotification: listener => { notify = listener; return () => { notify = () => {}; }; }, onAppEvent: () => () => {}, onResync: () => () => {} });
  return { container, header, badges, dispose, notify: () => notify({ topic: "changed" }), looks: () => looks, result: () => header.textContent,
    wordLine: () => container.querySelector(".lh-story-result__word")?.textContent ?? null, later: () => container.querySelector(".lh-result-later")?.textContent ?? null };
}
const SENTENCE = { status: "answered", text: "下午他去逛了公园。", startShown: false };
const turn = (state: string, result: string, owes = false) => ({ answers: [{ submission: SENTENCE, state, words: [{ form: "逛", pronunciation: "guàng", meaning: "to stroll", result, owes }] }] });

it("the turn's submitted card says Checking… in its badge, then on the changed notice fills in the result, the word with its pronunciation and meaning, and stops looking", async () => {
  const flush = () => new Promise(resolve => setTimeout(resolve, 0));
  const c = submittedCard(SENTENCE, [turn("checking", "checking"), turn("checked", "right")]);
  assert.equal(c.container.querySelector("[data-test-learner-answer]")!.textContent, "下午他去逛了公园。", "the sentence, unquoted");
  assert.equal(c.result(), "Checking…");
  await flush();
  assert.equal(c.looks(), 1);
  assert.equal(c.wordLine(), null, "no word before the check");
  const context = c.container.querySelector<HTMLButtonElement>(".host-disclosure")!;
  assert.equal(context.textContent, "The story so far");
  assert.equal(context.getAttribute("aria-expanded"), "false");
  assert.equal(c.container.querySelector(".lh-story__text"), null);
  assert.equal(c.container.querySelector("[data-test-disclosure]"), null, "not a Why/Answer shortcut target");
  assert.deepEqual([...context.parentElement!.parentElement!.children].map(node => node === context.parentElement ? "story" : node.className || "sentence"),
    ["lh-story__cue", "sentence", "lh-story-result", "story"]);
  const focused = trackFocus(c.container.ownerDocument);
  context.focus();
  context.click();
  const list = c.container.querySelector(".lh-story__text")!;
  assert.equal(list.getAttribute("aria-label"), "The story so far");
  assert.deepEqual([...list.querySelectorAll("li")].map(li => li.getAttribute("data-by")), ["tutor", "tutor", "tutor"]);
  assert.equal(list.querySelector("s strong")!.textContent, "吃");
  assert.equal(list.querySelector(".lh-story__said")!.getAttribute("lang"), "zh");
  c.notify();
  await flush();
  assert.equal(context.getAttribute("aria-expanded"), "true");
  assert.equal(c.container.querySelector(".lh-story__text"), list, "checking only changes the badge and the word above the story");
  assert.equal(focused(), context, "the result leaves focus on the disclosure");
  assert.equal(c.result(), "Correct");
  assert.equal(c.wordLine(), "逛 · guàng · to stroll");
  c.notify();
  await flush();
  assert.equal(c.looks(), 2, "a checked answer stops looking");
  c.dispose();
  const right = submittedCard(SENTENCE, [turn("checked", "right")]);
  await flush();
  assert.equal(right.result(), "Correct");
  assert.equal(right.wordLine(), "逛 · guàng · to stroll");
  assert.equal(right.later(), null, "a right answer owes nothing");
  right.dispose();
  assert.equal(right.container.children.length, 0);
});

it("a partial row shows Incorrect with comes back later; \"I don't know\" shows Didn't know at once; a skipped batch says Not checked; a given start is Correct with help", async () => {
  const flush = () => new Promise(resolve => setTimeout(resolve, 0));
  const miss = submittedCard(SENTENCE, [turn("checked", "miss", true)]);
  await flush();
  assert.equal(miss.result(), "Incorrect");
  assert.equal(miss.later(), "逛 comes back later.");
  const dontKnow = { status: "answered", dontKnow: true, startShown: false };
  const dk = submittedCard(dontKnow, [{ answers: [{ submission: dontKnow, state: "checked", words: [{ form: "逛", meaning: "to stroll", result: "didntKnow", owes: true }] }] }]);
  assert.equal(dk.container.querySelector(".lh-skipped-answer")!.textContent, "Answered “I don't know”.");
  assert.equal(dk.result(), "Didn't know", "at once, with no Checking…");
  await flush();
  assert.equal(dk.wordLine(), "逛 · to stroll");
  assert.equal(dk.later(), "逛 comes back later.");
  const skipped = submittedCard(SENTENCE, [turn("not_checked", "not_checked")]);
  await flush();
  assert.equal(skipped.result(), "Not checked");
  assert.equal(skipped.wordLine(), null);
  assert.equal(skipped.later(), null);
  const noRow = submittedCard(SENTENCE, [turn("checked", "not_checked")]);
  await flush();
  assert.equal(noRow.result(), "Not checked", "a checked turn with no row on its word");
  const helped = { ...SENTENCE, startShown: true };
  const started = submittedCard(helped, [{ answers: [{ ...turn("checked", "helped", true).answers[0], submission: helped }] }]);
  await flush();
  assert.deepEqual(started.badges, ["Checking…", "Correct with help"]);
  assert.equal(started.result(), "Correct with help", "one badge at a time");
});

it("a look that fails changes nothing on the turn's card, so the checked result an earlier look brought stays", async () => {
  const flush = () => new Promise(resolve => setTimeout(resolve, 0));
  const document = newDocument();
  const container = document.createElement("div"), header = document.createElement("div");
  const pending: { done(value: unknown): void; fail(error: unknown): void }[] = [];
  let notify!: (event: { topic: string }) => void;
  mountStorySubmitted(container, { chatId: "c1", problemId: "p1", contractVersion: 1, signal: new AbortController().signal, headerContainer: header,
    input: { statement: "?", payload: { ...story, modelSolution: "x" } }, submission: SENTENCE } as never,
  { ui: ui().ui as never, call: op => op === "practice-results" ? new Promise((done, fail) => pending.push({ done, fail })) : Promise.resolve({}), onNotification: listener => { notify = listener; return () => {}; } });
  notify({ topic: "changed" });
  pending[0]!.done(turn("checked", "right"));
  pending[1]!.fail(new Error("backend restarting"));
  await flush();
  assert.equal(header.textContent, "Correct");
  assert.equal(container.querySelector(".lh-story-result__word")!.textContent, "逛 · guàng · to stroll");
});

it("with two looks in flight, the older reply settling last does not undo the newer one on the turn's card", async () => {
  const flush = () => new Promise(resolve => setTimeout(resolve, 0));
  const document = newDocument();
  const container = document.createElement("div"), header = document.createElement("div");
  const pending: ((value: unknown) => void)[] = [];
  let notify!: (event: { topic: string }) => void;
  mountStorySubmitted(container, { chatId: "c1", problemId: "p1", contractVersion: 1, signal: new AbortController().signal, headerContainer: header,
    input: { statement: "?", payload: { ...story, modelSolution: "x" } }, submission: SENTENCE } as never,
  { ui: ui().ui as never, call: op => op === "practice-results" ? new Promise(done => pending.push(done)) : Promise.resolve({}), onNotification: listener => { notify = listener; return () => {}; } });
  notify({ topic: "changed" });
  pending[1]!(turn("checked", "right"));
  await flush();
  pending[0]!(turn("checking", "checking"));
  await flush();
  assert.equal(header.textContent, "Correct", "the stale reply is ignored");
});

/** The one rule of styles.css whose selector is exactly this, or "". */
const cssRule = (selector: string) => {
  const css = readFileSync(new URL("../../../src/repository/styles.css", import.meta.url), "utf8");
  return css.split("\n").find(line => line.startsWith(`${selector} {`)) ?? "";
};

it("the struck sentence is drawn at the story's own size in the story's text colour, so it reads in dark and light, and is struck through in the miss colour", () => {
  const rule = cssRule(".lh-story__struck");
  assert.doesNotMatch(rule, /font-size/, "the story's normal text size");
  assert.doesNotMatch(rule, /--muted-foreground/, "not the muted grey");
  assert.match(rule, /color: color-mix\(in srgb, var\(--foreground[^;]*\);/, "the story's text colour");
  assert.match(rule, /text-decoration: line-through;/);
  assert.match(rule, /text-decoration-color: var\(--lh-error/);
  assert.match(rule, /text-decoration-thickness: 2px;/, "still clearly struck");
});

it("the learner's story lines use a neutral colour from the host's tokens, not the accent, so in the light theme they cannot read as the Miss red or the red strike line", () => {
  const css = readFileSync(new URL("../../../src/repository/styles.css", import.meta.url), "utf8");
  const said = /\.lh-story__line\[data-by="learner"\] \.lh-story__said \{([^}]*)\}/.exec(css)?.[1] ?? "";
  const accent = /--lh-accent|--accent|--primary|--ring|--lh-error|--destructive/;
  assert.doesNotMatch(said, accent, "the learner's lines name no accent token");
  assert.match(said, /border-bottom: 2px solid var\(--muted-foreground, #8d8d8d\);/);
  assert.match(said, /background: color-mix\(in srgb, var\(--muted-foreground, #8d8d8d\) 13%, transparent\);/);
});
