/** The hinge reading card. The text stays on screen, with its pronunciation hidden until the
 * toggle; each word is a button that shows its meaning (the repository's for a saved word, the tutor's for any other).
 * Below it, the first open question with its options and "I don't know". The card asks the backend which questions the
 * chat has answered when it mounts and each time it turns active again, so a reload or a new turn shows the next open
 * question (taps live in the open card and go out with each answer). The submitted card shows the pick and no
 * verdict: the practice agent replies. */
import type { JsonValue, PluginProblemEditorHandle, PluginSelectedProblemEditorProps, PluginSelectedProblemRenderer, PluginProblemSubmissionState, PluginQuestionEditorKey } from "learnharness-plugin-api";
import { element, idOf } from "../../speech/dom.ts";
import { dontKnowButton } from "../../speech/dont-know.ts";
import { shuffleOptions } from "../../speech/editor.ts";
import { combine, mountBadge, type Ui } from "../../speech/views.ts";
import { spacedScript } from "../words/normalize.ts";
import { RESULT_LINES, comesBackLater, type ResultEvents } from "./result-view.ts";
import { HINGE_TYPE_ID, isWordToken, type HingePayload, type HingeSubmission, type HingeToken } from "../questions/hinge-reading.ts";
import { joinWords } from "../words/word-match.ts";
import { answerText, inLanguage, inLanguageRow, ownDirection } from "../page/words-nodes.ts";

/** A label with its own final mark keeps it; any other ends with ".". */
const ended = (label: string) => (/[.!?…。！？]$/u.test(label.trimEnd()) ? label : `${label}.`);

/** The card's text. */
export const HINGE_CARD_TEXT = {
  heading: "The text",
  showPronunciation: "Show pronunciation",
  hidePronunciation: "Hide pronunciation",
  hint: "Tap a word to see its meaning. Looking up the word a question is about makes that answer helped: it is saved, but it is not a pass.",
  lookup: (word: string, pronunciation: string, meaning: string) => `${word} · ${pronunciation} · ${meaning}`,
  helped: (word: string) => `You looked up ${word}. Its question is now helped.`,
  noMeaning: "No meaning was given for this word.",
  questionHeading: (n: number, m: number) => `Question ${n} of ${m}`,
  options: "Answer options",
  /** The screen-reader name of an answered question's lit word. */
  litLabel: (word: string) => `${word}, answered`,
  allAnswered: "Every question is answered. The tutor closes the text.",
  loadFailed: "Could not load your answers so far. Answer the question shown.",
  lookedUpBadge: "looked up",
  /** The submitted card's result lines, the label of the lit word and the screen-reader names of
   * the pick and the right option. */
  resultRight: "Right.",
  resultWrong: (label: string) => `Not quite. The answer is ${ended(label)}`,
  resultHelped: "Right, with help. Not a pass.",
  resultDontKnow: (label: string) => `Didn't know. The answer is ${ended(label)}`,
  hingeLabel: "The word it turns on",
  yourPick: "Your pick",
  rightAnswer: "The right answer",
} as const;

/** What the card calls in the plugin's backend, and the host's live events (when to look at results again). */
type HingeDeps = { ui: Ui; call(operation: string, input?: unknown): Promise<unknown> } & Partial<ResultEvents>;

/** The editor's draft: the open question's pick or "I don't know", and every word tapped on the card so far. */
type HingeDraft = { question?: number; choice?: string; dontKnow?: true; tapped: string[] };

/** The first question, in order, that the chat has not answered; null when every question is answered. */
export function currentQuestion(payload: HingePayload, answered: ReadonlySet<number>): number | null {
  for (let n = 1; n <= payload.questions.length; n++) if (!answered.has(n)) return n;
  return null;
}

/** The open question's pick or "I don't know", with every tap so far. A pick on a question already answered, or
 * none, is no value; so is a card whose questions are all answered. */
export function hingeState(payload: HingePayload, draft: HingeDraft, answered: ReadonlySet<number>): PluginProblemSubmissionState {
  const open = currentQuestion(payload, answered);
  if (open === null || draft.question !== open) return { status: "empty" };
  const tapped = [...draft.tapped];
  if (draft.dontKnow) return { status: "ready", value: { status: "answered", question: open, dontKnow: true, tapped } };
  if (draft.choice === undefined) return { status: "empty" };
  return { status: "ready", value: { status: "answered", question: open, choice: draft.choice, tapped } };
}

/** A word tapped for its meaning, added once. */
export function addTap(tapped: readonly string[], word: string): string[] {
  return tapped.includes(word) ? [...tapped] : [...tapped, word];
}

/** Adopt the host's value when it carries a pick or the press; no tap is lost. */
export function readHingeDraft(submission: PluginProblemSubmissionState, current: HingeDraft): HingeDraft {
  if (submission.status === "empty" || !submission.value || typeof submission.value !== "object" || Array.isArray(submission.value)) return current;
  const value = submission.value as Record<string, JsonValue>;
  if (typeof value.question !== "number") return current;
  const tapped = Array.isArray(value.tapped) ? value.tapped.filter((w): w is string => typeof w === "string").reduce(addTap, current.tapped) : current.tapped;
  if (typeof value.choice === "string") return { question: value.question, choice: value.choice, tapped };
  if (value.dontKnow === true) return { question: value.question, dontKnow: true, tapped };
  return current;
}

/** An opening quote or bracket, or an opening ¿ or ¡: the token after it takes no space. */
const OPENING = /^[\p{Ps}\p{Pi}¿¡]/u;

/** Which tokens of the text take a space before them, sentence by sentence. None in a script written without spaces
 * (the rule joinWords uses). In other scripts a word takes one, and so does an opening quote, bracket, ¿ or ¡, except at the
 * start of the text and right after an opening quote or bracket; other punctuation never does. */
export function spacesBefore(text: readonly (readonly HingeToken[])[], language: string): boolean[][] {
  const spaced = spacedScript(language);
  let previous: HingeToken | null = null;
  return text.map(sentence => sentence.map(token => {
    const space = spaced && previous !== null && !OPENING.test(previous.w) && (isWordToken(token) || OPENING.test(token.w));
    previous = token;
    return space;
  }));
}

/** Each form's saved words and their meanings, joined when it fits several. */
type Meanings = Record<string, { itemIds: number[]; meaning: string }>;

/** The text card's parts: its heading and pronunciation toggle, and the text with one button per word. `words` lists the
 * tappable words in order (a lit word leaves it later); `tokenButtons` finds a word token's button by sentence (from 1)
 * and token index, so a lit word can take its place; `places` gives each button's sentence (from 1) and token index. */
function hingeText(document: Document, payload: HingePayload, problemId: string) {
  const head = element(document, "div", "lh-hinge__head");
  const heading = element(document, "h3", "lh-hinge__heading", HINGE_CARD_TEXT.heading);
  heading.id = idOf("lh-hinge-heading", problemId);
  const toggle = element(document, "button", "lh-listening-button lh-hinge__toggle", HINGE_CARD_TEXT.showPronunciation);
  toggle.type = "button";
  head.append(heading, toggle);
  const text = element(document, "div", "lh-hinge__text");
  text.id = idOf("lh-hinge-text", problemId);
  text.setAttribute("role", "group");
  text.setAttribute("aria-labelledby", heading.id);
  text.setAttribute("data-pronunciation", "hidden");
  text.setAttribute("data-spaced", String(spacedScript(payload.language)));
  // The text's language, and the direction of its words, so an Arabic text runs right to left.
  inLanguageRow(text, payload.language, payload.text.flat().map(token => token.w).join(" "));
  toggle.setAttribute("aria-controls", text.id);
  const words: { button: HTMLButtonElement; token: HingeToken }[] = [];
  const tokenButtons = new Map<string, { button: HTMLButtonElement; token: HingeToken }>();
  const places = new Map<HTMLButtonElement, { sentence: number; token: number }>();
  const spaces = spacesBefore(payload.text, payload.language);
  for (const [s, sentence] of payload.text.entries()) {
    const line = element(document, "span", "lh-hinge__sentence");
    sentence.forEach((token, t) => {
      const spaced = <T extends HTMLElement>(node: T): T => { if (spaces[s]![t]) node.setAttribute("data-space", "before"); return node; };
      if (!isWordToken(token)) { line.append(spaced(element(document, "span", "lh-hinge__punct", token.w))); return; }
      const button = spaced(element(document, "button", "lh-hinge__word"));
      button.type = "button";
      button.dataset.word = token.w;
      button.setAttribute("aria-label", token.w);
      button.setAttribute("tabindex", words.length === 0 ? "0" : "-1");
      button.append(element(document, "span", "lh-hinge__pron", token.pronunciation ?? " "), element(document, "span", "lh-hinge__w", token.w));
      const entry = { button, token };
      words.push(entry);
      tokenButtons.set(`${s + 1}:${t}`, entry);
      places.set(button, { sentence: s + 1, token: t });
      line.append(button);
    });
    text.append(line);
  }
  return { head, toggle, text, words, tokenButtons, places };
}

/** One open question: its heading, the question, and its options as radios in the problem's own shuffled order. */
function hingeQuestion(document: Document, payload: HingePayload, problemId: string, open: number): { nodes: HTMLElement[]; inputs: HTMLInputElement[] } {
  const question = payload.questions[open - 1]!;
  const qhead = element(document, "h3", "lh-hinge__qhead", HINGE_CARD_TEXT.questionHeading(open, payload.questions.length));
  qhead.id = idOf(`lh-hinge-q${open}`, problemId);
  const asked = element(document, "p", "lh-hinge__question", question.question);
  const group = element(document, "div", "lh-listening-options");
  group.setAttribute("role", "radiogroup");
  group.setAttribute("aria-label", HINGE_CARD_TEXT.options);
  group.setAttribute("aria-describedby", qhead.id);
  const inputs: HTMLInputElement[] = [];
  for (const option of shuffleOptions(question.options, `${problemId}:${open}`)) {
    const label = element(document, "label", "lh-listening-option");
    const input = document.createElement("input");
    input.type = "radio";
    input.name = `lh-hinge-${problemId}-${open}`;
    input.value = option.label;
    // A label in the text's own script carries its language.
    label.append(input, answerText(element(document, "span", "", option.label), option.label, payload.language));
    group.append(label);
    inputs.push(input);
  }
  return { nodes: [qhead, asked, group], inputs };
}

/** practice-progress's answer: the questions the chat has answered, and where each question's word sits (null when the
 * answer gives no places). */
function readProgress(result: unknown): { list: number[]; where: { sentence: number; tokens: number[] }[] | null } {
  const reply = result as { answered?: unknown; spans?: unknown } | null;
  const list = Array.isArray(reply?.answered) ? reply.answered.map(Number).filter(n => Number.isInteger(n)) : [];
  const where = Array.isArray(reply?.spans) ? (reply.spans as { sentence?: unknown; tokens?: unknown }[]).map(span => ({
    sentence: typeof span?.sentence === "number" ? span.sentence : 0,
    tokens: Array.isArray(span?.tokens) ? span.tokens.filter((t): t is number => Number.isInteger(t)) : [],
  })) : null;
  return { list, where };
}

export function mountHingeEditor(container: HTMLElement, props: PluginSelectedProblemEditorProps<HingePayload>, deps: HingeDeps): PluginProblemEditorHandle {
  const document = container.ownerDocument;
  const payload = props.input.payload;
  const root = element(document, "div", "lh-listening-editor lh-hinge");
  container.append(root);
  const release = combine([() => root.remove()]);
  let disposed = false;
  let active = props.active;
  let draft = readHingeDraft(props.submission, { tapped: [] });
  /** The questions the chat has answered; null until the first answer from the backend. */
  let answered: Set<number> | null = null;
  let loadFailed = false;
  let meanings: Meanings = {};
  let shown = false;
  let request = 0;
  /** Where each question's word sits (from practice-progress), and the questions whose word is lit: answered in the
   * chat, or announced by their submitted card on this page. A lit word stays lit until the text closes. */
  let spans: { sentence: number; tokens: number[] }[] | null = null;
  const lit = new Set<number>();

  const { head, toggle, text, words, tokenButtons, places } = hingeText(document, payload, props.problemId);
  toggle.addEventListener("click", () => {
    shown = !shown;
    toggle.textContent = shown ? HINGE_CARD_TEXT.hidePronunciation : HINGE_CARD_TEXT.showPronunciation;
    text.setAttribute("data-pronunciation", shown ? "shown" : "hidden");
  });
  for (const { button } of words) {
    button.addEventListener("click", () => tap(words.findIndex(w => w.button === button)));
    button.addEventListener("keydown", event => move(event, words.findIndex(w => w.button === button)));
  }

  /** In a right-to-left text the screen-reader name of a lit word takes the page's
   * language, so "…, answered" is not read as the text's language; the word inside it keeps the text's. */
  const rtl = text.getAttribute("dir") === "rtl";
  const litName = (name: string): HTMLElement => {
    if (!rtl) return element(document, "span", "lh-hinge__sr", HINGE_CARD_TEXT.litLabel(name));
    const sr = element(document, "span", "lh-hinge__sr");
    sr.lang = document.documentElement?.lang ?? "";
    const [before, after] = HINGE_CARD_TEXT.litLabel("\u0000").split("\u0000");
    sr.append(before!, inLanguage(element(document, "span", "", name), payload.language), after!);
    return sr;
  };
  /** Each lit question's word becomes a quiet span in place of its buttons: no tap and no tab stop. Its screen-reader
   * name sits on its last token, so a word of several tokens is named once. */
  const lightWords = () => {
    if (!spans) return;
    for (const n of lit) {
      const span = spans[n - 1];
      const run = (span?.tokens ?? []).map(t => tokenButtons.get(`${span!.sentence}:${t}`)).filter((entry): entry is { button: HTMLButtonElement; token: HingeToken } => !!entry);
      if (!run.length || run.some(entry => !entry.button.isConnected)) continue;
      const name = joinWords(run.map(entry => entry.token.w), payload.language);
      run.forEach((entry, k) => {
        const quiet = element(document, "span", "lh-hinge__word");
        quiet.setAttribute("data-lit", "true");
        if (entry.button.hasAttribute("data-space")) quiet.setAttribute("data-space", "before");
        for (const part of [...entry.button.children]) { part.setAttribute("aria-hidden", "true"); quiet.append(part); }
        if (k === run.length - 1) quiet.append(litName(name));
        const had = entry.button.getAttribute("tabindex") === "0";
        entry.button.replaceWith(quiet);
        words.splice(words.indexOf(entry), 1);
        if (had && words[0]) words[0].button.setAttribute("tabindex", "0");
      });
    }
  };
  const offAnswered = onHingeAnswered(props.problemId, n => { if (disposed || lit.has(n)) return; lit.add(n); lightWords(); });
  const lookup = element(document, "p", "lh-hinge__lookup");
  // In a right-to-left text the lookup line runs right to left too, so it sits on
  // the side the text starts.
  if (rtl) lookup.setAttribute("dir", "rtl");
  lookup.setAttribute("role", "status");
  lookup.hidden = true;
  const hint = element(document, "p", "lh-listening-editor__hint lh-hinge__hint", HINGE_CARD_TEXT.hint);
  const textCard = element(document, "section", "lh-hinge__card");
  textCard.append(head, text, lookup, hint);
  root.append(textCard);

  // The questions: the answered ones, then the open one.
  const questions = element(document, "section", "lh-hinge__questions");
  root.append(questions);
  const dontKnow = dontKnowButton(document, () => {
    const open = answered && currentQuestion(payload, answered);
    if (!active || !open) return;
    draft = draft.dontKnow ? { question: open, tapped: draft.tapped } : { question: open, dontKnow: true, tapped: draft.tapped };
    apply();
    publish();
  });
  let radios: HTMLInputElement[] = [];
  let shownQuestion: number | null | undefined;
  /** The open question last shown once the answers were known; undefined before that. */
  let openShown: number | null | undefined;

  const publish = () => {
    if (disposed || props.signal.aborted) return;
    props.onChange(answered ? hingeState(payload, draft, answered) : { status: "empty" });
  };

  /** The question whose word, as practice-progress places it, holds this button's token; null when
   * none (or before the places are known). Only a tap inside a question's own word looks that word up: the same letters
   * elsewhere in the text are a supporting word. */
  const questionAt = (button: HTMLButtonElement): number | null => {
    const place = places.get(button);
    const i = spans && place ? spans.findIndex(span => span.sentence === place.sentence && span.tokens.includes(place.token)) : -1;
    return i < 0 ? null : i + 1;
  };
  /** A question's word as the text writes it: its tokens, joined. */
  const spanWord = (n: number): string => {
    const span = spans![n - 1]!;
    return joinWords(span.tokens.map(t => payload.text[span.sentence - 1]?.[t]?.w ?? "").filter(Boolean), payload.language);
  };

  const tap = (index: number) => {
    const word = words[index];
    if (!word || disposed) return;
    for (const w of words) w.button.setAttribute("tabindex", w === word ? "0" : "-1");
    // A tap on any part of a question's word is a tap on that whole word: the word goes out as tapped, as the text
    // writes it, and it is that question's help while the question is not answered.
    const question = questionAt(word.button);
    draft = { ...draft, tapped: addTap(draft.tapped, question === null ? word.token.w : spanWord(question)) };
    word.button.setAttribute("data-looked", "true");
    const meaning = meanings[word.token.w]?.meaning ?? (word.token.meaning?.trim() ? word.token.meaning : undefined);
    const pronunciation = word.token.pronunciation?.trim();
    const shownLine = meaning === undefined ? HINGE_CARD_TEXT.noMeaning
      : pronunciation ? HINGE_CARD_TEXT.lookup(word.token.w, pronunciation, meaning) : `${word.token.w} · ${meaning}`;
    lookup.replaceChildren(inLanguage(element(document, "span", "lh-hinge__meaning", shownLine), payload.language));
    const helps = question !== null && !answered?.has(question) && !lit.has(question);
    if (helps) {
      const helped = element(document, "span", "lh-hinge__helped", HINGE_CARD_TEXT.helped(word.token.w));
      lookup.append(rtl ? ownDirection(helped) : helped);
    }
    lookup.hidden = false;
    if (active) publish();
  };

  /** The words are one stop for Tab; the arrow keys, Home and End move between them. ← and → follow the screen, so in a right-to-left text → goes back in reading order; ↓ and ↑ follow reading order. */
  const move = (event: KeyboardEvent, index: number) => {
    const last = words.length - 1;
    const [forward, back] = rtl ? ["ArrowLeft", "ArrowRight"] : ["ArrowRight", "ArrowLeft"];
    const to = event.key === forward || event.key === "ArrowDown" ? Math.min(index + 1, last)
      : event.key === back || event.key === "ArrowUp" ? Math.max(index - 1, 0)
      : event.key === "Home" ? 0 : event.key === "End" ? last : null;
    if (to === null) return;
    event.preventDefault();
    for (const [i, w] of words.entries()) w.button.setAttribute("tabindex", i === to ? "0" : "-1");
    words[to]!.button.focus();
  };

  const renderQuestions = () => {
    const open = answered ? currentQuestion(payload, answered) : null;
    // The lookup line goes when the next question opens or the last one is answered; the taps stay in the draft.
    if (answered) {
      if (openShown !== undefined && open !== openShown) { lookup.replaceChildren(); lookup.hidden = true; }
      openShown = open;
    }
    if (shownQuestion === open && questions.childElementCount) return;
    shownQuestion = open;
    radios = [];
    questions.replaceChildren();
    if (!answered) return;
    if (loadFailed) {
      const failed = element(document, "p", "lh-listening-editor__hint lh-hinge__failed", HINGE_CARD_TEXT.loadFailed);
      failed.setAttribute("role", "status");
      questions.append(failed);
    }
    if (open === null) {
      const all = element(document, "p", "lh-hinge__all", HINGE_CARD_TEXT.allAnswered);
      all.setAttribute("role", "status");
      questions.append(all);
      return;
    }
    const { nodes, inputs } = hingeQuestion(document, payload, props.problemId, open);
    radios = inputs;
    for (const input of inputs) input.addEventListener("change", () => { if (input.checked && active && !draft.dontKnow) { draft = { question: open, choice: input.value, tapped: draft.tapped }; publish(); } });
    const actions = element(document, "div", "lh-typed-actions lh-hinge__actions");
    actions.append(dontKnow.button);
    questions.append(...nodes, actions);
  };

  const apply = () => {
    renderQuestions();
    const open = answered ? currentQuestion(payload, answered) : null;
    // A pick on a question now answered is dropped; the taps stay.
    if (answered && draft.question !== undefined && draft.question !== open) draft = { tapped: draft.tapped };
    for (const radio of radios) { radio.checked = radio.value === draft.choice; radio.disabled = !active || !!draft.dontKnow; }
    dontKnow.set(!!draft.dontKnow, !active || open === null);
  };

  /** Asks the backend which questions the chat has answered; a newer request wins. */
  const refresh = () => {
    const mine = ++request;
    deps.call("practice-progress", { chatId: props.chatId, problemId: props.problemId }).then(readProgress).then(({ list, where }) => {
      if (mine !== request) return;
      answered = new Set(list);
      loadFailed = false;
      if (where) spans = where;
      for (const n of list) lit.add(n);
    }, () => {
      if (mine !== request) return;
      answered ??= new Set();
      loadFailed = true;
    }).then(() => {
      if (disposed || mine !== request) return;
      shownQuestion = undefined;
      lightWords();
      apply();
      publish();
    });
  };
  const forms = [...new Set([...words.map(w => w.token.w), ...payload.target.flatMap(entry => (entry.form === undefined ? [] : [entry.form]))])];
  deps.call("word-meanings", { language: payload.language, forms }).then(result => {
    const found = (result as { words?: unknown } | null)?.words;
    if (!disposed && found && typeof found === "object") meanings = found as Meanings;
  }, () => {});

  apply();
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    props.signal.removeEventListener("abort", dispose);
    offAnswered();
    release();
  };
  if (props.signal.aborted) dispose();
  else { props.signal.addEventListener("abort", dispose, { once: true }); publish(); refresh(); }

  /** The card's stops for Tab, in order: the toggle, the words (one stop), the options (one stop) and "I don't know". */
  const stops = (): HTMLElement[] => {
    const word = words.find(w => w.button.getAttribute("tabindex") === "0")?.button;
    const radio = radios.find(r => r.checked) ?? radios[0];
    const candidates: (HTMLElement | undefined)[] = [toggle, word, radio && !radio.disabled ? radio : undefined, dontKnow.button.isConnected && !dontKnow.button.disabled ? dontKnow.button : undefined];
    return candidates.filter((node): node is HTMLElement => !!node);
  };
  return {
    update(next) {
      if (disposed) return;
      const turnedActive = next.active && !active;
      active = next.active;
      draft = readHingeDraft(next.submission, draft);
      apply();
      // A new turn may have accepted an answer; the chat tells which.
      if (turnedActive) refresh();
    },
    focus() {
      if (disposed || !active) return;
      (radios.find(r => r.checked) ?? radios[0] ?? words.find(w => w.button.getAttribute("tabindex") === "0")?.button ?? toggle).focus();
    },
    /** Enter presses the focused button (a word, the toggle, "I don't know"); Tab moves to the card's next stop, and
     * past the last one the host's own Tab goes on. Anything else goes to the host. */
    handleKeyDown(key: PluginQuestionEditorKey) {
      const focused = document.activeElement as HTMLElement | null;
      if (disposed || !focused || !root.contains(focused)) return "pass";
      if (key === "Enter" && focused.tagName === "BUTTON") { focused.click(); return "handled"; }
      if (key !== "Tab") return "pass";
      const list = stops();
      // A radio group is one stop: any of its options stands for it.
      const group = (node: HTMLElement) => (node.tagName === "INPUT" ? (node as HTMLInputElement).name : null);
      const at = list.findIndex(node => node === focused || (group(node) !== null && group(node) === group(focused)));
      const next = at >= 0 ? list[at + 1] : undefined;
      if (!next) return "pass";
      next.focus();
      return "handled";
    },
    dispose,
  };
}

/** The submitted cards on the page tell the editor of the same problem which question was just answered, so it
 * lights that question's word at once instead of when the tutor's turn ends. Keyed by problem id. */
const answeredListeners = new Map<string, Set<(question: number) => void>>();
export function onHingeAnswered(problemId: string, listener: (question: number) => void): () => void {
  const set = answeredListeners.get(problemId) ?? new Set();
  answeredListeners.set(problemId, set);
  set.add(listener);
  return () => { set.delete(listener); if (!set.size) answeredListeners.delete(problemId); };
}
function announceAnswered(problemId: string, question: number): void {
  for (const listener of [...(answeredListeners.get(problemId) ?? [])]) listener(question);
}

/** The result the code saved at Submit, read from the processing; null when it is not a result for this question
 * (a processing error, an edited record). */
type HingeResult = { kind: "right" | "helped" | "miss" | "didntKnow"; word?: string };
function readHingeResult(processing: unknown, submission: HingeSubmission): HingeResult | null {
  const result = processing && typeof processing === "object" && "result" in processing ? (processing as { result?: unknown }).result : undefined;
  if (!result || typeof result !== "object" || Array.isArray(result)) return null;
  const r = result as Record<string, unknown>;
  if (r.question !== submission.question || typeof r.lookedUp !== "boolean") return null;
  const word = typeof r.word === "string" && r.word.trim() ? { word: r.word } : {};
  if (r.dontKnow === true) return "dontKnow" in submission ? { kind: "didntKnow", ...word } : null;
  if (typeof r.correct !== "boolean" || !("choice" in submission)) return null;
  return { kind: !r.correct ? "miss" : r.lookedUp ? "helped" : "right", ...word };
}

/** The question and its options in the order the editor showed them, the pick green when
 * right and red when wrong, the right option green, and the result line, all at once from the saved processing; then
 * the question's sentence with its word lit and the word's pronunciation and meaning, and "comes back later" while a
 * retest is owed (never on a dismissed problem). A failed processing shows the pick and "Not checked.". The
 * badge "looked up" stays. */
export function mountHingeSubmitted(container: HTMLElement, props: Parameters<NonNullable<PluginSelectedProblemRenderer<HingePayload, HingeSubmission>["mountSubmitted"]>>[1], deps: HingeDeps): () => void {
  if (props.signal.aborted) return () => {};
  const document = container.ownerDocument;
  const { submission, signal } = props;
  const payload = props.input.payload;
  const n = submission.question;
  const question = payload.questions[n - 1];
  const cleanups: (() => void)[] = [];
  const dispose = combine(cleanups);
  try {
    const body = element(document, "div", "lh-listening-answered lh-hinge-result");
    container.append(body);
    cleanups.push(() => body.remove());
    const result = question ? readHingeResult(props.processing, submission) : null;
    const choice = "choice" in submission ? submission.choice.trim() : null;
    const right = question ? question.options.find(option => option.label.trim() === question.correctAnswer.trim()) : undefined;
    if (question) {
      body.append(element(document, "h3", "lh-hinge__qhead", HINGE_CARD_TEXT.questionHeading(n, payload.questions.length)),
        element(document, "p", "lh-hinge__question", question.question));
      const list = element(document, "div", "lh-listening-options lh-hinge__options");
      for (const option of shuffleOptions(question.options, `${props.problemId}:${n}`)) {
        const picked = choice !== null && option.label.trim() === choice;
        const isRight = option === right;
        const row = element(document, "div", "lh-listening-option lh-hinge__option");
        if (picked) row.setAttribute("data-pick", "true");
        if (result) row.setAttribute("data-right", String(isRight));
        const mark = element(document, "span", "lh-listening-option__mark", result && isRight ? "✓" : result && picked ? "✗" : "");
        mark.setAttribute("aria-hidden", "true");
        row.append(mark, answerText(element(document, "span", "lh-listening-option__label lh-prose", option.label), option.label, payload.language));
        if (picked) row.append(element(document, "span", "lh-hinge__sr", HINGE_CARD_TEXT.yourPick));
        if (result && isRight) row.append(element(document, "span", "lh-hinge__sr", HINGE_CARD_TEXT.rightAnswer));
        list.append(row);
      }
      body.append(list);
    }
    const label = right?.label ?? question?.correctAnswer ?? "";
    const line = !result ? RESULT_LINES.notChecked : result.kind === "right" ? HINGE_CARD_TEXT.resultRight : result.kind === "helped" ? HINGE_CARD_TEXT.resultHelped
      : result.kind === "miss" ? HINGE_CARD_TEXT.resultWrong(label) : HINGE_CARD_TEXT.resultDontKnow(label);
    const resultLine = element(document, "p", "lh-hinge__result", line);
    resultLine.setAttribute("data-result", result ? result.kind : "not_checked");
    body.append(resultLine);
    const lookedUp = !!result && props.processing && "result" in props.processing && (props.processing.result as Record<string, unknown>).lookedUp === true;
    if (lookedUp) cleanups.push(mountBadge(props.headerContainer ?? container, deps.ui, HINGE_CARD_TEXT.lookedUpBadge, undefined, signal));
    if (question && result) {
      announceAnswered(props.problemId, n);
      mountHingeBox(body, props, deps, result, () => signal.aborted);
    }
  } catch (error) { dispose(); throw error; }
  return dispose;
}

/** The question's sentence with its word lit (where the backend says it sits), the word's pronunciation from its tokens
 * and its meaning (the repository's for a saved word, else the tutor's), and "comes back later" while a retest is owed. */
function mountHingeBox(body: HTMLElement, props: Parameters<NonNullable<PluginSelectedProblemRenderer<HingePayload, HingeSubmission>["mountSubmitted"]>>[1], deps: HingeDeps,
  result: HingeResult, gone: () => boolean): void {
  const document = body.ownerDocument;
  const payload = props.input.payload;
  const n = props.submission.question;
  const question = payload.questions[n - 1]!;
  const entry = payload.target[n - 1];
  const tokens = payload.text[question.sentence - 1] ?? [];
  const box = element(document, "div", "lh-hinge__box");
  const sentence = element(document, "p", "lh-hinge__shown");
  sentence.setAttribute("data-spaced", String(spacedScript(payload.language)));
  inLanguageRow(sentence, payload.language, tokens.map(token => token.w).join(" "));
  const spaces = spacesBefore([tokens], payload.language)[0] ?? [];
  const nodes = tokens.map((token, t) => {
    const node = element(document, "span", "lh-hinge__tok", token.w);
    if (spaces[t]) node.setAttribute("data-space", "before");
    sentence.append(node);
    return node;
  });
  const wordLine = inLanguage(element(document, "p", "lh-hinge__wordline"), payload.language);
  box.append(element(document, "span", "lh-hinge__label", HINGE_CARD_TEXT.hingeLabel), sentence, wordLine);
  body.append(box);
  const owed = result.kind !== "right";
  const later = owed ? comesBackLater(body, result.word ?? entry?.form ?? "") : null;
  const progress = deps.call("practice-progress", { chatId: props.chatId, problemId: props.problemId }).then(reply => {
    const spans = (reply as { spans?: unknown } | null)?.spans;
    const span = Array.isArray(spans) ? spans[n - 1] as { sentence?: unknown; tokens?: unknown } | undefined : undefined;
    return span?.sentence === question.sentence && Array.isArray(span.tokens) ? span.tokens.filter((i): i is number => Number.isInteger(i) && i >= 0 && i < tokens.length) : [];
  }, () => []);
  const word = result.word ?? entry?.form;
  // A question whose entry names its word by id shows that word's own meaning.
  const ownId = typeof entry?.id === "number" ? entry.id : undefined;
  const none = { words: {} as Meanings, items: {} as Record<string, string> };
  const meanings = word === undefined && ownId === undefined ? Promise.resolve(none)
    : deps.call("word-meanings", { language: payload.language, forms: word === undefined ? [] : [word], ...(ownId === undefined ? {} : { itemIds: [ownId] }) })
      .then(reply => { const r = reply as { words?: unknown; items?: unknown } | null; return { words: (r?.words ?? {}) as Meanings, items: (r?.items ?? {}) as Record<string, string> }; }, () => none);
  const dismissed = owed ? deps.call("practice-results", { chatId: props.chatId, problemId: props.problemId })
    .then(reply => (reply as { answers?: { dismissed?: unknown }[] } | null)?.answers?.some(answer => answer?.dismissed === true) === true, () => false) : Promise.resolve(false);
  void Promise.all([progress, meanings, dismissed]).then(([lit, { words: found, items }, isDismissed]) => {
    if (gone()) return;
    for (const i of lit) nodes[i]!.setAttribute("data-lit", "true");
    const litTokens = lit.map(i => tokens[i]!);
    const shownWord = word ?? joinWords(litTokens.map(token => token.w), payload.language);
    const pronunciation = litTokens.map(token => token.pronunciation?.trim() ?? "").filter(Boolean).join(" ");
    const tokenMeaning = litTokens.length === 1 ? litTokens[0]!.meaning?.trim() : undefined;
    const meaning = (ownId !== undefined ? items[String(ownId)] : undefined) ?? (word !== undefined ? found[word]?.meaning : undefined) ?? (tokenMeaning || entry?.meaning?.trim() || undefined);
    wordLine.textContent = RESULT_LINES.wordLine(shownWord, pronunciation || undefined, meaning);
    if (later && !result.word && !entry?.form) later.textContent = RESULT_LINES.comesBack(shownWord);
    if (later && isDismissed) later.remove();
  });
}

export function hingeRenderer(deps: HingeDeps): PluginSelectedProblemRenderer<HingePayload, HingeSubmission> {
  return {
    id: HINGE_TYPE_ID,
    supportedContractVersions: [1],
    availability: "selected",
    mountSubmissionEditor: (container, props) => mountHingeEditor(container, props, deps),
    mountSubmitted: (container, props) => mountHingeSubmitted(container, props, deps),
  };
}
