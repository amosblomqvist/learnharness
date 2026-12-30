/** The side panel from fake handler data: section and keyboard behavior, and the learner's word details. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { shortDate } from "../../../src/repository/page/words-nodes.ts";
import { fixedSince, ladderView } from "../../../src/repository/tools.ts";
import { HEARD_DONE_LINE, ONE_DAY, SCHEDULE, byStep, stillNeeds } from "../../../src/repository/page/words-text.ts";
import { change, fakeDeps, flush, mountWordPage, newDocument, overview, press, select, trackFocus } from "../words-dom.ts";
import { billDetail, obs, plainDetail } from "./word-panel-fixtures.ts";
import type { WordDetail } from "../../../src/repository/page/word-panel.ts";

async function mounted(pick: Record<string, (id: number) => WordDetail>) {
  const document = newDocument();
  const container = document.createElement("div");
  document.body.append(container);
  const data = overview();
  const byId = new Map(data.items.map(w => [w.id, w]));
  const details = (id: number) => (pick[byId.get(id)!.form] ?? (i => plainDetail(i, byId.get(i)!.form)))(id);
  const deps = fakeDeps(document, {
    overview: () => data,
    "item-detail": input => details((input as { itemId: number }).itemId),
  });
  let focusOptions: FocusOptions | undefined;
  const focused = trackFocus(document, options => { focusOptions = options; });
  mountWordPage(container, new AbortController().signal, deps);
  await flush();
  const tileOf = (form: string) => [...container.querySelectorAll(".lr-words-tile")].find(t => t.querySelector(".lr-words-tile__form")!.textContent === form)!;
  const open = async (form: string) => { (tileOf(form).querySelector(".lr-words-tile__open") as HTMLButtonElement).click(); await flush(); return container.querySelector(".lr-words-panel") as HTMLElement; };
  const idOf = (form: string) => data.items.find(w => w.form === form)!.id;
  const remove = (form: string) => { data.items = data.items.filter(word => word.form !== form); };
  return { document, container, deps, byId, open, tileOf, idOf, focused, remove, focusOptions: () => focusOptions };
}
const text = (node: Element | null) => node?.textContent ?? "";

test("a tile opens the side panel, labelled, with the grid still there; its tile is marked and the close button takes focus", async () => {
  const page = await mounted(({ "买单": billDetail }));
  const panel = await page.open("买单");
  assert.ok(panel, "the panel");
  assert.equal(panel.getAttribute("aria-label"), "Word page: 买单");
  const layout = page.container.querySelector(".lr-words__layout")!;
  assert.ok(layout.querySelector(":scope > .lr-words__main .lr-words-grid"), "the grid stays");
  assert.ok(panel.parentElement?.parentElement === layout, "the side panel and grid share the record's layout");
  assert.equal(page.container.querySelector(".lr-words")!.getAttribute("data-panel"), "open");
  assert.deepEqual(page.deps.calls.filter(c => c.method === "item-detail").map(c => c.input), [{ itemId: page.idOf("买单") }]);
  assert.equal(page.tileOf("买单").getAttribute("data-open"), "true");
  assert.ok(page.focused() === panel.querySelector(".lr-words-panel__close button")); // identity only: printing DOM nodes hangs
});

test("the sections are in order and use app disclosures, all open except How the level was decided", async () => {
  const page = await mounted(({ "买单": billDetail }));
  const panel = await page.open("买单");
  const head = panel.querySelector(".lr-words-panel__head")!;
  assert.equal(text(head.querySelector(".lr-words-panel__form")), "买单");
  assert.equal(head.querySelector(".lr-words-panel__form")!.getAttribute("lang"), "zh");
  assert.equal(text(panel.querySelector(".lr-words-panel__meaning")), "to pay the bill");
  assert.ok(text(panel.querySelector(".lr-words-panel__sub")).includes("also written 埋单"));
  const sections = [...panel.querySelectorAll(".lr-words-section")].map(s => s.getAttribute("data-section"));
  assert.deepEqual(sections, ["pronunciation", "level", "ladders", "mistakes", "met", "schedule", "decided"]);
  assert.ok(head.compareDocumentPosition(panel.querySelector('[data-section="pronunciation"]')!) & 4, "the word comes first");
  for (const key of sections) {
    assert.equal(panel.querySelector(`[data-section="${key}"] .host-disclosure`)!.getAttribute("aria-expanded"), String(key !== "decided"));
  }
  assert.equal(text(panel.querySelector('[data-section="decided"]')), "How the level was decided");
});

test("section state follows the page across words and is retained when a section is briefly absent", async () => {
  const page = await mounted({ "买单": billDetail });
  const panel = await page.open("买单");
  const toggle = (key: string) => panel.querySelector<HTMLButtonElement>(`[data-section="${key}"] .host-disclosure`)!;
  toggle("pronunciation").click();
  toggle("ladders").click();
  toggle("decided").click();
  assert.ok(panel.querySelector(".lr-words-quote"), "other sections stay open");
  assert.equal(panel.querySelector(".lr-words-ladder"), null);
  press(panel, "ArrowRight");
  await flush();
  assert.equal(panel.getAttribute("aria-label"), "Word page: 服务员");
  assert.equal(toggle("pronunciation"), null, "no rows in this word's details");
  assert.equal(toggle("ladders").getAttribute("aria-expanded"), "false");
  assert.equal(toggle("decided").getAttribute("aria-expanded"), "true");
  press(panel, "ArrowLeft");
  await flush();
  assert.equal(toggle("pronunciation").getAttribute("aria-expanded"), "false");
  toggle("ladders").click();
  assert.equal(panel.querySelectorAll(".lr-words-ladder").length, 2);
});

test("the pronunciation switch updates the line under an open word immediately, without re-reading it", async () => {
  const page = await mounted({ "买单": billDetail });
  const panel = await page.open("买单");
  const toggle = page.container.querySelector<HTMLInputElement>('[data-control="pronunciation"]')!;
  const line = () => panel.querySelector(".lr-words-panel__pron");
  const detailReads = () => page.deps.calls.filter(c => c.method === "item-detail").length;
  assert.equal(line(), null);
  const before = detailReads();
  toggle.checked = true;
  toggle.dispatchEvent(new page.document.defaultView!.Event("change"));
  assert.equal(text(line()), "mǎidān");
  assert.equal(line()!.previousElementSibling!.className, "lr-words-panel__word");
  assert.equal(line()!.firstElementChild!.getAttribute("lang"), "zh");
  assert.equal(text(page.tileOf("买单").querySelector(".lr-words-tile__pron")), text(line()));
  toggle.checked = false;
  toggle.dispatchEvent(new page.document.defaultView!.Event("change"));
  assert.equal(line(), null);
  assert.equal(detailReads(), before);
});

test("pronunciations show as rows with their notation and meaning", async () => {
  const page = await mounted(({ "买单": billDetail }));
  const panel = await page.open("买单");
  const rows = [...panel.querySelectorAll('[data-section="pronunciation"] tbody tr')].map(r => [...r.querySelectorAll("td")].map(td => td.textContent));
  assert.deepEqual(rows, [["mǎidān", "pinyin", "to pay the bill"]]);
});

test("every part of the pronunciation table names its role, so a stacked one keeps its headings for a screen reader", async () => {
  const page = await mounted(({ "买单": billDetail }));
  const table = (await page.open("买单")).querySelector(".lr-words-pron")!;
  const roles = [table, ...table.querySelectorAll("*")].map(n => [n.tagName.toLowerCase(), n.getAttribute("role")].join(" "));
  assert.deepEqual(roles, ["table table", "thead rowgroup", "tr row", "th columnheader", "th columnheader", "th columnheader", "tbody rowgroup", "tr row", "td cell", "td cell", "td cell"]);
  assert.deepEqual([...table.querySelectorAll("th")].map(th => [th.textContent, th.getAttribute("scope")]), [["Pronunciation", "col"], ["Notation", "col"], ["Meaning it goes with", "col"]]);
});

test("the level is the tutor's assessment, named for what it is; a word never assessed says so", async () => {
  const page = await mounted(({ "买单": billDetail }));
  let panel = await page.open("买单");
  const level = panel.querySelector('[data-section="level"]')!;
  assert.equal(text(level.querySelector(".lr-words-level__name")), "Produces with help");
  assert.equal(level.querySelector(".lr-words-level__name")!.getAttribute("data-level"), "produces_with_help", "for its colour");
  assert.equal(text(level.querySelector(".lr-words-date")), shortDate("2026-11-27T13:00:00.000Z"));
  panel = await page.open("刷卡");
  assert.equal(panel.querySelector('[data-section="level"] .lr-words-level'), null);
  // Every empty section is one note in the same look.
  panel.querySelector<HTMLButtonElement>('[data-section="decided"] .host-disclosure')!.click();
  for (const [key, line] of [["level", "Not assessed yet."], ["mistakes", "No mistakes on this word."], ["met", "No examples yet."], ["decided", "No assessment yet."], ["schedule", SCHEDULE.notYet]] as const) {
    const body = panel.querySelector(`[data-section="${key}"] .lr-words-section__body`)!;
    assert.deepEqual([...body.children].map(node => [node.className, text(node)]), [["lr-words-small", line]], key);
    assert.equal(text(panel.querySelector(`[data-section="${key}"] .lr-words-section__stat`)), "", `${key} has no count`);
    assert.equal(panel.querySelector(`[data-section="${key}"]`)!.hasAttribute("data-counted"), false);
  }
});

test("a level the app moved into its range is not called the tutor's assessment", async () => {
  const moved = (id: number): WordDetail => {
    const detail = billDetail(id);
    return { ...detail, assessments: [{ ...detail.assessments[0]!, id: 2, level: "understands", model: "code", reason: "Moved by the app into the range its ladders allow. A fresh assessment follows.", created_at: "2026-11-30T09:00:00.000Z" }, ...detail.assessments] };
  };
  const page = await mounted(({ "买单": moved }));
  const level = (await page.open("买单")).querySelector('[data-section="level"]')!;
  assert.equal(text(level.querySelector(".lr-words-small")), "Adjusted by the app.");
  assert.equal(text(level.querySelector(".lr-words-date")), shortDate("2026-11-30T09:00:00.000Z"));
  assert.ok(!text(level).includes("tutor"), "the tutor did not judge it");
});

// Changed: each step is an ability with its state chip (not tested, not passed yet,
// passed, reliable) and a three-state mark; an open miss adds a missed chip with its date; a passed ability says what it
// still needs; nothing is cancelled; the track title has no count. Built on the rebuilt 买单 fixture.
test("ladder steps are abilities with their state chips, marks and dates; a missed chip on an open miss; what a passed ability still needs; a helped answer is a note; the next test is the code's", async () => {
  const page = await mounted(({ "买单": billDetail }));
  const panel = await page.open("买单");
  const written = panel.querySelector('.lr-words-ladder[data-track="written"]')!;
  assert.equal(text(written.querySelector(".lr-words-ladder__title")), "Written", "no count");
  const steps = [...written.querySelectorAll("li")];
  assert.deepEqual(steps.map(s => text(s.querySelector(".lr-words-step__ability"))), ["Recognise it", "Recall it with a cue", "Recall it without a cue", "Use it in your own sentence"]);
  assert.deepEqual(steps.map(s => s.getAttribute("data-state")), ["reliable", "passed", "passed", "not_passed"]);
  // Every row's right side: the state chip (and a missed chip on an open miss), then a date cell, so they line up.
  for (const step of steps) {
    const cells = [...step.children].map(c => c.className);
    assert.deepEqual(cells.slice(0, 4), ["lr-words-step__number", "lr-words-step__name", "lr-words-step__status", "lr-words-step__date"]);
  }
  const chips = (step: Element) => [...step.querySelectorAll(".lr-words-step__status .lr-words-mark")].map(m => [m.getAttribute("data-mark"), text(m)]);
  assert.deepEqual(steps.map(chips), [[["reliable", "reliable"]], [["passed", "passed"], ["missed", "missed"]], [["passed", "passed"]], [["not-passed", "not passed yet"]]]);
  // The state is a shape too: the mark beside the name is full, half or empty, and hidden from screen readers, which read the chip.
  const marks = steps.map(s => s.querySelector(".lr-words-step__name .lr-words-step__mark")!);
  assert.deepEqual(marks.map(m => m.getAttribute("data-fill")), ["full", "half", "half", "empty"]);
  assert.ok(marks.every(m => m.getAttribute("aria-hidden") === "true"));
  assert.deepEqual(steps.map(s => text(s.querySelector(".lr-words-step__date"))),
    [shortDate("2026-11-26T11:15:00.000Z"), shortDate("2026-11-27T10:00:00.000Z"), shortDate("2026-11-26T11:00:00.000Z"), ""], "a pass's date; on an open miss, the miss's date");
  const notes = (step: Element) => [...step.querySelectorAll(".lr-words-step__note > *")].map(n => text(n));
  assert.deepEqual(steps.map(notes), [
    [],
    ["Still needs three right answers, on two different days, in two kinds of question.", `Helped answer ${shortDate("2026-11-27T11:00:00.000Z")}.`],
    ["Still needs two more right answers, on another day, in two kinds of question."],
    [`Helped answer ${shortDate("2026-11-25T12:00:00.000Z")}.`],
  ]);
  assert.ok(!/cancel/i.test(text(panel)), "nothing is cancelled anywhere");
  assert.ok(!/\d+ of \d+/.test(text(panel.querySelector('[data-section="ladders"]'))), "no counts on screen");
  assert.ok(steps[1]!.querySelector('.lr-words-step__name .lr-words-mark[data-mark="next"]'), "the next step is marked after its name");
  assert.equal(steps[1]!.querySelector('.lr-words-step__status [data-mark="next"]'), null);
  assert.equal(text(written.querySelector(".lr-words-ladder__next")), "Next test: Recall it with a cue");
  assert.equal(text(written.querySelector(".lr-words-ladder__next b")), "Recall it with a cue");
  for (const step of steps) assert.ok(!/read_pick|write_cued|write_free|own_sentence/.test(text(step)), "no form names");
  const heard = panel.querySelector('.lr-words-ladder[data-track="heard"]')!;
  assert.equal(text(heard.querySelector(".lr-words-ladder__title")), "Heard");
  assert.deepEqual([...heard.querySelectorAll("li")].map(s => s.getAttribute("data-state")), ["passed", "passed"]);
  assert.deepEqual([...heard.querySelectorAll("li")].map(notes), [["Still needs one more right answer, in two kinds of question."], ["Still needs two more right answers, on another day, in two kinds of question."]]);
  assert.equal(text(heard.querySelector(".lr-words-ladder__next")), "Next test: Write down what you heard", "no open miss: nothing about staying");
  assert.equal(text(panel.querySelector(".lr-words-unprompted")), "Used on your own 2 times.");
});

/** A word's panel from answers run through the ladder's own code, as item-detail builds it. */
async function built(answers: (ReturnType<typeof obs> & { question_type?: string | null })[], reliableSince?: string, twoTypesSince?: string) {
  const observations = [...answers].reverse().map(o => ({ ...o, fixed: fixedSince(o, answers) }));
  const page = await mounted(({ "服务员": id => plainDetail(id, "服务员", { observations, ladder: ladderView(answers, reliableSince, twoTypesSince) }) }));
  const panel = await page.open("服务员");
  const rows = (track: string) => [...panel.querySelectorAll(`.lr-words-ladder[data-track="${track}"] li`)];
  const notes = (step: Element) => [...step.querySelectorAll(".lr-words-step__note > *")].map(n => text(n));
  return { panel, rows, notes };
}
const at = (y: number, m: number, d: number, h = 10, min = 0) => new Date(y, m - 1, d, h, min).toISOString();
const R = at(2026, 11, 1);
/** A time the two-types rule turned on after every answer of these cases. */
const RULE_ON = at(2026, 11, 20);

test("a miss on an ability that was reliable says so, its passes stay and it must be earned again; the easier ability stays reliable", async () => {
  const answers = [1, 2, 3].map(d => obs({ occurred_at: at(2026, 11, d) })).concat(obs({ occurred_at: at(2026, 11, 4), outcome: "wrong" }));
  const { rows, notes } = await built(answers, R, RULE_ON);
  const [pick, cued] = rows("written");
  assert.equal(pick!.getAttribute("data-state"), "reliable");
  assert.deepEqual(notes(pick!), []);
  assert.equal(cued!.getAttribute("data-state"), "passed");
  const day = shortDate(at(2026, 11, 4));
  assert.deepEqual(notes(cued!), [`Reliable until the miss on ${day}.`, "Still needs three right answers, on two different days, in two kinds of question."]);
});

test("right answers on one study day only still need a right answer on another day; old answers still need three", async () => {
  const oneDay = [at(2026, 11, 2, 9), at(2026, 11, 2, 12), at(2026, 11, 2, 23, 30), at(2026, 11, 3, 3, 30)].map(t => obs({ occurred_at: t }));
  let { rows, notes } = await built(oneDay, R);
  assert.equal(rows("written")[1]!.getAttribute("data-state"), "passed");
  assert.deepEqual(notes(rows("written")[1]!), ["Still needs a right answer on another day, in two kinds of question."]);
  ({ rows, notes } = await built([1, 2, 3].map(d => obs({ occurred_at: at(2026, 10, d) })), R));
  assert.deepEqual(rows("written").slice(0, 2).map(r => r.getAttribute("data-state")), ["passed", "passed"], "answers before the upgrade pass and never count");
  assert.deepEqual(notes(rows("written")[1]!), ["Still needs three right answers, on two different days, in two kinds of question."]);
});

test("the panel shows what's still needed after a miss before or after the reliability upgrade", async () => {
  // A miss on 15 Oct and a right answer on 20 Oct, both before the upgrade of 1 Nov: counting starts at the upgrade.
  let { rows, notes } = await built([obs({ occurred_at: at(2026, 10, 15), outcome: "wrong" }), obs({ occurred_at: at(2026, 10, 20) })], R);
  assert.equal(rows("written")[1]!.getAttribute("data-state"), "passed");
  assert.deepEqual(notes(rows("written")[1]!), ["Still needs three right answers, on two different days, in two kinds of question."]);
  // A miss exactly at the upgrade, then a pass: the new pass counts.
  ({ rows, notes } = await built([obs({ occurred_at: R, outcome: "wrong" }), obs({ occurred_at: at(2026, 11, 2) })], R));
  assert.deepEqual(notes(rows("written")[1]!), ["Still needs two more right answers, on another day, in two kinds of question."]);
});

test("an open miss on an ability with no pass says when; a heard ladder whose top is reliable says so", async () => {
  const answers = [obs({ occurred_at: at(2026, 11, 2), outcome: "wrong" }),
    ...[2, 3, 4].map(d => obs({ occurred_at: at(2026, 11, d, 12), modality: "heard", task: "cued_recall", question_form: "hear_type", step: { track: "heard", form: "hear_type" } }))];
  const { panel, rows } = await built(answers, R, RULE_ON);
  const cued = rows("written")[1]!;
  assert.equal(cued.getAttribute("data-state"), "not_passed");
  assert.deepEqual([...cued.querySelectorAll(".lr-words-step__status .lr-words-mark")].map(m => text(m)), ["not passed yet", "missed"]);
  assert.equal(text(cued!.querySelector(".lr-words-step__date")), shortDate(at(2026, 11, 2)));
  assert.deepEqual(rows("heard").map(r => r.getAttribute("data-state")), ["reliable", "reliable"]);
  assert.equal(text(panel.querySelector('.lr-words-ladder[data-track="heard"] .lr-words-ladder__next')), HEARD_DONE_LINE);
  assert.equal(HEARD_DONE_LINE, "Heard forms reliable.");
});

test("what a passed ability still needs, in words and never as a count; it names a kind of question when one is missing", () => {
  assert.equal(stillNeeds({ answers: 0, days: 0, types: 2 }), "Still needs three right answers, on two different days.");
  assert.equal(stillNeeds({ answers: 1, days: 1, types: 2 }), "Still needs two more right answers, on another day.");
  assert.equal(stillNeeds({ answers: 2, days: 1, types: 2 }), "Still needs one more right answer, on another day.");
  assert.equal(stillNeeds({ answers: 2, days: 2, types: 2 }), "Still needs one more right answer.");
  assert.equal(stillNeeds({ answers: 4, days: 1, types: 2 }), "Still needs a right answer on another day.");
  assert.equal(stillNeeds({ answers: 3, days: 2, types: 1 }), "Still needs a right answer in another kind of question.");
  assert.equal(stillNeeds({ answers: 1, days: 1, types: 1 }), "Still needs two more right answers, on another day, in another kind of question.");
  assert.equal(stillNeeds({ answers: 0, days: 0, types: 0 }), "Still needs three right answers, on two different days, in two kinds of question.");
});

test("a word with no written pass shows Recall it with a cue as the next test, as practice will ask", async () => {
  const page = await mounted(({}));
  const panel = await page.open("筷子");
  assert.equal(text(panel.querySelector('.lr-words-ladder[data-track="written"] .lr-words-ladder__next')), "Next test: Recall it with a cue");
  assert.equal(text(panel.querySelector('.lr-words-ladder[data-track="heard"] .lr-words-ladder__next')), "Next test: Write down what you heard");
  assert.equal(panel.querySelector(".lr-words-unprompted"), null, "no unprompted use, no line");
});

test("Mistakes and fixes: every wrong or partial answer newest first, helped or not, fixed since when answered right later; unnatural answers with both wordings", async () => {
  const page = await mounted(({ "买单": billDetail }));
  const panel = await page.open("买单");
  const items = [...panel.querySelectorAll('[data-section="mistakes"] .lr-words-entry')];
  assert.equal(items.length, 3);
  assert.ok(text(items[0]!).includes("服务员，我要卖单。") && text(items[0]!).includes("服务员，我要买单。"), "what was written and the correct form");
  assert.ok(text(items[0]!).includes("wrong"));
  assert.ok(!text(items[0]!).includes("fixed since"), "the only right answer after it was helped");
  assert.ok(text(items[1]!).includes("Your wording") && text(items[1]!).includes("我买单今天") && text(items[1]!).includes("今天我买单"), "an unnatural answer's two wordings");
  assert.ok(text(items[2]!).includes("partly right"));
  assert.ok(text(items[2]!).includes("fixed since"), "answered right at that step afterwards");
  assert.ok(text(items[0]!).includes("Written: Recall it with a cue"));
  assert.equal(text(panel.querySelector('[data-section="mistakes"] .host-disclosure')), "Mistakes and fixes");
  assert.equal(text(panel.querySelector('[data-section="mistakes"] .lr-words-section__stat')), "3", "the count is apart from the label");
  const section = panel.querySelector('[data-section="mistakes"]')!;
  assert.deepEqual([section.getAttribute("role"), section.getAttribute("aria-label")], ["group", "Mistakes and fixes, 3"], "and is said with it");
  assert.equal(section.querySelector(".lr-words-section__stat")!.getAttribute("aria-hidden"), "true");
});

test("a miss cleared by a later pass at a harder step is no longer missed on its step; it is a past mistake marked fixed since", async () => {
  // Built by the ladder's own code, as item-detail builds it: a pass, a miss, then a harder pass. Changed with the ladder
  // rework: the miss cancels nothing, so the first pass keeps its own date.
  const answers = [
    obs({ occurred_at: "2026-11-20T10:00:00.000Z", quote: "服务员。" }),
    obs({ occurred_at: "2026-11-21T10:00:00.000Z", outcome: "wrong", quote: "服务圆。", fix: "服务员。" }),
    obs({ occurred_at: "2026-11-22T10:00:00.000Z", task: "free_recall", question_form: "write_free", step: { track: "written", form: "write_free" }, quote: "服务员，买单。" }),
  ];
  const observations = [...answers].reverse().map(o => ({ ...o, fixed: fixedSince(o, answers) }));
  // The upgrade is before the miss, so counting starts again from the miss.
  const waiter = (id: number) => plainDetail(id, "服务员", { observations, ladder: ladderView(answers, "2026-11-01T00:00:00.000Z") });
  const page = await mounted(({ "服务员": waiter }));
  const panel = await page.open("服务员");
  const written = panel.querySelector('.lr-words-ladder[data-track="written"]')!;
  const steps = [...written.querySelectorAll("li")];
  assert.deepEqual(steps.map(s => s.getAttribute("data-state")), ["passed", "passed", "passed", "not_tested"], "no open miss on Recall it with a cue");
  assert.equal(steps[1]!.querySelector('[data-mark="missed"]'), null, "no missed chip once the miss is cleared");
  assert.deepEqual(steps.map(s => text(s.querySelector(".lr-words-step__date"))),
    [byStep(3), shortDate("2026-11-20T10:00:00.000Z"), shortDate("2026-11-22T10:00:00.000Z"), ""], "a pass implied by a harder pass says which step; the first pass stands with its date");
  assert.ok(!text(written).includes("cancelled"), "nothing is cancelled");
  const mistakes = [...panel.querySelectorAll('[data-section="mistakes"] .lr-words-entry')];
  assert.equal(mistakes.length, 1);
  assert.ok(text(mistakes[0]!).includes("服务圆。") && text(mistakes[0]!).includes("fixed since"));
  assert.equal(mistakes[0]!.getAttribute("data-fixed"), "true");
});

test("Where you met it: quotes newest first, each linked to its session by title and date; wrong quotes show their fix; claims are dated lines", async () => {
  const kuaizi = (id: number) => plainDetail(id, "筷子", { said_unknown: true,
    observations: [obs({ modality: null, task: null, help: null, outcome: null, claim: "dont_know", used_form: null, quote: "筷子是什么？", step: null, chat_id: "c-p", chatTitle: "Restaurant practice", occurred_at: "2026-11-26T08:00:00.000Z" })] });
  const page = await mounted(({ "买单": billDetail, "筷子": kuaizi }));
  let panel = await page.open("买单");
  const met = panel.querySelector('[data-section="met"]')!;
  const entries = [...met.querySelectorAll(".lr-words-entry")];
  assert.equal(entries.length, 5, "the newest five");
  assert.equal(text(entries[0]!.querySelector(".lr-words-quote")), "我来买单。");
  assert.equal(entries[0]!.querySelector(".lr-words-quote")!.getAttribute("lang"), "zh");
  const link = entries[0]!.querySelector(".lr-words-session") as HTMLButtonElement;
  assert.equal(text(link), "Paying the bill");
  assert.equal(text(entries[0]!.querySelector(".lr-words-date")), shortDate("2026-11-27T09:00:00.000Z"));
  link.click();
  assert.deepEqual(page.deps.sessions, ["c-y"], "opens the session, not the message");
  assert.ok(text(entries[2]!).includes("Fix: 服务员，我要买单。"));
  (met.querySelector(".lr-words-more") as HTMLButtonElement).click();
  panel = page.container.querySelector(".lr-words-panel") as HTMLElement;
  const all = [...panel.querySelectorAll('[data-section="met"] .lr-words-entry')];
  assert.equal(all.length, 13, "Show all");
  assert.ok(text(all[7]!).includes("deleted chat"), "a deleted session is named, not linked");
  assert.equal(text(panel.querySelector('[data-section="met"] .lr-words-more')), "Show newest five");
  panel = await page.open("筷子");
  assert.ok(text(panel.querySelector('[data-section="met"]')).includes("You said you did not know this."));
  assert.ok(text(panel.querySelector('[data-section="schedule"]')).includes("Not scheduled. You said you don't know it, so it waits for a lesson."));
});

test("a word saved only by a hinge tap says it asked what the word means and is not scheduled yet, never that the learner said they don't know it", async () => {
  const schedule = { due: "2026-11-20T04:00:00.000Z", last_review: "2026-11-19T10:00:00.000Z", lapses: 0, reps: 1, stability: 1, difficulty: 5, state: 1 };
  const tap = { claim: "asked_meaning", quote: "(tapped the word for its meaning)", occurred_at: "2026-11-19T10:00:00.000Z", chat_id: "c-p", chatTitle: "Restaurant practice", chatCreatedAt: null };
  const page = await mounted(({ "菜单": id => plainDetail(id, "菜单", { said_unknown: false, waits_for_answer: true, schedule, claims: [tap],
    observations: [obs({ modality: null, task: null, help: null, outcome: null, claim: "asked_meaning", used_form: null, quote: tap.quote, step: null, chat_id: "c-p", occurred_at: tap.occurred_at })] }) }));
  const panel = await page.open("菜单");
  assert.ok(text(panel).includes("You asked what this means."));
  assert.ok(!text(panel).includes("You said"), "nothing says the learner said they don't know it");
  const schedulePart = panel.querySelector('[data-section="schedule"]')!;
  assert.ok(text(schedulePart).includes(SCHEDULE.notYet));
  assert.ok(!text(schedulePart).includes(SCHEDULE.last), "no last review for a word that is not scheduled");
});

test("Show all keeps keyboard focus in the panel: on the first newly shown entry, and Show newest five stays on its button", async () => {
  const page = await mounted(({ "买单": billDetail }));
  const active = trackFocus(page.document);
  const panel = await page.open("买单");
  const more = () => page.container.querySelector('[data-section="met"] .lr-words-more') as HTMLButtonElement;
  more().focus();
  (active() as HTMLButtonElement).click();
  const entries = [...page.container.querySelectorAll('[data-section="met"] .lr-words-entry')];
  assert.equal(entries.length, 13);
  assert.ok(active() === entries[5], "the first entry Show all added"); // identity only: printing DOM nodes hangs
  assert.ok(panel.contains(active()), "so Tab goes on from inside the panel");
  more().focus();
  (active() as HTMLButtonElement).click();
  assert.ok(active() === more(), "Show newest five gives focus to Show all");
  assert.equal(page.container.querySelectorAll('[data-section="met"] .lr-words-entry').length, 5);
});

test("Where you met it shows an unnatural right answer once: your wording and the natural one, not the sentence again", async () => {
  const page = await mounted(({ "买单": billDetail }));
  const panel = await page.open("买单");
  const entry = [...panel.querySelectorAll('[data-section="met"] .lr-words-entry')].find(e => e.querySelector('.lr-words-mark[data-mark="unnatural"]'))!;
  assert.ok(entry.querySelector(".lr-words-quote") === null, "no quote line above the pair"); // identity only: printing DOM nodes hangs
  const values = [...entry.querySelectorAll(".lr-words-pair__value")].map(v => text(v));
  assert.deepEqual(values, ["我买单今天", "今天我买单"]);
});

test("a word that is not scheduled shows no last review; a word with only claims and no schedule says it is not scheduled yet; a due word with only a claim gets the normal lines", async () => {
  const claim = obs({ modality: null, task: null, help: null, outcome: null, claim: "knows", used_form: null, quote: "我知道", step: null });
  const schedule = { due: "2026-11-20T04:00:00.000Z", last_review: "2026-11-19T10:00:00.000Z", lapses: 0, reps: 1, stability: 1, difficulty: 5, state: 1 };
  const page = await mounted(({
    "筷子": id => plainDetail(id, "筷子", { said_unknown: true, schedule, observations: [obs({ ...claim, claim: "dont_know" })] }),
    "菜单": id => plainDetail(id, "菜单", { observations: [claim] }),
    "刷卡": id => plainDetail(id, "刷卡", { observations: [claim], schedule, dueNow: true }),
  }));
  let schedulePart = (await page.open("筷子")).querySelector('[data-section="schedule"]')!;
  assert.ok(text(schedulePart).includes(SCHEDULE.saidUnknown));
  assert.ok(!text(schedulePart).includes(SCHEDULE.last), "no last review for a word that is not scheduled");
  schedulePart = (await page.open("菜单")).querySelector('[data-section="schedule"]')!;
  assert.ok(text(schedulePart).includes(SCHEDULE.notYet));
  assert.ok(!text(schedulePart).includes("A claim never makes a word due"));
  schedulePart = (await page.open("刷卡")).querySelector('[data-section="schedule"]')!;
  assert.ok(text(schedulePart).includes(SCHEDULE.dueNow) || text(schedulePart).includes("Overdue since"), "due, as its tag says");
  assert.ok(!text(schedulePart).includes("Not scheduled"));
});

test("the review schedule reports overdue dates, and the folded assessment gives the tutor's reasons", async () => {
  const page = await mounted(({ "买单": billDetail }));
  const panel = await page.open("买单");
  const schedule = panel.querySelector('[data-section="schedule"]')!;
  assert.ok(text(schedule).includes(`Overdue since ${shortDate("2026-11-27T09:00:00.000Z")}`));
  assert.ok(text(schedule).includes("Times forgotten"));
  assert.ok(text(schedule).includes("1"));
  const decided = panel.querySelector('[data-section="decided"]')!;
  decided.querySelector<HTMLButtonElement>(".host-disclosure")!.click();
  assert.ok(text(decided).includes("Asked for the bill unaided, then wrote 卖单."));
  assert.ok(text(decided).includes("Mixes up 买 and 卖."));
});

test("the one-day note shows only when every answer is from one day", async () => {
  const sameDay = (id: number) => plainDetail(id, "刷卡", { observations: [obs({ occurred_at: "2026-11-27T11:00:00.000Z" }), obs({ occurred_at: "2026-11-27T08:00:00.000Z" })] });
  const page = await mounted(({ "买单": billDetail, "刷卡": sameDay }));
  let panel = await page.open("刷卡");
  assert.ok(text(panel.querySelector('[data-section="level"]')).includes(ONE_DAY));
  panel = await page.open("买单");
  assert.ok(!text(panel.querySelector('[data-section="level"]')).includes(ONE_DAY));
});

test("Left/Right step through the tiles, and closing returns focus to the tile", async () => {
  const page = await mounted(({ "买单": billDetail }));
  const panel = await page.open("买单");
  const closeButton = () => panel.querySelector<HTMLButtonElement>(".lr-words-panel__close button")!;
  assert.equal(panel.getAttribute("aria-label"), "Word page: 买单");
  press(panel, "ArrowRight");
  await flush();
  assert.equal(panel.getAttribute("aria-label"), "Word page: 服务员", "the next tile on screen");
  assert.equal(page.tileOf("服务员").getAttribute("data-open"), "true");
  press(page.tileOf("服务员").querySelector(".lr-words-tile__open")!, "ArrowLeft");
  await flush();
  assert.equal(panel.getAttribute("aria-label"), "Word page: 买单", "a key on a tile in the grid");
  press(closeButton(), "ArrowLeft");
  await flush();
  assert.equal(panel.getAttribute("aria-label"), "Word page: 买单", "the first stays the first");
  const typing = page.container.querySelector('input[data-control="search"]')!;
  assert.equal(press(typing, "ArrowRight").defaultPrevented, false);
  assert.equal(panel.getAttribute("aria-label"), "Word page: 买单", "arrows in the search box stay there");
  assert.equal(press(closeButton(), "Escape").defaultPrevented, true);
  assert.equal(page.container.querySelector(".lr-words-panel"), null);
  assert.equal(page.container.querySelector(".lr-words")!.getAttribute("data-panel"), null);
  assert.ok(page.focused() === page.tileOf("买单").querySelector(".lr-words-tile__open"), "focus back on its tile");
  (await page.open("服务员")).querySelector<HTMLButtonElement>(".lr-words-panel__close button")!.click();
  assert.equal(page.container.querySelector(".lr-words-panel"), null);
  assert.ok(page.focused() === page.tileOf("服务员").querySelector(".lr-words-tile__open"));
  assert.equal(press(page.tileOf("服务员").querySelector(".lr-words-tile__open")!, "Escape").defaultPrevented, false, "Esc does nothing with the panel shut");
});

test("a changed notification restores focus to the replacement tile's open button without scrolling", async () => {
  const page = await mounted({});
  const openButton = () => page.tileOf("服务员").querySelector<HTMLButtonElement>(".lr-words-tile__open")!;
  const old = openButton();
  old.focus();
  page.deps.notify("changed");
  await flush();
  assert.ok(openButton() !== old, "the tile was replaced");
  assert.ok(page.focused() === openButton(), "the same word's new open button has focus");
  assert.equal(page.focusOptions()?.preventScroll, true);
});

for (const remaining of [true, false]) {
  test(`a redraw that removes a focused tile moves focus to ${remaining ? "the first shown tile" : "the first filter"}`, async () => {
    const page = await mounted({});
    const search = page.container.querySelector<HTMLInputElement>('[data-control="search"]')!;
    if (!remaining) change(search, "to pay the bill");
    page.tileOf("买单").querySelector<HTMLButtonElement>(".lr-words-tile__open")!.focus();
    page.remove("买单");
    page.deps.notify("changed");
    await flush();
    const first = page.container.querySelector(remaining ? ".lr-words-tile__open" : ".lr-words-chip");
    assert.ok(first && page.focused() === first);
    assert.equal(page.focusOptions()?.preventScroll, true);
  });

  test(`closing a word filtered out by search focuses ${remaining ? "the first shown tile" : "the first filter"}`, async () => {
    const page = await mounted({});
    const panel = await page.open("买单");
    change(page.container.querySelector<HTMLInputElement>('[data-control="search"]')!, remaining ? "刷卡" : "no matching words");
    assert.equal(page.tileOf("买单"), undefined);
    panel.querySelector<HTMLButtonElement>(".lr-words-panel__close button")!.click();
    assert.equal(page.container.querySelector(".lr-words-panel"), null);
    const first = page.container.querySelector(remaining ? ".lr-words-tile__open" : ".lr-words-chip");
    assert.ok(first && page.focused() === first);
  });
}

test("when the open word is removed, focus in the panel returns to the first shown tile", async () => {
  const page = await mounted({});
  await page.open("买单");
  page.remove("买单");
  page.deps.notify("changed");
  await flush();
  assert.equal(page.container.querySelector(".lr-words-panel"), null);
  assert.ok(page.focused() === page.container.querySelector(".lr-words-tile__open"));
});

test("if the open word is removed, its panel closes without taking focus from the top-bar search", async () => {
  const page = await mounted({});
  await page.open("买单");
  const search = page.container.querySelector<HTMLInputElement>('[data-control="search"]')!;
  search.focus();
  page.remove("买单");
  page.deps.notify("changed");
  await flush();
  assert.equal(page.container.querySelector(".lr-words-panel"), null);
  assert.ok(page.focused() === search, "closing a panel without focus leaves that focus alone");
});

test("the fixed navigation row scrolls the details; redraw preserves scroll and stepping resets it", async () => {
  const page = await mounted({ "买单": billDetail });
  const panel = await page.open("买单");
  const scroller = panel.querySelector<HTMLElement>(".host-scroll-area")!;
  const body = scroller.querySelector<HTMLElement>(".lr-words-panel__body")!;
  const top = panel.querySelector<HTMLElement>(".lr-words-panel__top")!;
  assert.ok(body && scroller.previousElementSibling === top);
  const close = panel.querySelector<HTMLButtonElement>(".lr-words-panel__close button")!;
  const next = panel.querySelector<HTMLButtonElement>(".lr-words-panel__next button")!;
  // linkedom doesn't lay out or clamp scrolling; model a 280px viewport over 1,000px of details.
  Object.defineProperty(panel, "clientHeight", { value: 320 });
  Object.defineProperty(top, "offsetHeight", { value: 40 });
  Object.defineProperty(body, "scrollHeight", { value: 1000 });
  let position = 90;
  Object.defineProperty(scroller, "scrollTop", { get: () => position, set: (value: number) => { position = Math.min(720, Math.max(0, value)); } });

  assert.ok(page.focused() === close, "the learner starts outside the scroller on Close");
  assert.equal(press(close, "ArrowDown").defaultPrevented, true);
  const afterLine = scroller.scrollTop;
  assert.ok(afterLine > 90);
  next.focus();
  assert.equal(press(next, "ArrowUp").defaultPrevented, true);
  assert.equal(scroller.scrollTop, 90);
  panel.focus();
  assert.equal(press(panel, "PageDown").defaultPrevented, true);
  assert.ok(scroller.scrollTop > afterLine && scroller.scrollTop <= 90 + 280);
  assert.equal(press(panel, "PageUp").defaultPrevented, true);
  assert.equal(scroller.scrollTop, 90);
  close.focus();
  assert.equal(press(close, "End").defaultPrevented, true);
  assert.equal(scroller.scrollTop, 720);
  assert.equal(press(close, "Home").defaultPrevented, true);
  assert.equal(scroller.scrollTop, 0);
  for (const key of ["Enter", " "]) assert.equal(press(close, key).defaultPrevented, false, "the button still handles activation");
  assert.equal(press(scroller, "PageDown").defaultPrevented, false, "inside the scroller, native scrolling still applies");
  assert.equal(scroller.scrollTop, 0);

  scroller.scrollTop = 90;
  page.deps.notify("changed");
  await flush();
  assert.equal(scroller.scrollTop, 90);
  assert.ok(page.focused() === close, "redrawing details does not move focus out of the navigation row");
  press(panel, "ArrowRight");
  await flush();
  assert.equal(panel.getAttribute("aria-label"), "Word page: 服务员");
  assert.equal(scroller.scrollTop, 0);
  assert.ok(scroller.isConnected && body === panel.querySelector(".lr-words-panel__body"), "the scroller and body were not remounted");
  press(panel, "Escape");
  assert.equal(scroller.isConnected, false);
});

test("a click on the panel's text or the grid's empty space keeps focus in the view, so the keys still work; a key on the host's page is ignored", async () => {
  const page = await mounted(({ "买单": billDetail }));
  const active = trackFocus(page.document);
  let panel = await page.open("买单");
  const label = () => page.container.querySelector(".lr-words-panel")?.getAttribute("aria-label") ?? null;
  // A click on plain text focuses its nearest focusable ancestor: the panel and the grid area must be one.
  assert.equal(panel.getAttribute("tabindex"), "-1");
  assert.equal(page.container.querySelector(".lr-words-results")!.getAttribute("tabindex"), "-1");
  page.document.body.focus();
  assert.equal(press(page.document.body, "ArrowRight").defaultPrevented, false, "nothing in the view was clicked: the key is the host's");
  assert.equal(press(page.document.body, "Escape").defaultPrevented, false);
  assert.equal(label(), "Word page: 买单");
  panel.focus();
  assert.equal(press(active() as Element, "ArrowRight").defaultPrevented, true);
  await flush();
  assert.equal(label(), "Word page: 服务员", "ArrowRight steps after a click on the panel's text");
  panel = page.container.querySelector(".lr-words-panel") as HTMLElement;
  panel.focus();
  press(active() as Element, "Escape");
  assert.equal(label(), null, "Esc closes");
  assert.ok(active() === page.tileOf("服务员").querySelector(".lr-words-tile__open"), "focus back on its tile"); // identity only: printing DOM nodes hangs
});

test("keys pressed in the host's own UI, in another widget or already handled are left alone", async () => {
  const page = await mounted(({ "买单": billDetail }));
  await page.open("买单");
  const label = () => page.container.querySelector(".lr-words-panel")?.getAttribute("aria-label") ?? null;
  const menu = page.document.createElement("div");
  menu.setAttribute("role", "menu");
  const item = page.document.createElement("button");
  item.setAttribute("role", "menuitem");
  menu.append(item);
  page.document.body.append(menu);
  for (const key of ["ArrowRight", "ArrowLeft", "Escape"]) {
    assert.equal(press(item, key).defaultPrevented, false, `${key} in a host menu`);
    assert.equal(press(page.document.body, key).defaultPrevented, false, `${key} on the host's page`);
  }
  await flush();
  assert.equal(label(), "Word page: 买单", "the panel kept its word and stayed open");
  // A widget inside the body, like the Level menu, keeps its keys too.
  const level = select(page.container, "level");
  assert.equal(press(level, "Escape").defaultPrevented, false);
  assert.equal(press(level, "ArrowRight").defaultPrevented, false);
  const editable = page.document.createElement("div");
  editable.setAttribute("contenteditable", "true");
  page.container.querySelector(".lr-words-panel__body")!.append(editable);
  assert.equal(press(editable, "ArrowRight").defaultPrevented, false);
  // A key someone already handled.
  const close = page.container.querySelector(".lr-words-panel__close button")!;
  const handled = (event: Event) => event.preventDefault();
  close.addEventListener("keydown", handled);
  press(close, "Escape");
  close.removeEventListener("keydown", handled);
  await flush();
  assert.equal(label(), "Word page: 买单");
  press(close, "Escape");
  assert.equal(label(), null, "Esc in the panel closes it");
});

test("the navigation buttons step, and disable when the open word leaves the filter", async () => {
  const page = await mounted(({ "买单": billDetail }));
  const panel = await page.open("买单");
  const previous = panel.querySelector<HTMLButtonElement>('button[aria-label="Previous word"]')!;
  const next = panel.querySelector<HTMLButtonElement>('button[aria-label="Next word"]')!;
  assert.equal(previous.disabled, true);
  next.click();
  await flush();
  assert.equal(panel.getAttribute("aria-label"), "Word page: 服务员");
  page.container.querySelector<HTMLButtonElement>('.lr-words-chip[data-filter="missed"]')!.click();
  await flush();
  assert.equal(previous.disabled, true);
  assert.equal(next.disabled, true);
});

test("with the two-types rule on, a passed ability's still needs names a kind of question, and one reliable when the rule turned on keeps it", async () => {
  const drill = (d: number, outcome = "right") => ({ ...obs({ occurred_at: at(2026, 11, d), outcome }), question_type: "drill" });
  const S = at(2026, 11, 5);
  let { rows, notes } = await built([drill(2), drill(3), drill(4)], R, S);
  assert.deepEqual(rows("written").slice(0, 2).map(r => r.getAttribute("data-state")), ["reliable", "reliable"], "reliable before the rule turned on");
  ({ rows, notes } = await built([drill(2), drill(3), drill(4)], R, at(2026, 11, 3, 12)));
  assert.deepEqual(notes(rows("written")[1]!), ["Still needs a right answer in another kind of question."], "not yet reliable then: the full rule");
  ({ rows, notes } = await built([drill(2), drill(3), drill(4), drill(6, "wrong"), drill(7), drill(8), drill(8)], R, S));
  assert.equal(rows("written")[0]!.getAttribute("data-state"), "reliable", "the easier ability has no miss: it keeps it");
  assert.deepEqual(notes(rows("written")[1]!), ["Still needs a right answer in another kind of question."],
    "after its next miss: two kinds of question");
  ({ rows, notes } = await built([drill(2), drill(3), drill(4), drill(6, "wrong"), drill(7), drill(8), { ...drill(8), question_type: "story_relay", question_form: "write_cued" }], R, S));
  assert.equal(rows("written")[1]!.getAttribute("data-state"), "reliable");
});
