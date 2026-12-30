/** The hinge reading card. The text stays on screen, with its pronunciation hidden until the
 * toggle; each word is a button that shows its meaning (the repository's for a saved word, the tutor's for any other).
 * Below it, the first open question with its options and "I don't know". The card asks the backend which questions the
 * chat has answered when it mounts and each time it turns active again, so a reload or a new turn shows the next open
 * question (taps live in the open card and go out with each answer). The submitted card shows the result as its badge, the
 * question with its options, the question's word in its sentence, and the text, folded and read-only, at the bottom. */
import type { JsonValue, PluginProblemEditorHandle, PluginSelectedProblemEditorProps, PluginSelectedProblemRenderer, PluginProblemSubmissionState } from "learnharness-plugin-api";
import { element, idOf, newDomId } from "../../speech/dom.ts";
import { choiceEntries, mountSingleChoice, type OptionUi } from "../../speech/editor.ts";
import { hingeOptionSeed } from "../../option-order.ts";
import { combine, mountOptionRecord, type ChoiceCardUi } from "../../speech/views.ts";
import { mountContextDisclosure, type ContextDisclosureUi } from "../../speech/answered-presentation.ts";
import { spacedScript } from "../words/normalize.ts";
import { RESULT_LINES, comesBackLater, mountResultBadge, type ResultEvents } from "./result-view.ts";
import { HINGE_TYPE_ID, isWordToken, type HingePayload, type HingeSubmission, type HingeToken } from "../questions/hinge-reading.ts";
import { joinWords } from "../words/word-match.ts";
import { inLanguage, inLanguageRow, ownDirection } from "../page/words-nodes.ts";
import { editorEntry, editorKeys, type OptionStop } from "../../speech/editor-keys.ts";

/** The card's text. */
export const HINGE_CARD_TEXT = {
  heading: "The text",
  showPronunciation: "Show pronunciation",
  hidePronunciation: "Hide pronunciation",
  hint: "Tap a word to see its meaning. If a question is about that word, a right answer then counts as correct with help.",
  lookup: (word: string, pronunciation: string, meaning: string) => `${word} · ${pronunciation} · ${meaning}`,
  helped: (word: string) => `You looked up ${word}, so a right answer to its question counts as correct with help.`,
  noMeaning: "No meaning was given for this word.",
  questionHeading: (n: number, m: number) => `Question ${n} of ${m}`,
  options: "Answer options",
  /** The screen-reader name of an answered question's lit word. */
  litLabel: (word: string) => `${word}, answered`,
  allAnswered: "Every question is answered. The tutor closes the text.",
  loadFailed: "Could not load your answers so far. Answer the question shown.",
} as const;

/** What the card calls in the plugin's backend, and the host's live events (when to look at results again). */
type HingeDeps = { ui: ChoiceCardUi & OptionUi & ContextDisclosureUi; call(operation: string, input?: unknown): Promise<unknown> } & Partial<ResultEvents>;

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

/** A bracket or quote that opens by its form, or an opening ¿ or ¡. */
const OPENS = /[\p{Ps}\p{Pi}¿¡]/u;
/** What closes a low quote; some of these marks open in other languages. */
const LOW_QUOTES: Record<string, string> = { "„": "“”\"", "‚": "‘’" };

/** One word, or one mark of a punctuation token. `opens`: it belongs to what follows it. `leads`: a dash or … that starts
 * a sentence, which stays with the word after it. */
type Atom = { token: number; text: string; word: boolean; opens: boolean; leads: boolean };

/** A quote that looks the same on both sides, with whether a number stands right before it and a word right after it. */
type EvenQuote = { atom: Atom; afterNumber: boolean; beforeWord: boolean };

/** Whether a sentence has a quote left over that can close an earlier sentence's. A mark between a number and a word
 * (5 " wide) is an inch mark and closes nothing; one at the end of a phrase (I am 5 " .) can. */
const leavesCloser = (quotes: readonly EvenQuote[]): boolean => quotes.length % 2 === 1 && !quotes.some(quote => quote.afterNumber && quote.beforeWord);

/** Reads quotes that look the same on both sides, given one sentence at a time. They pair inside their sentence; one left
 * over opens when a later sentence has one left over to close it. Any other belongs to the word before it, and so does an
 * inch mark, so neither shifts the quotes after it. */
function pairEvenQuotes(sentences: readonly (readonly EvenQuote[])[]): void {
  let open = false;
  sentences.forEach((all, s) => {
    let quotes = all;
    if (open && leavesCloser(all)) { quotes = all.slice(1); open = false; }
    else if (all.every(quote => quote.afterNumber)) return;
    else if (all.length % 2 === 1) {
      const inches = all.find((quote, i) => quote.afterNumber && i % 2 === 0) ?? all.find(quote => quote.afterNumber);
      if (inches) quotes = all.filter(quote => quote !== inches);
    }
    quotes.forEach(({ atom }, i) => {
      if (i % 2 === 1) return;
      if (i + 1 < quotes.length) atom.opens = true;
      else if (sentences.slice(s + 1).some(leavesCloser)) atom.opens = open = true;
    });
  });
}

/** How many complete pairs of `left` then `right` the marks hold. */
function pairCount(marks: readonly string[], left: string, right: string): number {
  let open = false, pairs = 0;
  for (const mark of marks) {
    if (mark === left) open = true;
    else if (mark === right && open) { open = false; pairs++; }
  }
  return pairs;
}

/** Whether the text writes »Hallo« and not «Hola»: it has more complete pairs that way inside its sentences or, when that
 * is even, across them. When that is even too, « opens by its form. */
function writesReversed(sentences: readonly (readonly string[])[], left: string, right: string): boolean {
  const more = (parts: readonly (readonly string[])[]) => parts.reduce((sum, marks) => sum + pairCount(marks, right, left) - pairCount(marks, left, right), 0);
  return (more(sentences) || more([sentences.flat()])) > 0;
}

/** The text's words and marks, sentence by sentence, each mark read as opening or not. */
function readAtoms(text: readonly (readonly HingeToken[])[]): Atom[][] {
  const atoms = text.map(sentence => sentence.flatMap((token, t): Atom[] => {
    const word = isWordToken(token);
    return (word ? [token.w] : [...token.w]).map(part => ({ token: t, text: part, word, opens: false, leads: false }));
  }));
  const marks = atoms.map(sentence => sentence.filter(atom => !atom.word).map(atom => atom.text));
  const has = (mark: string) => marks.some(sentence => sentence.includes(mark));
  // A text with only » or only ” uses it on both sides (Swedish).
  const reversed = (["«»", "‹›"] as const).filter(([left, right]) => writesReversed(marks, left!, right!)).join("");
  const even = ["\"", ...(has("“") || has("„") ? [] : ["”"]), ...(has("«") ? [] : ["»"]), ...(has("‹") ? [] : ["›"])];
  const evenQuotes = new Map(even.map(mark => [mark, atoms.map((): EvenQuote[] => [])]));
  let low: string | null = null;
  atoms.forEach((sentence, s) => sentence.forEach((atom, i) => {
    if (atom.word) return;
    const before = sentence[i - 1];
    atom.leads = /[\p{Pd}…]/u.test(atom.text) && (!before || before.leads);
    if (low && LOW_QUOTES[low]!.includes(atom.text)) { low = null; return; }
    const quotes = evenQuotes.get(atom.text);
    if (quotes) { quotes[s]!.push({ atom, afterNumber: !!before?.word && /\p{N}$/u.test(before.text), beforeWord: !!sentence[i + 1]?.word }); return; }
    if (LOW_QUOTES[atom.text]) low = atom.text;
    atom.opens = OPENS.test(atom.text) !== reversed.includes(atom.text);
  }));
  for (const quotes of evenQuotes.values()) pairEvenQuotes(quotes);
  return atoms;
}

/** A token as shown, or a part of a punctuation token whose marks belong to different words (.« in "Hola.« Mundo").
 * `space`: a space comes before it. `joined`: it stays on the line of what comes before it. `side`: whether a mark stands
 * before its word or after it. */
type TokenPiece = { text: string; space: boolean; joined: boolean; side?: "before" | "after" };

/** Lays out the text's tokens, sentence by sentence. A mark stays with the word it belongs to: an opening quote, bracket, ¿
 * or ¡, or a dash or … that starts a sentence, with the word after it; any other with the word before it. So no two words
 * are ever joined.
 *
 * Nothing takes a space in a script written without spaces (the rule joinWords uses). In other scripts a word takes one, and
 * so does a mark that belongs to the word after it, except at the start of the text and right after an opening mark. */
export function tokenLayout(text: readonly (readonly HingeToken[])[], language: string): TokenPiece[][][] {
  const spaced = spacedScript(language);
  let previous: Atom | null = null;
  return readAtoms(text).map((sentence, s) => {
    const pieces = text[s]!.map((): TokenPiece[] => []);
    sentence.forEach((atom, i) => {
      const forward = atom.word || atom.opens || atom.leads;
      const sameToken = i > 0 && sentence[i - 1]!.token === atom.token;
      const joined = previous !== null && (previous.opens || previous.leads || !forward);
      const space = spaced && previous !== null && forward && !previous.opens && !(previous.leads && sameToken);
      const list = pieces[atom.token]!;
      if (sameToken && joined && !space) list.at(-1)!.text += atom.text;
      else list.push({ text: atom.text, space, joined });
      if (!atom.word) list.at(-1)!.side = atom.opens || atom.leads ? "before" : "after";
      previous = atom;
    });
    return pieces;
  });
}

/** Adds pieces to their line, each joined one in the group of the piece before it; lines break only between groups. */
function tokenGroups(document: Document): (line: HTMLElement, node: HTMLElement, piece: TokenPiece) => void {
  let group: HTMLElement | undefined;
  return (line, node, { space, joined, side }) => {
    if (space) node.setAttribute("data-space", "before");
    if (side) node.setAttribute("data-side", side);
    if (!group || !joined) line.append(group = element(document, "span", "lh-hinge__group"));
    group.append(node);
  };
}

/** Each form's saved words and their meanings, joined when it fits several. */
type Meanings = Record<string, { itemIds: number[]; meaning: string }>;

/** The text card's parts: its pronunciation toggle and the text. In the editor `words` lists the
 * tappable words in order (a lit word leaves it later); `tokenButtons` finds a word token's button by sentence (from 1)
 * and token index, so a lit word can take its place; `places` gives each button's sentence (from 1) and token index. */
function hingeText(document: Document, payload: HingePayload, problemId: string, readOnly = false) {
  const head = element(document, "div", "lh-hinge__head");
  const text = element(document, "div", "lh-hinge__text lh-prose");
  // Several answers to one reading can be mounted alongside its editor.
  text.id = readOnly ? newDomId("lh-hinge-submitted-text") : idOf("lh-hinge-text", problemId);
  text.setAttribute("role", "group");
  if (readOnly) text.setAttribute("aria-label", HINGE_CARD_TEXT.heading);
  else {
    const heading = element(document, "h3", "lh-hinge__heading", HINGE_CARD_TEXT.heading);
    heading.id = idOf("lh-hinge-heading", problemId);
    text.setAttribute("aria-labelledby", heading.id);
    head.append(heading);
  }
  const toggle = element(document, "button", "lh-listening-button lh-hinge__toggle", HINGE_CARD_TEXT.showPronunciation);
  toggle.type = "button";
  head.append(toggle);
  text.setAttribute("data-pronunciation", "hidden");
  text.setAttribute("data-spaced", String(spacedScript(payload.language)));
  // The text's language, and the direction of its words, so an Arabic text runs right to left.
  inLanguageRow(text, payload.language, payload.text.flat().map(token => token.w).join(" "));
  toggle.setAttribute("aria-controls", text.id);
  // Purely presentation, in the editor and in the transcript. Only the editor's word buttons record taps.
  toggle.addEventListener("click", () => {
    const show = text.getAttribute("data-pronunciation") === "hidden";
    toggle.textContent = show ? HINGE_CARD_TEXT.hidePronunciation : HINGE_CARD_TEXT.showPronunciation;
    text.setAttribute("data-pronunciation", show ? "shown" : "hidden");
  });
  const words: { button: HTMLButtonElement; token: HingeToken }[] = [];
  const tokenButtons = new Map<string, { button: HTMLButtonElement; token: HingeToken }>();
  const places = new Map<HTMLButtonElement, { sentence: number; token: number }>();
  const layout = tokenLayout(payload.text, payload.language);
  const add = tokenGroups(document);
  for (const [s, sentence] of payload.text.entries()) {
    const line = element(document, "span", "lh-hinge__sentence");
    sentence.forEach((token, t) => {
      const pieces = layout[s]![t]!;
      if (!isWordToken(token)) { for (const piece of pieces) add(line, element(document, "span", "lh-hinge__punct", piece.text), piece); return; }
      const button = readOnly ? null : element(document, "button", "lh-hinge__word");
      const word = button ?? element(document, "span", "lh-hinge__word");
      word.append(element(document, "span", "lh-hinge__pron", token.pronunciation ?? " "), element(document, "span", "lh-hinge__w", token.w));
      if (button) {
        button.type = "button";
        button.dataset.word = token.w;
        button.setAttribute("aria-label", token.w);
        button.setAttribute("tabindex", words.length === 0 ? "0" : "-1");
        const entry = { button, token };
        words.push(entry);
        tokenButtons.set(`${s + 1}:${t}`, entry);
        places.set(button, { sentence: s + 1, token: t });
      }
      add(line, word, pieces[0]!);
    });
    text.append(line);
  }
  return { head, toggle, text, words, tokenButtons, places };
}

/** practice-progress's answer: the questions the chat has answered, where each question's word sits (null when the
 * answer gives no places), and the words already tapped. */
function readProgress(result: unknown): { list: number[]; where: { sentence: number; tokens: number[] }[] | null; tapped: string[] } {
  const reply = result as { answered?: unknown; spans?: unknown; tapped?: unknown } | null;
  const tapped = Array.isArray(reply?.tapped) ? reply.tapped.filter((w): w is string => typeof w === "string") : [];
  const list = Array.isArray(reply?.answered) ? reply.answered.map(Number).filter(n => Number.isInteger(n)) : [];
  const where = Array.isArray(reply?.spans) ? (reply.spans as { sentence?: unknown; tokens?: unknown }[]).map(span => ({
    sentence: typeof span?.sentence === "number" ? span.sentence : 0,
    tokens: Array.isArray(span?.tokens) ? span.tokens.filter((t): t is number => Number.isInteger(t)) : [],
  })) : null;
  return { list, where, tapped };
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
  let request = 0;
  /** Where each question's word sits (from practice-progress), and the questions whose word is lit: answered in the
   * chat, or announced by their submitted card on this page. A lit word stays lit until the text closes. */
  let spans: { sentence: number; tokens: number[] }[] | null = null;
  const lit = new Set<number>();

  const { head, toggle, text, words, tokenButtons, places } = hingeText(document, payload, props.problemId);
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
  let choices: ReturnType<typeof mountSingleChoice> | undefined;
  const optionStops: OptionStop[] = [];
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
    const looked = question === null ? word.token.w : spanWord(question);
    draft = { ...draft, tapped: addTap(draft.tapped, looked) };
    // A failed call leaves the tap in the draft, which goes out with the answer; only a reload before that loses it.
    deps.call("hinge-tap", { chatId: props.chatId, problemId: props.problemId, word: looked }).catch(() => {});
    word.button.setAttribute("data-looked", "true");
    const meaning = meanings[word.token.w]?.meaning ?? (word.token.meaning?.trim() ? word.token.meaning : undefined);
    const pronunciation = word.token.pronunciation?.trim();
    const shownLine = meaning === undefined ? HINGE_CARD_TEXT.noMeaning
      : pronunciation ? HINGE_CARD_TEXT.lookup(word.token.w, pronunciation, meaning) : `${word.token.w} · ${meaning}`;
    lookup.replaceChildren(inLanguage(element(document, "span", "lh-hinge__meaning lh-prose", shownLine), payload.language));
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
    choices?.dispose();
    choices = undefined;
    optionStops.length = 0;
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
    const question = payload.questions[open - 1]!;
    const title = HINGE_CARD_TEXT.questionHeading(open, payload.questions.length);
    const qhead = element(document, "h3", "lh-hinge__qhead", title);
    const asked = element(document, "p", "lh-hinge__question lh-prose", question.question);
    const group = document.createElement("div");
    questions.append(qhead, asked, group);
    const entries = choiceEntries(document, question.options, hingeOptionSeed(props.problemId, open), option => option.label, "assign", payload.language);
    choices = mountSingleChoice(group, deps.ui, `${title}: ${HINGE_CARD_TEXT.options}`, entries,
      () => ({ ...(draft.question === open ? draft : {}), disabled: disposed || !active }), choice => {
        draft = { question: open, choice, tapped: draft.tapped };
        apply();
        publish();
      }, props.signal, selected => {
        draft = { question: open, ...(selected ? { dontKnow: true } : {}), tapped: draft.tapped };
        apply();
        publish();
      });
    optionStops.push(choices);
  };

  const apply = () => {
    renderQuestions();
    const open = answered ? currentQuestion(payload, answered) : null;
    // A pick on a question now answered is dropped; the taps stay.
    if (answered && draft.question !== undefined && draft.question !== open) draft = { tapped: draft.tapped };
    choices?.update();
  };

  /** Asks the backend which questions the chat has answered; a newer request wins. */
  const refresh = () => {
    const mine = ++request;
    deps.call("practice-progress", { chatId: props.chatId, problemId: props.problemId }).then(readProgress).then(({ list, where, tapped }) => {
      if (mine !== request) return;
      answered = new Set(list);
      draft = { ...draft, tapped: tapped.reduce(addTap, draft.tapped) };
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
    try { choices?.dispose(); } finally { release(); }
  };
  if (props.signal.aborted) dispose();
  else { props.signal.addEventListener("abort", dispose, { once: true }); publish(); refresh(); }

  const preferred = () => choices?.node ?? words.find(w => w.button.getAttribute("tabindex") === "0")?.button ?? toggle;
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
      editorEntry(root, preferred(), optionStops)?.focus();
    },
    handleKeyDown: editorKeys(root, preferred, optionStops),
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
type HingeResult = { kind: "right" | "helped" | "miss" | "didntKnow"; word?: string; optionOrder?: unknown };
function readHingeResult(processing: unknown, submission: HingeSubmission): HingeResult | null {
  const result = processing && typeof processing === "object" && "result" in processing ? (processing as { result?: unknown }).result : undefined;
  if (!result || typeof result !== "object" || Array.isArray(result)) return null;
  const r = result as Record<string, unknown>;
  if (r.question !== submission.question || typeof r.lookedUp !== "boolean") return null;
  const details = { ...(typeof r.word === "string" && r.word.trim() ? { word: r.word } : {}), optionOrder: r.optionOrder };
  if (r.dontKnow === true) return "dontKnow" in submission ? { kind: "didntKnow", ...details } : null;
  if (typeof r.correct !== "boolean" || !("choice" in submission)) return null;
  return { kind: !r.correct ? "miss" : r.lookedUp ? "helped" : "right", ...details };
}

/** The result from the saved processing as the card's badge; the question and its options in the order the editor showed
 * them, the pick green when right and red when wrong, the right option green; then the question's sentence with its word
 * lit, the word's pronunciation and meaning, and "comes back later" while a retest is owed; the folded, read-only text
 * last. A failed processing shows the pick and "Not checked". */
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
    const { head, text } = hingeText(document, payload, props.problemId, true);
    const passage = element(document, "div", "lh-hinge__card");
    passage.append(head, text);
    const result = question ? readHingeResult(props.processing, submission) : null;
    const choice = "choice" in submission ? submission.choice.trim() : null;
    const right = question ? question.options.find(option => option.label.trim() === question.correctAnswer.trim()) : undefined;
    if (question) {
      body.append(element(document, "h3", "lh-hinge__qhead", HINGE_CARD_TEXT.questionHeading(n, payload.questions.length)),
        element(document, "p", "lh-hinge__question lh-prose", question.question));
      const slot = element(document, "div", "lh-hinge__options");
      body.append(slot);
      const entries = choiceEntries(document, question.options, hingeOptionSeed(props.problemId, n), option => option.label, { result }, payload.language);
      const rows = entries.map(({ row, value }) => ({
        ...row, selected: value.trim() === choice, ...(result ? { correct: value === right?.label } : {}),
      }));
      cleanups.push(mountOptionRecord(slot, deps.ui, HINGE_CARD_TEXT.options, rows, signal));
    }
    const badge = mountResultBadge(props.headerContainer ?? container, deps.ui, signal);
    cleanups.push(badge.dispose);
    badge.show(result ? result.kind : "not_checked");
    if (question && result) {
      announceAnswered(props.problemId, n);
      mountHingeWord(body, props, deps, result, () => signal.aborted);
    }
    cleanups.push(mountContextDisclosure(body, deps.ui, HINGE_CARD_TEXT.heading, passage, signal));
  } catch (error) { dispose(); throw error; }
  return dispose;
}

/** The question's sentence with its word lit (where the backend says it sits), the word's pronunciation from its tokens
 * and its meaning (the repository's for a saved word, else the tutor's), and "comes back later" while a retest is owed. */
function mountHingeWord(body: HTMLElement, props: Parameters<NonNullable<PluginSelectedProblemRenderer<HingePayload, HingeSubmission>["mountSubmitted"]>>[1], deps: HingeDeps,
  result: HingeResult, gone: () => boolean): void {
  const document = body.ownerDocument;
  const payload = props.input.payload;
  const n = props.submission.question;
  const question = payload.questions[n - 1]!;
  const entry = payload.target[n - 1];
  const tokens = payload.text[question.sentence - 1] ?? [];
  const sentence = element(document, "p", "lh-hinge__shown lh-prose");
  sentence.setAttribute("data-spaced", String(spacedScript(payload.language)));
  inLanguageRow(sentence, payload.language, tokens.map(token => token.w).join(" "));
  // Read in the whole text, where a quote may open sentences earlier; here the sentence starts the line.
  const layout = tokenLayout(payload.text, payload.language)[question.sentence - 1] ?? [];
  const add = tokenGroups(document);
  const nodes = tokens.map((_, t) => {
    const node = element(document, "span", "lh-hinge__tok");
    layout[t]!.forEach((piece, p) => {
      const part = p === 0 ? node : element(document, "span", "lh-hinge__tok");
      part.textContent = piece.text;
      add(sentence, part, t + p === 0 ? { ...piece, space: false, joined: false } : piece);
    });
    return node;
  });
  const wordLine = inLanguage(element(document, "p", "lh-hinge__wordline lh-prose"), payload.language);
  body.append(sentence, wordLine);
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
  void Promise.all([progress, meanings]).then(([lit, { words: found, items }]) => {
    if (gone()) return;
    for (const i of lit) nodes[i]!.setAttribute("data-lit", "true");
    const litTokens = lit.map(i => tokens[i]!);
    const shownWord = word ?? joinWords(litTokens.map(token => token.w), payload.language);
    const pronunciation = litTokens.map(token => token.pronunciation?.trim() ?? "").filter(Boolean).join(" ");
    const tokenMeaning = litTokens.length === 1 ? litTokens[0]!.meaning?.trim() : undefined;
    const meaning = (ownId !== undefined ? items[String(ownId)] : undefined) ?? (word !== undefined ? found[word]?.meaning : undefined) ?? (tokenMeaning || entry?.meaning?.trim() || undefined);
    wordLine.textContent = RESULT_LINES.wordLine(shownWord, pronunciation || undefined, meaning);
    if (later && !result.word && !entry?.form) later.textContent = RESULT_LINES.comesBack(shownWord);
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
