import assert from "node:assert/strict";
import { it } from "node:test";
import { readFileSync } from "node:fs";
import { addTap, currentQuestion, hingeRenderer, hingeState, mountHingeEditor, mountHingeSubmitted, onHingeAnswered, readHingeDraft, tokenLayout } from "../../../src/repository/cards/hinge-card.ts";
import { shuffleOptions } from "../../../src/option-order.ts";
import type { HingePayload } from "../../../src/repository/questions/hinge-reading.ts";
import { mountDisclosure, newDocument, trackFocus } from "../words-dom.ts";
import { answeredRows, optionButtons, optionWidgets, pickOption } from "../../option-widgets.ts";
import { hingePayload, sentence } from "../questions/hinge-fixtures.ts";

/** Five questions: 博物馆 (id 1), 菜单 (id 2), 卖完 (id 3), 羊肉面 (id 4) and 香菜 brought by its form. */
const payload = hingePayload([{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }, { form: "香菜", meaning: "cilantro" }]) as HingePayload;

it("the state: no pick is empty, a pick or \"I don't know\" on the open question is ready with every tap, an answered question is skipped, and every question answered gives no value", () => {
  const none = new Set<number>();
  assert.equal(currentQuestion(payload, none), 1);
  assert.equal(currentQuestion(payload, new Set([1, 2])), 3, "an answered question is skipped");
  assert.equal(currentQuestion(payload, new Set([1, 3])), 2, "the first open question, in order");
  assert.equal(currentQuestion(payload, new Set([1, 2, 3, 4, 5])), null);
  assert.deepEqual(hingeState(payload, { tapped: [] }, none), { status: "empty" });
  assert.deepEqual(hingeState(payload, { question: 1, choice: "A museum", tapped: ["参观"] }, none), { status: "ready", value: { status: "answered", question: 1, choice: "A museum", tapped: ["参观"] } });
  assert.deepEqual(hingeState(payload, { question: 1, dontKnow: true, tapped: [] }, none), { status: "ready", value: { status: "answered", question: 1, dontKnow: true, tapped: [] } });
  assert.deepEqual(hingeState(payload, { question: 1, choice: "A museum", tapped: [] }, new Set([1])), { status: "empty" }, "a pick on a question already answered is no value");
  assert.deepEqual(hingeState(payload, { question: 2, choice: "The menu", tapped: [] }, new Set([1])), { status: "ready", value: { status: "answered", question: 2, choice: "The menu", tapped: [] } });
  assert.deepEqual(hingeState(payload, { question: 5, choice: "Cilantro", tapped: [] }, new Set([1, 2, 3, 4, 5])), { status: "empty" }, "every question answered");
  assert.deepEqual(addTap([], "参观"), ["参观"]);
  assert.deepEqual(addTap(["参观"], "参观"), ["参观"], "a word is added to tapped once");
  assert.deepEqual(addTap(["参观"], "菜单"), ["参观", "菜单"]);
  assert.deepEqual(readHingeDraft({ status: "ready", value: { status: "answered", question: 2, choice: "The menu", tapped: ["菜单"] } }, { tapped: ["参观"] }),
    { question: 2, choice: "The menu", tapped: ["参观", "菜单"] }, "the host's value is adopted, and no tap is lost");
  assert.deepEqual(readHingeDraft({ status: "empty" }, { question: 1, tapped: ["参观"] }), { question: 1, tapped: ["参观"] });
});

/** The text one line per sentence, its tokens parted by spaces. */
const tokens = (line: string) => line.split(" ").map(w => ({ w, ...(/\p{L}/u.test(w) ? { meaning: `${w} (tutor)` } : {}) }));
const spacesBefore = (text: { w: string }[][], language: string) => tokenLayout(text, language).map(line => line.map(([piece]) => piece!.space));
/** The text as the card shows it: | where a line may break, a space where one is shown. */
const shown = (language: string, ...lines: string[]) => {
  const text = lines.map(tokens);
  return tokenLayout(text, language).flat(2).map(({ text, space, joined }, i) => `${joined || i === 0 ? "" : "|"}${space ? " " : ""}${text}`).join("");
};

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

/** The card, with the backend's answers so far and its meanings. 菜单 (id 2) and 羊肉面 (id 4) are saved with their own
 * meanings; 朋友 is saved too. */
/** Where each question's word sits, as practice-progress gives it for the fixture text. */
const SPANS = [{ sentence: 2, tokens: [3] }, { sentence: 4, tokens: [4] }, { sentence: 5, tokens: [1] }, { sentence: 6, tokens: [5] }, { sentence: 6, tokens: [8] }];

function mount(options: { answered?: string[] | Error; active?: boolean; payload?: HingePayload; spans?: unknown; problemId?: string; tapped?: string[]; meanings?: Record<string, { itemId: number; meaning: string }> } = {}) {
  const document = newDocument();
  const container = document.createElement("div");
  document.body.append(container);
  const states: unknown[] = [];
  const calls: [string, unknown][] = [];
  let answered = options.answered ?? [];
  const call = async (op: string, input?: unknown) => {
    calls.push([op, input]);
    if (op === "practice-progress") { if (answered instanceof Error) throw answered; return { answered, spans: options.spans ?? SPANS, tapped: options.tapped }; }
    if (op === "hinge-tap") return { tapped: true };
    if (op === "word-meanings" && options.meanings) return { words: options.meanings };
    if (op === "word-meanings") return { words: { "菜单": { itemId: 2, meaning: "menu (saved)" }, "羊肉面": { itemId: 4, meaning: "lamb noodles (saved)" }, "朋友": { itemId: 9, meaning: "friend (saved)" } } };
    throw new Error(op);
  };
  const handle = mountHingeEditor(container, { chatId: "c1", problemId: options.problemId ?? "p1", contractVersion: 1, signal: new AbortController().signal, active: options.active ?? true, submission: { status: "empty" },
    input: { statement: "Read the text.", payload: { ...options.payload ?? payload, modelSolution: "x" } }, onChange: (state: unknown) => states.push(state) } as never, { ui: optionWidgets as never, call });
  const click = (node: Element) => node.dispatchEvent(new document.defaultView!.Event("click"));
  const word = (w: string) => [...container.querySelectorAll<HTMLButtonElement>("button.lh-hinge__word")].find(b => b.dataset.word === w)!;
  const buttons = () => optionButtons(container);
  const pick = (label: string) => pickOption(container, label);
  return { document, container, states, calls, handle, click, word, buttons, pick, setAnswered: (next: string[]) => { answered = next; } };
}

it("shows the text with every word a button and pronunciation hidden until the toggle, the hint, and the first open question with its options and \"I don't know\"", async () => {
  const { container, word, buttons, calls, handle } = mount();
  await flush();
  assert.equal(container.querySelector(".lh-hinge__heading")!.textContent, "The text");
  const toggle = container.querySelector<HTMLButtonElement>(".lh-hinge__toggle")!;
  assert.equal(toggle.textContent, "Show pronunciation");
  const text = container.querySelector(".lh-hinge__text")!;
  assert.equal(text.getAttribute("data-pronunciation"), "hidden");
  toggle.click();
  assert.equal(toggle.textContent, "Hide pronunciation");
  assert.equal(text.getAttribute("data-pronunciation"), "shown");
  assert.equal(word("博物馆").getAttribute("aria-label"), "博物馆", "each word button is named by its word");
  assert.equal(word("博物馆").querySelector(".lh-hinge__pron")!.textContent, "bówùguǎn");
  assert.equal(container.querySelectorAll("button.lh-hinge__word").length, 38, "every word of the text, no punctuation");
  assert.equal(container.querySelector(".lh-hinge__hint")!.textContent, "Tap a word to see its meaning. If a question is about that word, a right answer then counts as correct with help.");
  assert.equal(container.querySelector(".lh-hinge__qhead")!.textContent, "Question 1 of 5");
  assert.equal(container.querySelector(".lh-hinge__question")!.textContent, "What place did they visit in Shanghai before they went for noodles?");
  assert.equal(container.querySelector("[role=radiogroup]")!.getAttribute("aria-label"), "Question 1 of 5: Answer options");
  assert.deepEqual(buttons().map(row => row.textContent).sort(), ["A bridge", "A museum", "A shop", "A tea house", "I don't know"]);
  assert.ok([...container.querySelectorAll("button")].some(b => b.textContent === "I don't know"));
  assert.deepEqual(calls.map(([op]) => op).sort(), ["practice-progress", "word-meanings"]);
  assert.deepEqual(calls.find(([op]) => op === "practice-progress")![1], { chatId: "c1", problemId: "p1" });
  const forms = (calls.find(([op]) => op === "word-meanings")![1] as { language: string; forms: string[] });
  assert.equal(forms.language, "zh");
  assert.ok(forms.forms.includes("菜单") && forms.forms.includes("香菜"), "the text's words and the target's forms");
  handle.dispose();
  assert.equal(container.children.length, 0);
});

it("no space before a full stop, Haus. and 面。, and none after an opening ¿ or ¡, which take a space before them as an opening quote does", () => {
  const words = (line: string) => line.split(" ").map(w => ({ w }));
  assert.deepEqual(spacesBefore([words("ein Haus .")], "de"), [[false, true, false]]);
  assert.deepEqual(spacesBefore([words("吃 面 。")], "zh"), [[false, false, false]]);
  assert.deepEqual(spacesBefore([words("Hola . ¿ Qué tal ? ¡ Bien !")], "es"), [[false, false, true, false, true, false, true, false, false]]);
  assert.deepEqual(spacesBefore([words("« Bonjour » , dit-il .")], "fr"), [[false, false, false, false, true, false]], "in French too");
});

it("the text has no space before punctuation, and none between the words of a script written without spaces; a script written with spaces gets one between words and after a full stop, none inside quotes or brackets", async () => {
  const words = (line: string) => line.split(" ").map(w => ({ w }));
  assert.deepEqual(spacesBefore([words("我 在 机场 。"), words("朋友 要 米饭 ， 也 要 茶 。")], "zh"), [[false, false, false, false], [false, false, false, false, false, false, false, false]]);
  assert.deepEqual(spacesBefore([words("Mi amigo está aquí ."), words("“ Hola , ( amigo ) ” .")], "es"),
    [[false, true, true, true, false], [true, false, false, true, false, false, false, false]]);
  const { container, word, handle } = mount();
  await flush();
  const text = container.querySelector(".lh-hinge__text")!;
  assert.equal(text.getAttribute("data-spaced"), "false");
  assert.equal(container.querySelectorAll("[data-space=before]").length, 0, "no token of the Chinese text takes a space before it");
  assert.equal(word("博物馆").hasAttribute("data-space"), false);
  handle.dispose();
  const css = readFileSync(new URL("../../../src/repository/styles.css", import.meta.url), "utf8");
  assert.ok(/\.lh-hinge__text \{[^}]*column-gap: 0;/.test(css), "no gap of its own between tokens");
  assert.ok(css.includes(".lh-hinge__text [data-space=\"before\"] { margin-inline-start: 0.3em; }"), "a space only where the text has one");
  assert.ok(css.includes(".lh-hinge__text[data-spaced=\"false\"] .lh-hinge__word { padding-inline: 0; border-inline-width: 0; }"), "words of a script written without spaces sit next to each other");
  assert.ok(css.includes(".lh-hinge__text[data-pronunciation=\"hidden\"] .lh-hinge__pron { width: 0; }"), "hidden pronunciation does not widen a word");
});

it("a mark stays with its word: closing marks with the word before, opening ones with the word after, and a quote that opens in one language and closes in another is read by the quote before it", () => {
  assert.equal(shown("es", "Ana vio un perro , y sonrió .", "¿ Qué tal ?", "¡ Bien !"), "Ana| vio| un| perro,| y| sonrió.| ¿Qué| tal?| ¡Bien!");
  assert.equal(shown("es", "Dijo : « Hola ( amigo ) » ."), "Dijo:| «Hola| (amigo)».");
  assert.equal(shown("es", "Dijo \" hola \" y \" adiós \" ."), "Dijo| \"hola\"| y| \"adiós\".", "straight quotes");
  assert.equal(shown("es", "¿ \" Hola \" ?"), "¿\"Hola\"?", "two marks before a word");
  assert.equal(shown("en", "She said “ hello ” twice ."), "She| said| “hello”| twice.");
  assert.equal(shown("de", "Er sagt „ Hallo “ und geht ."), "Er| sagt| „Hallo“| und| geht.", "“ closes in German");
  assert.equal(shown("de", "Er sagt » Hallo « und geht ."), "Er| sagt| »Hallo«| und| geht.", "» opens in German");
  assert.equal(shown("sv", "Hon sa ” hej ” och gick ."), "Hon| sa| ”hej”| och| gick.", "” does both in Swedish");
  assert.equal(shown("it", "Un po ' di pane ."), "Un| po'| di| pane.", "an apostrophe at a word's end");
  assert.equal(shown("en", "It is 5 \" wide ."), "It| is| 5\"| wide.", "a mark with no partner stays with the word before");
  assert.equal(shown("zh", "他 说 “ 你好 ” ， 走 了 。", "《 书 》"), "他|说|“你好”，|走|了。|《书》");
  assert.equal(shown("ar", "هل كتاب ؟"), "هل| كتاب؟");
});

it("a mark at the edge of a sentence stays with its word too: a dash with the line it opens, a closing quote with the sentence before", () => {
  assert.equal(shown("es", "Entró .", "— Hola ."), "Entró.| — Hola.");
  assert.equal(shown("es", "“ Hola .", "Adiós .", "” Se fue ."), "“Hola.| Adiós.”| Se| fue.");
});

it("a mark that is no quote, or a quote left alone, does not shift the quotes after it", () => {
  assert.equal(shown("en", "It was 5 \" wide .", "She said \" Hello \" ."), "It| was| 5\"| wide.| She| said| \"Hello\".");
  assert.equal(shown("en", "A 5 \" by 6 \" card .", "She said \" Hello \" ."), "A| 5\"| by| 6\"| card.| She| said| \"Hello\".");
  assert.equal(shown("en", "She said \" it is 5 \" wide \" .", "\" Yes \" ."), "She| said| \"it| is| 5\"| wide\".| \"Yes\".");
  assert.equal(shown("en", "In 1984 \" Dune \" came out ."), "In| 1984| \"Dune\"| came| out.", "a quote after a number");
  assert.equal(shown("en", "\" I am 5 \" , he said .", "\" I am 6 \" ."), "\"I| am| 5\",| he| said.| \"I| am| 6\".");
  assert.equal(shown("en", "It ended \" there .", "She said \" Hello \" ."), "It| ended\"| there.| She| said| \"Hello\".", "alone");
  assert.equal(shown("en", "He said \" Hello .", "I am 5 \" .", "\" Yes \" ."), "He| said| \"Hello.| I| am| 5\".| \"Yes\".", "a quote across sentences");
  assert.equal(shown("en", "It ended \" there .", "It was 5 \" wide .", "She said \" Hello \" ."), "It| ended\"| there.| It| was| 5\"| wide.| She| said| \"Hello\".", "a later inch mark closes nothing");
  assert.equal(shown("en", "He said \" Hello .", "It was 5 \" wide .", "Bye \" ."), "He| said| \"Hello.| It| was| 5\"| wide.| Bye\".", "an inch mark inside a quote across sentences");
  assert.equal(shown("fr", "Ça va » .", "Elle dit « Bonjour » ."), "Ça| va».| Elle| dit| «Bonjour».", "a stray » does not turn the pairs after it");
  assert.equal(shown("fr", "Ça va » , dit « Bonjour » ."), "Ça| va»,| dit| «Bonjour».");
  assert.equal(shown("fr", "Ça va » .", "Elle dit « Bonjour .", "Salut » ."), "Ça| va».| Elle| dit| «Bonjour.| Salut».");
  assert.equal(shown("de", "Er sagt » Hallo .", "Bis bald « und geht ."), "Er| sagt| »Hallo.| Bis| bald«| und| geht.", "»…« across sentences");
  assert.equal(shown("de", "Na gut « .", "Er sagt » Hallo « und » ja « ."), "Na| gut«.| Er| sagt| »Hallo«| und| »ja«.", "a stray « before German pairs");
  assert.equal(shown("en", "It ended ” there .", "She said “ Hello ” ."), "It| ended”| there.| She| said| “Hello”.");
  assert.equal(shown("de", "Er sagt „ Hallo \" .", "Sie sagt \" ja \" ."), "Er| sagt| „Hallo\".| Sie| sagt| \"ja\".");
});

it("a mark at the end of a sentence stays with the word that starts the next one, and a token of marks for two words is shown in two parts, so no two words are ever joined", () => {
  assert.equal(shown("es", "Dijo : «", "Hola . »"), "Dijo:| «Hola.»");
  assert.equal(shown("es", "Hola .« Mundo » ."), "Hola.| «Mundo».");
  assert.equal(shown("es", "« Uno »,« dos »"), "«Uno»,| «dos»");
  assert.equal(shown("es", "Dijo «…» y salió ."), "Dijo| «…»| y| salió.");
  assert.equal(shown("es", "—¿ Qué ?"), "—¿Qué?");
  assert.equal(shown("zh", "你好 。“ 走 ”"), "你好。|“走”");
  for (const line of ["Hola .« Mundo » .", "a \"( b )\" c", "a ?¿ b", "a —« b » c", "\" a .\" b"]) {
    for (const group of shown("es", line, line).split("|")) assert.ok((group.match(/\p{L}+/gu) ?? []).length <= 1, `${line}: ${group}`);
  }
});

it("the submitted card's sentence shows a token of marks for two words in two parts, and lights the right word", async () => {
  const split = { ...german, text: [tokens("Anna sagt .„ die Straße “ ."), ...german.text.slice(1)] } as HingePayload;
  const document = newDocument();
  const container = document.createElement("div");
  document.body.append(container);
  const dispose = mountHingeSubmitted(container, { chatId: "c1", problemId: "split", contractVersion: 1, signal: new AbortController().signal, headerContainer: document.createElement("div"),
    input: { statement: "?", payload: { ...split, modelSolution: "x" } }, submission: { status: "answered", question: 1, choice: "Along the street", tapped: [] },
    processing: { result: { question: 1, word: "die Straße", correct: true, lookedUp: false } } } as never,
  { ui: { ...optionWidgets, mountDisclosure, mountBadge: () => ({ update() {}, dispose() {} }) } as never, call: async (op: string) => (op === "practice-progress" ? { answered: ["1"], spans: [{ sentence: 1, tokens: [3, 4] }] } : { words: {} }) });
  await flush();
  const line = container.querySelector(".lh-hinge__shown")!;
  assert.deepEqual([...line.querySelectorAll(".lh-hinge__group")].map(group => group.textContent), ["Anna", "sagt.", "„die", "Straße“."]);
  assert.deepEqual([...line.querySelectorAll("[data-lit=true]")].map(node => node.textContent), ["die", "Straße"]);
  assert.deepEqual([...line.querySelectorAll("[data-side]")].map(node => [node.textContent, node.getAttribute("data-side")]), [[".", "after"], ["„", "before"], ["“", "after"], [".", "after"]]);
  dispose();
});

it("the card groups each word with its marks and still gives a tap only the word; an answered word keeps its marks", async () => {
  const quoted = { ...german, text: ["Anna geht „ die Straße “ entlang .", "Sie sieht einen Hund .", "Der Bahnhof ist groß ."].map(tokens) } as HingePayload;
  const { container, word, click, pick, states, handle, setAnswered } = mount({ payload: quoted, spans: [{ sentence: 1, tokens: [3, 4] }, ...GERMAN_SPANS.slice(1)], problemId: "quoted" });
  await flush();
  const groups = () => [...container.querySelectorAll(".lh-hinge__group")].map(group => [...group.querySelectorAll(".lh-hinge__w, .lh-hinge__punct")].map(node => node.textContent).join(""));
  const expected = ["Anna", "geht", "„die", "Straße“", "entlang.", "Sie", "sieht", "einen", "Hund.", "Der", "Bahnhof", "ist", "groß."];
  assert.deepEqual(groups(), expected);
  const button = word("Hund");
  assert.equal(button.getAttribute("aria-label"), "Hund");
  assert.equal(button.querySelector(".lh-hinge__w")!.textContent, "Hund");
  assert.equal(button.querySelector(".lh-hinge__punct"), null, "the full stop is beside the button, not in it");
  click(button);
  click([...container.querySelectorAll(".lh-hinge__punct")].at(-1)!);
  pick("Along the street");
  assert.deepEqual((states.at(-1) as { value: { tapped: string[] } }).value.tapped, ["Hund"]);
  setAnswered(["1"]);
  handle.update({ active: false, submission: { status: "empty" } });
  handle.update({ active: true, submission: { status: "empty" } });
  await flush();
  assert.equal(container.querySelectorAll(".lh-hinge__word[data-lit=true]").length, 2);
  assert.deepEqual(groups(), expected, "the lit word keeps its place among its marks");
  const css = readFileSync(new URL("../../../src/repository/styles.css", import.meta.url), "utf8");
  assert.match(css, /\.lh-hinge__group \{ display: inline-flex;(?![^}]*wrap)[^}]*max-width: 100%; \}/, "a group does not wrap inside");
});

it("enters the native options at the pick, then Tabs out of the list without stopping on I don't know",  async () => {
  const card = mount();
  trackFocus(card.document);
  await flush();
  card.pick("A museum");
  card.handle.focus!();
  assert.equal(card.document.activeElement?.textContent, "A museum");
  assert.equal(card.handle.handleKeyDown?.("Tab"), "handled");
  assert.equal(card.document.activeElement, card.container.querySelector(".lh-hinge__toggle"));
  card.handle.dispose();
});

it("a tap is sent to the backend as it happens, and the words tapped before a reload go out with the next answer", async () => {
  const { calls, word, click, pick, states } = mount({ tapped: ["博物馆", "朋友"] });
  await flush();
  click(word("香菜"));
  assert.deepEqual(calls.filter(([op]) => op === "hinge-tap").map(([, input]) => input), [{ chatId: "c1", problemId: "p1", word: "香菜" }]);
  pick("A museum");
  assert.deepEqual(states.at(-1), { status: "ready", value: { status: "answered", question: 1, choice: "A museum", tapped: ["博物馆", "朋友", "香菜"] } });
});

it("a tap shows the repository's meaning for a saved word and the tutor's for another, says when it is an open question's word, and goes out with the answer; the words are one stop for Tab, moved through with the arrow keys", async () => {
  const { container, word, click, pick, states, document } = mount();
  await flush();
  const line = container.querySelector(".lh-hinge__lookup")!;
  assert.equal(line.getAttribute("role"), "status");
  click(word("参观"));
  assert.equal(line.textContent, "参观 · cānguān · to visit; tour", "the tutor's meaning for a word that isn't saved");
  click(word("朋友"));
  assert.equal(line.textContent, "朋友 · péngyou · friend (saved)", "the repository's meaning for a saved word");
  click(word("羊肉面"));
  assert.equal(line.textContent, "羊肉面 · yángròumiàn · lamb noodles (saved)You looked up 羊肉面, so a right answer to its question counts as correct with help.");
  click(word("香菜"));
  assert.match(line.textContent!, /You looked up 香菜, so a right answer to its question counts as correct with help\.$/, "a word brought by its form");
  assert.equal(word("参观").getAttribute("data-looked"), "true", "a looked-up word is marked");
  pick("A museum");
  assert.deepEqual(states.at(-1), { status: "ready", value: { status: "answered", question: 1, choice: "A museum", tapped: ["参观", "朋友", "羊肉面", "香菜"] } });
  const words = [...container.querySelectorAll<HTMLButtonElement>("button.lh-hinge__word")];
  assert.deepEqual(words.filter(b => b.getAttribute("tabindex") === "0").map(b => b.dataset.word), ["香菜"], "one word in the tab order: the last one used");
  const key = (node: HTMLElement, name: string) => node.dispatchEvent(Object.assign(new document.defaultView!.Event("keydown", { bubbles: true, cancelable: true }), { key: name }));
  key(words[0]!, "ArrowRight");
  assert.deepEqual(words.filter(b => b.getAttribute("tabindex") === "0"), [words[1]], "the arrow keys move between words");
  key(words[1]!, "End");
  assert.deepEqual(words.filter(b => b.getAttribute("tabindex") === "0"), [words.at(-1)]);
});

/** A German text whose question words are die Straße and der Bahnhof, written as two tokens each, and Hund, one
 * token; "Die" in sentence 4 belongs to no question's word. */
const germanToken = (w: string) => ({ w, ...(/\p{L}/u.test(w) ? { meaning: `${w} (tutor)` } : {}) });
const german = {
  target: [{ form: "die Straße", meaning: "the street" }, { form: "Hund", meaning: "dog" }, { form: "der Bahnhof", meaning: "the station" }],
  language: "de",
  text: ["Anna geht die Straße entlang .", "Sie sieht einen Hund .", "Der Bahnhof ist groß .", "Die Katze schläft ."].map(line => line.split(" ").map(germanToken)),
  questions: [
    { sentence: 1, question: "Where does Anna walk?", options: [{ label: "Along the street" }, { label: "In the park" }], correctAnswer: "Along the street" },
    { sentence: 2, question: "What does she see?", options: [{ label: "A dog" }, { label: "A cat" }], correctAnswer: "A dog" },
    { sentence: 3, question: "What is big?", options: [{ label: "The station" }, { label: "The school" }], correctAnswer: "The station" },
  ],
} as HingePayload;
const GERMAN_SPANS = [{ sentence: 1, tokens: [2, 3] }, { sentence: 2, tokens: [3] }, { sentence: 3, tokens: [0, 1] }];

it("a tap on any part of a question's word, \"Straße\" of die Straße, is looking that word up: the card says its question is now helped and the whole word goes out as tapped, also for a later question's word; a token of no question's word and a word of one token are as before", async () => {
  const { container, word, click, pick, states } = mount({ payload: german, spans: GERMAN_SPANS });
  await flush();
  const line = container.querySelector(".lh-hinge__lookup")!;
  click(word("Straße"));
  assert.equal(line.textContent, "Straße · Straße (tutor)You looked up Straße, so a right answer to its question counts as correct with help.", "die Straße / Straße: the open question's word");
  click(word("Die"));
  assert.equal(line.textContent, "Die · Die (tutor)", "a token of no question's word is a supporting word");
  click(word("Bahnhof"));
  assert.equal(line.textContent, "Bahnhof · Bahnhof (tutor)You looked up Bahnhof, so a right answer to its question counts as correct with help.", "a part of a later question's word, as a tap on that whole word");
  click(word("Hund"));
  assert.equal(line.textContent, "Hund · Hund (tutor)You looked up Hund, so a right answer to its question counts as correct with help.", "a word of one token, unchanged");
  pick("Along the street");
  assert.deepEqual(states.at(-1), { status: "ready", value: { status: "answered", question: 1, choice: "Along the street", tapped: ["die Straße", "Die", "Der Bahnhof", "Hund"] } });
});

/** An Arabic text whose question 1 is the saved كتاب (id 1), standing as بِالكِتَابِ; the same letters as the
 * saved word, كتاب, also stand in sentence 2 outside any question's word. A German text whose question 1 is das Haus,
 * standing as "einem Haus"; another "einem" stands in sentence 2. */
const arToken = (w: string) => ({ w, ...(/\p{L}/u.test(w) ? { meaning: `${w} (tutor)` } : {}) });
const arabic = {
  target: [{ id: 1, appears_as: "بِالكِتَابِ" }, { form: "جديد", meaning: "new" }, { form: "ساخنة", meaning: "hot" }],
  language: "ar",
  text: ["أنا أكتب بِالكِتَابِ .", "هذا كتاب جديد .", "القهوة ساخنة ."].map(line => line.split(" ").map(arToken)),
  questions: [
    { sentence: 1, question: "With what?", options: [{ label: "With the book" }, { label: "With the pen" }], correctAnswer: "With the book" },
    { sentence: 2, question: "How is it?", options: [{ label: "New" }, { label: "Old" }], correctAnswer: "New" },
    { sentence: 3, question: "How is the coffee?", options: [{ label: "Hot" }, { label: "Cold" }], correctAnswer: "Hot" },
  ],
} as HingePayload;
const ARABIC_SPANS = [{ sentence: 1, tokens: [2] }, { sentence: 2, tokens: [2] }, { sentence: 3, tokens: [1] }];
const house = {
  target: [{ form: "das Haus", meaning: "the house", appears_as: "einem Haus" }, { form: "Freund", meaning: "friend" }, { form: "groß", meaning: "big" }],
  language: "de",
  text: ["Ich wohne in einem Haus .", "Er hilft einem Freund .", "Es ist groß ."].map(line => line.split(" ").map(germanToken)),
  questions: [
    { sentence: 1, question: "Where?", options: [{ label: "In a house" }, { label: "In a flat" }], correctAnswer: "In a house" },
    { sentence: 2, question: "Whom?", options: [{ label: "A friend" }, { label: "A dog" }], correctAnswer: "A friend" },
    { sentence: 3, question: "How?", options: [{ label: "Big" }, { label: "Small" }], correctAnswer: "Big" },
  ],
} as HingePayload;
const HOUSE_SPANS = [{ sentence: 1, tokens: [3, 4] }, { sentence: 2, tokens: [3] }, { sentence: 3, tokens: [2] }];

it("a tap looks up a question's word only inside that word's own place in the text: in Arabic بِالكِتَابِ for the saved كتاب is helped and كتاب elsewhere is not; in German \"Haus\" of \"einem Haus\" is helped and another \"einem\" is not; a word of one token is unchanged", async () => {
  const at = (container: Element, sentence: number, w: string) => [...container.querySelectorAll(".lh-hinge__sentence")[sentence - 1]!.querySelectorAll<HTMLButtonElement>("button.lh-hinge__word")].find(b => b.dataset.word === w)!;
  const ar = mount({ payload: arabic, spans: ARABIC_SPANS, meanings: { "كتاب": { itemId: 1, meaning: "book (saved)" } } });
  await flush();
  const arLine = ar.container.querySelector(".lh-hinge__lookup")!;
  ar.click(at(ar.container, 2, "كتاب"));
  assert.equal(arLine.querySelector(".lh-hinge__helped"), null, "كتاب outside question 1's word: a supporting word");
  ar.click(at(ar.container, 1, "بِالكِتَابِ"));
  assert.equal(arLine.querySelector(".lh-hinge__helped")?.textContent, "You looked up بِالكِتَابِ, so a right answer to its question counts as correct with help.", "بِالكِتَابِ, the named form of the saved كتاب");
  ar.click(at(ar.container, 2, "جديد"));
  assert.equal(arLine.querySelector(".lh-hinge__helped")?.textContent, "You looked up جديد, so a right answer to its question counts as correct with help.", "a word of one token, unchanged");
  ar.pick("With the book");
  assert.deepEqual(ar.states.at(-1), { status: "ready", value: { status: "answered", question: 1, choice: "With the book", tapped: ["كتاب", "بِالكِتَابِ", "جديد"] } });
  const de = mount({ payload: house, spans: HOUSE_SPANS });
  await flush();
  const deLine = de.container.querySelector(".lh-hinge__lookup")!;
  de.click(at(de.container, 2, "einem"));
  assert.equal(deLine.querySelector(".lh-hinge__helped"), null, "\"einem\" outside \"einem Haus\": a supporting word");
  de.click(at(de.container, 1, "Haus"));
  assert.equal(deLine.querySelector(".lh-hinge__helped")?.textContent, "You looked up Haus, so a right answer to its question counts as correct with help.", "\"Haus\" of \"einem Haus\"");
  de.pick("In a house");
  assert.deepEqual(de.states.at(-1), { status: "ready", value: { status: "answered", question: 1, choice: "In a house", tapped: ["einem", "einem Haus"] } });
});

it("asks for the answers so far each time the card turns active again, and moves to the next open question; says when every question is answered, and when the answers could not be loaded", async () => {
  const card = mount({ answered: ["1"] });
  await flush();
  assert.equal(card.container.querySelector(".lh-hinge__qhead")!.textContent, "Question 2 of 5", "after a reload, the first open question");
  assert.equal(card.container.querySelectorAll(".lh-hinge__done").length, 0, "no rows of earlier questions");
  card.pick("The menu");
  card.handle.update({ active: false, submission: card.states.at(-1) as never });
  card.setAnswered(["1", "2"]);
  card.handle.update({ active: true, submission: card.states.at(-1) as never });
  await flush();
  assert.equal(card.container.querySelector(".lh-hinge__qhead")!.textContent, "Question 3 of 5", "the next question appears when the card turns active again");
  assert.deepEqual(card.states.at(-1), { status: "empty" }, "the answered pick is no longer a value");
  card.setAnswered(["1", "2", "3", "4", "5"]);
  card.handle.update({ active: false, submission: { status: "empty" } });
  card.handle.update({ active: true, submission: { status: "empty" } });
  await flush();
  assert.equal(card.container.querySelector(".lh-hinge__all")!.textContent, "Every question is answered. The tutor closes the text.");
  assert.equal(card.buttons().length, 0);
  const failed = mount({ answered: new Error("down") });
  await flush();
  assert.equal(failed.container.querySelector(".lh-hinge__failed")!.textContent, "Could not load your answers so far. Answer the question shown.");
  assert.equal(failed.container.querySelector(".lh-hinge__qhead")!.textContent, "Question 1 of 5");
});

it("I don't know and a pick clear each other; an inactive card disables the whole list", async () => {
  const card = mount();
  await flush();
  card.pick("A museum");
  const dontKnow = card.buttons().at(-1)!;
  assert.ok(dontKnow.hasAttribute("data-test-dont-know"));
  card.click(dontKnow);
  assert.equal(dontKnow.getAttribute("aria-checked"), "true");
  assert.ok(card.buttons().slice(0, -1).every(row => !row.disabled && row.getAttribute("aria-checked") === "false"));
  assert.deepEqual(card.states.at(-1), { status: "ready", value: { status: "answered", question: 1, dontKnow: true, tapped: [] } });
  card.pick("A museum");
  assert.equal(dontKnow.getAttribute("aria-checked"), "false");
  assert.deepEqual(card.states.at(-1), { status: "ready", value: { status: "answered", question: 1, choice: "A museum", tapped: [] } });
  card.click(dontKnow);
  card.click(dontKnow);
  assert.deepEqual(card.states.at(-1), { status: "empty" });
  const inactive = mount({ active: false });
  await flush();
  assert.ok(inactive.buttons().every(r => r.disabled));
  assert.ok([...inactive.container.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === "I don't know")!.disabled);
});

/** The submitted card of one answer, with the backend's spans, meanings and results. 菜单 (id 2) and 羊肉面 (id 4) are
 * saved with their own meanings. */
async function submitted(submission: object, processing?: object, options: { problemId?: string; beforeMeanings?: Promise<void> } = {}) {
  const document = newDocument();
  const container = document.createElement("div"), header = document.createElement("div");
  const badges: string[] = [];
  const calls: string[] = [];
  document.body.append(container);
  const ui = { ...optionWidgets, mountDisclosure, mountBadge: (slot: HTMLElement, props: { text: string }) => { badges.push(props.text); slot.textContent = props.text; return { update() {}, dispose() {} }; } };
  const spans = [{ sentence: 2, tokens: [3] }, { sentence: 4, tokens: [4] }, { sentence: 5, tokens: [1] }, { sentence: 6, tokens: [5] }, { sentence: 6, tokens: [8] }];
  const call = async (op: string) => {
    calls.push(op);
    if (op === "practice-progress") return { answered: ["1"], spans };
    if (op === "word-meanings") {
      await options.beforeMeanings;
      return { words: { "菜单": { itemId: 2, meaning: "menu (saved)" }, "羊肉面": { itemId: 4, meaning: "lamb noodles (saved)" } } };
    }
    throw new Error(op);
  };
  const dispose = mountHingeSubmitted(container, { chatId: "c1", problemId: options.problemId ?? "p1", contractVersion: 1, signal: new AbortController().signal, headerContainer: header,
    input: { statement: "?", payload: { ...payload, modelSolution: "x" } }, submission, ...(processing ? { processing } : {}) } as never, { ui: ui as never, call });
  const at = { result: header.textContent };
  await flush();
  const options_ = answeredRows(container);
  return {
    container, badges, calls, dispose, resultAtOnce: at.result,
    heading: container.querySelector(".lh-hinge__qhead")?.textContent,
    question: container.querySelector(".lh-hinge__question")?.textContent,
    options: options_.map(o => [o.textContent, o.getAttribute("data-selected") === "true" ? "true" : null, o.getAttribute("data-correct")]),
    lit: [...container.querySelectorAll(".lh-hinge__tok[data-lit=true]")].map(n => n.textContent),
    sentence: [...container.querySelectorAll(".lh-hinge__tok")].map(n => n.textContent).join(""),
    wordLine: container.querySelector(".lh-hinge__wordline")?.textContent ?? null,
    later: container.querySelector(".lh-result-later")?.textContent ?? null,
  };
}

it("the submitted card shows the result at once: the question, its options in the order posed with the pick green when right, the badge \"Correct\", the sentence with the word lit and its pronunciation and meaning", async () => {
  const card = await submitted({ status: "answered", question: 1, choice: "A museum", tapped: [] }, { result: { question: 1, word: "博物馆", correct: true, lookedUp: false } });
  assert.equal(card.resultAtOnce, "Correct", "at once, from the saved processing, without waiting for the tutor");
  assert.equal(card.heading, "Question 1 of 5");
  assert.equal(card.question, "What place did they visit in Shanghai before they went for noodles?");
  const order = shuffleOptions(payload.questions[0]!.options, "p1:1").map(o => o.label);
  assert.deepEqual(card.options.map(([label]) => label), order, "the order the editor showed");
  assert.ok(answeredRows(card.container).every(row => !row.hasAttribute("data-letter")), "old saved results carry no letters");
  assert.deepEqual(card.options.find(([label]) => label === "A museum"), ["A museum", "true", "true"]);
  assert.ok(card.options.filter(([label]) => label !== "A museum").every(([, pick, right]) => pick === null && right === "false"));
  assert.equal(card.sentence, "我们参观了博物馆。");
  assert.deepEqual(card.lit, ["博物馆"]);
  assert.equal(card.wordLine, "博物馆 · bówùguǎn · museum", "the token's pronunciation and the tutor's meaning for a word that isn't saved");
  assert.equal(card.later, null, "a right answer owes nothing");
  assert.deepEqual(card.badges, ["Correct"], "the result, once, in the card's top row");
  assert.ok(!card.container.textContent!.includes("Correct"));
  card.dispose();
  assert.equal(card.container.children.length, 0);
});

it("keeps the full text folded below the question and its word, and opening it does not let the learner record a tap", async () => {
  let release!: () => void;
  const beforeMeanings = new Promise<void>(resolve => { release = resolve; });
  const submission = { status: "answered", question: 1, choice: "A museum", tapped: [] };
  const card = await submitted(submission, { result: { question: 1, word: "博物馆", correct: true, lookedUp: false } }, { beforeMeanings });
  const context = card.container.querySelector<HTMLButtonElement>(".host-disclosure")!;
  assert.equal(context.textContent, "The text");
  assert.equal(context.getAttribute("aria-expanded"), "false");
  assert.equal(card.container.querySelector(".lh-hinge__text"), null);
  assert.deepEqual([...context.parentElement!.parentElement!.children].map(node => node === context.parentElement ? "text" : node.className),
    ["lh-hinge__qhead", "lh-hinge__question lh-prose", "lh-hinge__options", "lh-hinge__shown lh-prose", "lh-hinge__wordline lh-prose", "text"]);
  context.click();
  const text = card.container.querySelector(".lh-hinge__text")!;
  assert.equal(text.getAttribute("lang"), "zh");
  assert.equal(text.querySelectorAll(".lh-hinge__word").length, 38, "the whole passage from the composer");
  assert.equal(text.querySelector("button, [tabindex]"), null, "words are not controls");
  const word = [...text.querySelectorAll(".lh-hinge__word")].find(node => node.querySelector(".lh-hinge__w")?.textContent === "博物馆")!;
  const document = card.container.ownerDocument;
  word.dispatchEvent(new document.defaultView!.Event("click", { bubbles: true }));
  const toggle = card.container.querySelector<HTMLButtonElement>(".lh-hinge__toggle")!;
  const focused = trackFocus(document);
  toggle.focus();
  toggle.click();
  assert.equal(text.getAttribute("data-pronunciation"), "shown");
  assert.equal(word.querySelector(".lh-hinge__pron")!.textContent, "bówùguǎn");
  assert.equal(card.container.querySelector(".lh-hinge__lookup"), null);
  assert.deepEqual(card.calls, ["practice-progress", "word-meanings"], "toggling pronunciation and clicking a word make no requests");
  assert.deepEqual(submission.tapped, []);
  assert.equal(card.container.querySelector(".lh-hinge__wordline")!.textContent, "", "feedback detail is still pending");
  release();
  await flush();
  assert.equal(card.container.querySelector(".lh-hinge__wordline")!.textContent, "博物馆 · bówùguǎn · museum");
  assert.equal(context.getAttribute("aria-expanded"), "true");
  assert.equal(text, card.container.querySelector(".lh-hinge__text"));
  assert.equal(focused(), toggle);
  card.dispose();
});

it("without randomUUID, two answers to the same reading each control their own expanded text", t => {
  const previous = Object.getOwnPropertyDescriptor(crypto, "randomUUID");
  Object.defineProperty(crypto, "randomUUID", { configurable: true, value: undefined });
  t.after(() => {
    if (previous) Object.defineProperty(crypto, "randomUUID", previous);
    else Reflect.deleteProperty(crypto, "randomUUID");
  });
  const document = newDocument();
  const answers = [1, 2].map(question => {
    const container = document.createElement("div");
    document.body.append(container);
    t.after(mountHingeSubmitted(container, { chatId: "c1", problemId: "same-reading", contractVersion: 1, signal: new AbortController().signal,
      input: { statement: "?", payload: { ...payload, modelSolution: "x" } }, submission: { status: "answered", question, dontKnow: true, tapped: [] },
    } as never, { ui: { ...optionWidgets, mountDisclosure, mountBadge: () => ({ update() {}, dispose() {} }) } as never, call: async () => ({}) }));
    container.querySelector<HTMLButtonElement>(".host-disclosure")!.click();
    return { text: container.querySelector(".lh-hinge__text")!, toggle: container.querySelector<HTMLButtonElement>(".lh-hinge__toggle")! };
  });
  assert.notEqual(answers[0]!.text.id, answers[1]!.text.id);
  for (const { text, toggle } of answers) assert.ok(document.getElementById(toggle.getAttribute("aria-controls")!) === text);
  answers[1]!.toggle.click();
  assert.deepEqual(answers.map(({ text }) => text.getAttribute("data-pronunciation")), ["hidden", "shown"]);
});

it("the hinge options take their answered letters and order from the saved submission result", async () => {
  const options = payload.questions[0]!.options;
  const positions = options.map((_, i) => options.length - i);
  const optionOrder = Object.fromEntries(positions.map((position, i) => [String.fromCharCode(65 + i), position]));
  const card = await submitted({ status: "answered", question: 1, choice: "A museum", tapped: [] }, { result: { question: 1, word: "博物馆", correct: true, lookedUp: false, optionOrder } });
  assert.deepEqual(answeredRows(card.container).map(row => [row.textContent, row.getAttribute("data-letter")]), positions.map((position, i) => [options[position - 1]!.label, String.fromCharCode(65 + i)]));
  card.dispose();
});

it("the submitted card after a miss: the pick red, the right option green, the badge \"Incorrect\", the repository's meaning and \"comes back later\"", async () => {
  const card = await submitted({ status: "answered", question: 2, choice: "The bill", tapped: [] }, { result: { question: 2, word: "菜单", correct: false, lookedUp: false } });
  assert.deepEqual(card.badges, ["Incorrect"]);
  assert.deepEqual(card.options.find(([label]) => label === "The bill"), ["The bill", "true", "false"]);
  assert.deepEqual(card.options.find(([label]) => label === "The menu"), ["The menu", null, "true"]);
  assert.deepEqual(card.lit, ["菜单"]);
  assert.equal(card.wordLine, "菜单 · càidān · menu (saved)", "the repository's meaning for a saved word");
  assert.equal(card.later, "菜单 comes back later.");
});

it("the submitted card after a looked-up right answer has the one badge \"Correct with help\" and owes a retest", async () => {
  const card = await submitted({ status: "answered", question: 4, choice: "Two bowls of lamb noodles", tapped: ["羊肉面"] }, { result: { question: 4, word: "羊肉面", correct: true, lookedUp: true } });
  assert.deepEqual(card.badges, ["Correct with help"]);
  assert.equal(card.wordLine, "羊肉面 · yángròumiàn · lamb noodles (saved)");
  assert.equal(card.later, "羊肉面 comes back later.");
});

it("the submitted card after \"I don't know\" has the badge \"Didn't know\", with the right option green and no pick, and owes a retest", async () => {
  const card = await submitted({ status: "answered", question: 5, dontKnow: true, tapped: [] }, { result: { question: 5, word: "香菜", dontKnow: true, lookedUp: false } });
  assert.deepEqual(card.badges, ["Didn't know"]);
  assert.ok(card.options.every(([, pick]) => pick === null), "no pick");
  assert.deepEqual(card.options.find(([label]) => label === "Cilantro"), ["Cilantro", null, "true"]);
  assert.deepEqual(card.lit, ["香菜"]);
  assert.equal(card.wordLine, "香菜 · xiāngcài · cilantro");
  assert.equal(card.later, "香菜 comes back later.");
});

it("an answer saved before the result views shows its result from the same saved fields; one whose processing failed shows the pick and \"Not checked\" with no colours", async () => {
  const old = await submitted({ status: "answered", question: 3, choice: "They were sold out", tapped: [] }, { result: { question: 3, word: "卖完", correct: true, lookedUp: false } });
  assert.deepEqual(old.badges, ["Correct"]);
  assert.equal(old.wordLine, "卖完 · mài wán · sold out");
  for (const processing of [{ error: { message: "failed" } }, undefined, { result: { question: 2, word: "菜单", correct: true, lookedUp: false } }]) {
    const failed = await submitted({ status: "answered", question: 3, choice: "They were too spicy", tapped: [] }, processing);
    assert.deepEqual(failed.badges, ["Not checked"], JSON.stringify(processing));
    assert.deepEqual(failed.options.find(([label]) => label === "They were too spicy"), ["They were too spicy", "true", null], "the pick, with no colours");
    assert.ok(failed.options.every(([, , right]) => right === null));
    assert.equal(failed.later, null);
  }
});

it("the submitted card tells the editor on the page that its question is answered, at once", async () => {
  const heard: number[] = [];
  const off = onHingeAnswered("p-announce", n => heard.push(n));
  const card = await submitted({ status: "answered", question: 2, choice: "The bill", tapped: [] }, { result: { question: 2, word: "菜单", correct: false, lookedUp: false } }, { problemId: "p-announce" });
  assert.deepEqual(heard, [2]);
  off();
  card.dispose();
  const renderer = hingeRenderer({ ui: {} as never, call: async () => ({}) });
  assert.equal(renderer.id, "hinge_reading");
  assert.deepEqual(renderer.supportedContractVersions, [1]);
});

it("the editor shows the text, the open question and \"Question n of m\" with no rows of earlier questions, and lights each answered question's word quietly: not a button, no tab stop, no tap, lit after every refresh", async () => {
  const card = mount({ answered: ["1", "2"] });
  await flush();
  assert.equal(card.container.querySelectorAll(".lh-hinge__done").length, 0);
  assert.equal(card.container.querySelector(".lh-hinge__qhead")!.textContent, "Question 3 of 5");
  const lit = () => [...card.container.querySelectorAll<HTMLElement>(".lh-hinge__text [data-lit=true]")];
  assert.deepEqual(lit().map(node => [node.tagName, node.querySelector(".lh-hinge__w")!.textContent, node.hasAttribute("tabindex")]), [["SPAN", "博物馆", false], ["SPAN", "菜单", false]]);
  assert.deepEqual(lit().map(node => node.querySelector(".lh-hinge__sr")!.textContent), ["博物馆, answered", "菜单, answered"], "each lit word's name for screen readers");
  assert.equal(card.word("博物馆"), undefined, "no longer a button");
  assert.equal(card.container.querySelectorAll("button.lh-hinge__word").length, 36);
  assert.deepEqual([...card.container.querySelectorAll<HTMLButtonElement>("button.lh-hinge__word")].filter(b => b.getAttribute("tabindex") === "0").map(b => b.dataset.word), ["上周"], "the words keep one tab stop");
  lit()[0]!.dispatchEvent(new card.document.defaultView!.Event("click"));
  assert.equal(card.container.querySelector<HTMLElement>(".lh-hinge__lookup")!.hidden, true, "a lit word is not tapped");
  card.handle.update({ active: false, submission: { status: "empty" } });
  card.setAnswered(["1", "2", "3"]);
  card.handle.update({ active: true, submission: { status: "empty" } });
  await flush();
  assert.deepEqual(lit().map(node => node.querySelector(".lh-hinge__w")!.textContent), ["博物馆", "菜单", "卖完"], "still lit, and the next one too");
  card.setAnswered([]);
  card.handle.update({ active: false, submission: { status: "empty" } });
  card.handle.update({ active: true, submission: { status: "empty" } });
  await flush();
  assert.equal(lit().length, 3, "a lit word stays lit until the text closes");
  card.handle.dispose();
});

it("lights a word written as several tokens as one word", async () => {
  const split = { ...payload, text: payload.text.map((line, i) => (i === 5 ? sentence("我 要 了 两 碗 羊肉 面 ， 不要 香菜 。") : line)) } as HingePayload;
  const spans = SPANS.map((span, i) => (i === 3 ? { sentence: 6, tokens: [5, 6] } : i === 4 ? { sentence: 6, tokens: [9] } : span));
  const card = mount({ answered: ["4"], payload: split, spans });
  await flush();
  const lit = [...card.container.querySelectorAll<HTMLElement>(".lh-hinge__text [data-lit=true]")];
  assert.deepEqual(lit.map(node => node.querySelector(".lh-hinge__w")!.textContent), ["羊肉", "面"]);
  assert.deepEqual(lit.map(node => node.querySelector(".lh-hinge__sr")?.textContent ?? null), [null, "羊肉面, answered"], "one name, on the word's last token");
  card.handle.dispose();
});

it("lights a question's word at once when its submitted card says it is answered, before the editor turns active again", async () => {
  const card = mount({ answered: [], problemId: "p-b4" });
  await flush();
  card.handle.update({ active: false, submission: { status: "empty" } });
  const document = newDocument();
  mountHingeSubmitted(document.createElement("div"), { chatId: "c1", problemId: "p-b4", contractVersion: 1, signal: new AbortController().signal,
    input: { statement: "?", payload: { ...payload, modelSolution: "x" } }, submission: { status: "answered", question: 1, choice: "A museum", tapped: [] },
    processing: { result: { question: 1, word: "博物馆", correct: true, lookedUp: false } } } as never, { ui: { ...optionWidgets, mountDisclosure, mountBadge: () => ({ update() {}, dispose() {} }) } as never, call: async () => ({}) });
  const lit = [...card.container.querySelectorAll<HTMLElement>(".lh-hinge__text [data-lit=true]")];
  assert.deepEqual(lit.map(node => node.querySelector(".lh-hinge__w")!.textContent), ["博物馆"], "lit while the card is still inactive");
  assert.equal(card.container.querySelector(".lh-hinge__qhead")!.textContent, "Question 1 of 5", "the open question moves on when the turn ends, as before");
  card.handle.dispose();
});

it("a word its submitted card lit stays lit after a refresh whose answers do not list it yet, until the text closes", async () => {
  const card = mount({ answered: [], problemId: "p-g5" });
  const document = newDocument();
  mountHingeSubmitted(document.createElement("div"), { chatId: "c1", problemId: "p-g5", contractVersion: 1, signal: new AbortController().signal,
    input: { statement: "?", payload: { ...payload, modelSolution: "x" } }, submission: { status: "answered", question: 1, choice: "A museum", tapped: [] },
    processing: { result: { question: 1, word: "博物馆", correct: true, lookedUp: false } } } as never, { ui: { ...optionWidgets, mountDisclosure, mountBadge: () => ({ update() {}, dispose() {} }) } as never, call: async () => ({}) });
  await flush();
  const lit = () => [...card.container.querySelectorAll<HTMLElement>(".lh-hinge__text [data-lit=true]")].map(node => node.querySelector(".lh-hinge__w")!.textContent);
  assert.deepEqual(lit(), ["博物馆"], "announced before the first answers came back, which do not list it");
  card.handle.update({ active: false, submission: { status: "empty" } });
  card.handle.update({ active: true, submission: { status: "empty" } });
  await flush();
  assert.deepEqual(lit(), ["博物馆"], "still lit after another refresh");
  card.handle.dispose();
});

it("a lit word's box hugs its characters while pronunciation is hidden, and fits the pronunciation once it is shown", () => {
  const css = readFileSync(new URL("../../../src/repository/styles.css", import.meta.url), "utf8");
  assert.ok(css.includes(".lh-hinge__text[data-pronunciation=\"hidden\"] .lh-hinge__word[data-lit=\"true\"] .lh-hinge__pron { display: none; }"), "no room kept for the hidden pronunciation");
  assert.ok(!/\[data-pronunciation="shown"\][^{]*\[data-lit="true"\][^{]*\.lh-hinge__pron \{[^}]*display: none/.test(css), "shown, the pronunciation sits inside the box");
});

it("the lit word, in the editor and on the submitted card, uses a neutral colour from the host's tokens, not the accent, so in the light theme it cannot read as the Miss red", () => {
  const css = readFileSync(new URL("../../../src/repository/styles.css", import.meta.url), "utf8");
  const rules = [...css.matchAll(/([^{}]*\[data-lit="true"\][^{}]*)\{([^}]*)\}/g)].map(([, selector, body]) => ({ selector: selector!.trim(), body: body! }));
  const colour = rules.filter(rule => /\.lh-hinge__(tok|word)\[data-lit="true"\]/.test(rule.selector) && /background|box-shadow|border|color/.test(rule.body));
  assert.ok(colour.some(rule => rule.selector.includes(".lh-hinge__tok[data-lit=\"true\"]") && rule.selector.includes(".lh-hinge__word[data-lit=\"true\"]")), "one rule colours both");
  for (const rule of rules) assert.doesNotMatch(rule.body, /--lh-accent|--accent|--primary|--ring|--lh-error|--destructive/, `${rule.selector}: no accent or miss token`);
  const lit = colour.find(rule => /background/.test(rule.body))!;
  assert.match(lit.body, /background: color-mix\(in srgb, var\(--muted-foreground, #8d8d8d\) 18%, transparent\);/, "a muted tint");
  assert.match(lit.body, /box-shadow: inset 0 -2px 0 var\(--muted-foreground, #8d8d8d\);/, "a muted underline");
});

it("the lookup line is cleared when the next question opens and when the last question is answered; a tap on the new question shows its own line, a refresh on the same question keeps it, and the taps still go out with the answer", async () => {
  const card = mount();
  await flush();
  const line = card.container.querySelector<HTMLElement>(".lh-hinge__lookup")!;
  card.click(card.word("羊肉面"));
  assert.equal(line.textContent, "羊肉面 · yángròumiàn · lamb noodles (saved)You looked up 羊肉面, so a right answer to its question counts as correct with help.");
  card.pick("A museum");
  assert.deepEqual(card.states.at(-1), { status: "ready", value: { status: "answered", question: 1, choice: "A museum", tapped: ["羊肉面"] } }, "the tap goes out with the answer");
  card.handle.update({ active: false, submission: card.states.at(-1) as never });
  assert.equal(line.hidden, false, "the line stays while the question is still the one shown");
  card.setAnswered(["1"]);
  card.handle.update({ active: true, submission: card.states.at(-1) as never });
  await flush();
  assert.equal(card.container.querySelector(".lh-hinge__qhead")!.textContent, "Question 2 of 5");
  assert.equal(line.hidden, true, "cleared when the next question opens");
  assert.equal(line.textContent, "");
  assert.equal(card.word("羊肉面").getAttribute("data-looked"), "true", "the word stays marked as looked up");
  card.pick("The menu");
  assert.deepEqual(card.states.at(-1), { status: "ready", value: { status: "answered", question: 2, choice: "The menu", tapped: ["羊肉面"] } }, "the taps are unchanged");
  card.click(card.word("参观"));
  assert.equal(line.hidden, false);
  assert.equal(line.textContent, "参观 · cānguān · to visit; tour", "a tap on the new question shows its own line");
  card.handle.update({ active: false, submission: card.states.at(-1) as never });
  card.handle.update({ active: true, submission: card.states.at(-1) as never });
  await flush();
  assert.equal(card.container.querySelector(".lh-hinge__qhead")!.textContent, "Question 2 of 5");
  assert.equal(line.textContent, "参观 · cānguān · to visit; tour", "a refresh on the same question keeps the line");
  card.setAnswered(["1", "2", "3", "4", "5"]);
  card.handle.update({ active: false, submission: card.states.at(-1) as never });
  card.handle.update({ active: true, submission: card.states.at(-1) as never });
  await flush();
  assert.ok(card.container.querySelector(".lh-hinge__all"));
  assert.equal(line.hidden, true, "cleared when the last question is answered");
  assert.equal(line.textContent, "");
  card.handle.dispose();
});

it("a tap on a question's word in the form the question names in appears_as, one token or a part of it, is looking that word up", async () => {
  const named = {
    ...german,
    target: [{ form: "das Haus", meaning: "the house", appears_as: "Haus" }, { form: "sehen", meaning: "to see", appears_as: "sieht" }, { form: "der Bahnhof", meaning: "the station" }],
    text: ["Anna wohnt in einem Haus .", "Sie sieht einen Hund .", "Der Bahnhof ist groß ."].map(line => line.split(" ").map(germanToken)),
  } as HingePayload;
  const { container, word, click } = mount({ payload: named, spans: [{ sentence: 1, tokens: [4] }, { sentence: 2, tokens: [1] }, { sentence: 3, tokens: [0, 1] }] });
  await flush();
  const line = container.querySelector(".lh-hinge__lookup")!;
  click(word("Haus"));
  assert.equal(line.textContent, "Haus · Haus (tutor)You looked up Haus, so a right answer to its question counts as correct with help.", "the open question's word as it stands");
  click(word("sieht"));
  assert.equal(line.textContent, "sieht · sieht (tutor)You looked up sieht, so a right answer to its question counts as correct with help.", "a later question's word as it stands");
  click(word("einem"));
  assert.equal(line.textContent, "einem · einem (tutor)", "a supporting word");
});

/** An Arabic text with ذهب saved twice, "went" [1] and "gold" [2]; question 1 is on [2]. */
const DHAHAB: HingePayload = {
  target: [{ id: 2 }], language: "ar",
  text: [[{ w: "اشترى", pronunciation: "ištarā", meaning: "bought" }, { w: "خاتم", pronunciation: "ḵātam", meaning: "ring" }, { w: "ذهب", pronunciation: "ḏahab", meaning: "gold" }, { w: "." }]],
  questions: [{ sentence: 1, question: "What is the ring made of?", options: [{ label: "Gold" }, { label: "Silver" }], correctAnswer: "Gold" }],
};

it("a tap on letters saved as two words shows each saved meaning, first by id, joined by \" / \"", async () => {
  const { container, word, click, handle } = mount({ payload: DHAHAB, answered: [], spans: [{ sentence: 1, tokens: [2] }], meanings: { "ذهب": { itemIds: [1, 2], meaning: "went / gold" } } as never });
  await flush();
  click(word("ذهب"));
  assert.equal(container.querySelector(".lh-hinge__meaning")!.textContent, "ذهب · ḏahab · went / gold");
  handle.dispose();
});

it("the result card of a question on a word named by id shows that word's own meaning, asking for its id", async () => {
  const document = newDocument();
  const container = document.createElement("div"), header = document.createElement("div");
  const asked: unknown[] = [];
  const call = async (op: string, input?: unknown) => {
    if (op === "practice-progress") return { answered: ["1"], spans: [{ sentence: 1, tokens: [2] }] };
    if (op === "word-meanings") { asked.push(input); return { words: { "ذهب": { itemIds: [1, 2], meaning: "went / gold" } }, items: { "2": "gold" } }; }
    if (op === "practice-results") return { answers: [] };
    throw new Error(op);
  };
  const submission = { status: "answered", question: 1, choice: "Gold", tapped: [] };
  const dispose = mountHingeSubmitted(container, { chatId: "c1", problemId: "p1", contractVersion: 1, signal: new AbortController().signal, headerContainer: header,
    input: { statement: "?", payload: { ...DHAHAB, modelSolution: "x" } }, submission, processing: { result: { question: 1, word: "ذهب", correct: true, lookedUp: false } } } as never,
    { ui: { ...optionWidgets, mountDisclosure, mountBadge: () => ({ update() {}, dispose() {} }) } as never, call });
  await flush();
  assert.deepEqual(asked, [{ language: "ar", forms: ["ذهب"], itemIds: [2] }]);
  assert.equal(container.querySelector(".lh-hinge__wordline")!.textContent, "ذهب · ḏahab · gold");
  dispose();
});

it("focus returns to the selected I don't know row", async () => {
  const { document, container, handle, click } = mount();
  trackFocus(document);
  await flush();
  click([...container.querySelectorAll("button")].find(b => b.textContent === "I don't know")!);
  document.body.focus();
  handle.focus!();
  assert.equal(document.activeElement?.textContent, "I don't know");
  handle.dispose();
});
