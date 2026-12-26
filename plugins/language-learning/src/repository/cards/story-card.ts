/** The story relay card. The story builds on the card as one page: the story so far with the
 * learner's lines marked, the tutor's new line, the cue above the box, "Give me a start" and "I don't know". The start
 * stays out of the page until the press, which makes the turn helped. The submitted card shows the sentence and,
 * once the background check has saved it, the turn's result. */
import type { JsonValue, PluginProblemEditorHandle, PluginSelectedProblemEditorProps, PluginSelectedProblemRenderer, PluginProblemSubmissionState, PluginQuestionEditorKey } from "learnharness-plugin-api";
import { element, idOf } from "../../speech/dom.ts";
import { dontKnowButton, DONT_KNOW_LABEL } from "../../speech/dont-know.ts";
import { combine, mountBadge, type Ui } from "../../speech/views.ts";
import { STORY_TYPE_ID, type StoryLine, type StoryPayload, type StorySubmission } from "../questions/story-relay.ts";
import { type TextSpan } from "../words/word-match.ts";
import type { StoryLineMark } from "../results/story-lines.ts";
import { RESULT_LINES, comesBackLater, mountResult, sameValue, watchResults, type ResultEvents } from "./result-view.ts";
import type { AnswerResult, WordOutcome } from "../results/practice-results.ts";
import { inLanguageRow, ownDirection } from "../page/words-nodes.ts";

/** The card's text. */
const STORY_CARD_TEXT = {
  heading: "The story so far",
  yourLine: "Your sentence",
  cueWord: (cue: string) => `Your sentence must use: ${cue}`,
  cueMeaning: (cue: string) => `Your sentence must use the word for: ${cue}`,
  task: "Continue the story with one sentence of your own.",
  placeholder: "Write the next sentence",
  boxLabel: "Your sentence",
  start: "Give me a start",
  startHint: "Puts the first words of a sentence in the box. This turn is then helped.",
  started: "Start given: this turn is helped.",
  startBadge: "start given",
  /** The legend, and the name of each kind of line for screen readers. */
  legendYours: "Yours",
  legendTutor: "The tutor wrote it",
  tutorLine: "The tutor's sentence",
  missedLine: "Your sentence, missed",
  fixLine: "The tutor's fix",
} as const;

/** A text with the spans in bold, in a node of the given tag. Spans that overlap an earlier one, or fall
 * outside the text, are left out. */
function withBold(document: Document, tag: string, className: string, text: string, bold: readonly TextSpan[]): HTMLElement {
  const node = element(document, tag as "span", className);
  const spans = bold.filter(span => Number.isInteger(span?.start) && Number.isInteger(span?.end) && span.start >= 0 && span.end <= text.length && span.start < span.end)
    .slice().sort((a, b) => a.start - b.start);
  let at = 0;
  for (const span of spans) {
    if (span.start < at) continue;
    if (span.start > at) node.append(text.slice(at, span.start));
    node.append(element(document, "strong", "lh-story__word", text.slice(span.start, span.end)));
    at = span.end;
  }
  if (at < text.length) node.append(text.slice(at));
  return node;
}

/** One line of the story: the learner's (tinted, the turn's word in bold), the tutor's, or a missed sentence struck
 * through and then the tutor's fix. Each carries its name for screen readers. */
function storyLine(document: Document, line: StoryLine, mark?: StoryLineMark, text: StoryText = {}): HTMLElement {
  const by = mark?.by ?? line.by;
  const bold = mark?.bold ?? [];
  const item = element(document, "li", "lh-story__line");
  item.setAttribute("data-by", by);
  const name = (label: string) => element(document, "span", "lh-story__who", label);
  // A line of a right-to-left story runs right to left, even when it starts with a Latin
  // name; a line of any other story keeps its own direction. Each carries the chat's language once the card knows it.
  const said = <T extends HTMLElement>(node: T): T => {
    if (text.rtl) node.setAttribute("dir", "rtl");
    else ownDirection(node);
    if (text.language) node.lang = text.language;
    return node;
  };
  if (typeof mark?.struck === "string") {
    item.setAttribute("data-struck", "true");
    item.append(name(STORY_CARD_TEXT.missedLine), said(withBold(document, "s", "lh-story__struck", mark.struck, bold)), name(STORY_CARD_TEXT.fixLine),
      said(element(document, "span", "lh-story__said", line.text)));
  } else if (by === "learner") item.append(name(STORY_CARD_TEXT.yourLine), said(withBold(document, "span", "lh-story__said", line.text, bold)));
  else item.append(name(STORY_CARD_TEXT.tutorLine), said(element(document, "span", "lh-story__said", line.text)));
  return item;
}

/** How the story's lines are written: whether the story as a whole runs right to left, and the chat's language once
 * the backend has said it. */
type StoryText = { rtl?: boolean; language?: string };

/** The chat's language from the backend, or undefined when it cannot say. */
async function chatLanguage(call: StoryDeps["call"], chatId: string): Promise<string | undefined> {
  const reply = await call?.("chat-language", { chatId });
  const language = (reply as { language?: unknown } | null | undefined)?.language;
  return typeof language === "string" && language !== "" ? language : undefined;
}

/** `call` reaches the plugin's backend, which keeps the press of "Give me a start". */
type StoryDeps = { ui: Ui; call?(operation: string, input?: unknown): Promise<unknown> } & Partial<ResultEvents>;

/** The editor's draft: the box's text, whether the start was shown (never undone once shown), and the press of "I don't know". */
type StoryDraft = { text: string; startShown: boolean; dontKnow?: true };

/** The box's sentence, or "I don't know", each with whether the start was shown. A blank box is empty; a box of
 * spaces is not ready. */
export function storyState(draft: StoryDraft): PluginProblemSubmissionState {
  if (draft.dontKnow) return { status: "ready", value: { status: "answered", dontKnow: true, startShown: draft.startShown } };
  if (draft.text === "") return { status: "empty" };
  return { status: /\S/.test(draft.text) ? "ready" : "unready", value: { status: "answered", text: draft.text, startShown: draft.startShown } };
}

/** "Give me a start": the start goes into the box, before anything already typed, and the turn is helped. */
export function giveStart(draft: StoryDraft, start: string): StoryDraft {
  const typed = draft.text.trim();
  return { ...draft, text: typed ? `${start} ${typed}` : start, startShown: true };
}

/** Adopt the host's value when it carries a sentence or the press; a start once shown stays shown. */
export function readStoryDraft(submission: PluginProblemSubmissionState, current: StoryDraft): StoryDraft {
  if (submission.status === "empty" || !submission.value || typeof submission.value !== "object" || Array.isArray(submission.value)) return current;
  const value = submission.value as Record<string, JsonValue>;
  const startShown = current.startShown || value.startShown === true;
  if (typeof value.text === "string") return { text: value.text, startShown };
  if (value.dontKnow === true) return { text: current.text, startShown, dontKnow: true };
  return current;
}

export function mountStoryEditor(container: HTMLElement, props: PluginSelectedProblemEditorProps<StoryPayload>, deps: Pick<StoryDeps, "call"> = {}): PluginProblemEditorHandle {
  const document = container.ownerDocument;
  const payload = props.input.payload;
  const root = element(document, "div", "lh-listening-editor lh-story");
  container.append(root);
  const release = combine([() => root.remove()]);
  let disposed = false;
  let active = props.active;
  let draft = readStoryDraft(props.submission, { text: "", startShown: false });

  // The story so far, then the tutor's new line. The learner's lines are underlined and named for screen readers.
  // The payload's marks first, then who wrote each line as the chat shows it (story-lines), a missed
  // sentence struck through before the tutor's fix, and the turn's word in bold; the legend only with a line of each kind.
  const heading = element(document, "h3", "lh-story__heading", STORY_CARD_TEXT.heading);
  heading.id = idOf("lh-story-heading", props.problemId);
  const legend = element(document, "p", "lh-story__legend");
  for (const [by, text] of [["learner", STORY_CARD_TEXT.legendYours], ["tutor", STORY_CARD_TEXT.legendTutor]] as const) {
    const key = element(document, "span", "lh-story__key");
    key.setAttribute("data-by", by);
    const swatch = element(document, "span", "lh-story__swatch");
    swatch.setAttribute("aria-hidden", "true");
    key.append(swatch, text);
    legend.append(key);
  }
  const list = element(document, "ol", "lh-story__text");
  list.setAttribute("aria-labelledby", heading.id);
  const story = payload.story ?? [];
  const storyText: StoryText = {};
  let shownMarks: readonly StoryLineMark[] | undefined;
  const renderStory = (marks?: readonly StoryLineMark[]) => {
    shownMarks = marks;
    // The lines follow the story's own direction, the list's, line by line too.
    inLanguageRow(list, undefined, [...story.map(line => line.text), payload.line].join(" "));
    storyText.rtl = list.getAttribute("dir") === "rtl";
    const items = [...story.map((line, i) => storyLine(document, line, marks?.[i], storyText)), storyLine(document, { by: "tutor", text: payload.line }, undefined, storyText)];
    list.replaceChildren(...items);
    const kinds = new Set(items.map(item => item.getAttribute("data-by")));
    legend.hidden = !(kinds.has("learner") && kinds.has("tutor"));
  };
  renderStory();
  root.append(heading, legend, list);
  if (story.length) void deps.call?.("story-lines", { chatId: props.chatId, problemId: props.problemId })?.then(reply => {
    const lines = (reply as { lines?: unknown } | null)?.lines;
    if (disposed || !Array.isArray(lines) || lines.length !== story.length) return;
    if (!lines.every(mark => mark && (mark.by === "tutor" || mark.by === "learner") && Array.isArray(mark.bold) && (mark.struck === undefined || typeof mark.struck === "string"))) return;
    renderStory(lines as StoryLineMark[]);
  }, () => {});

  root.append(element(document, "p", "lh-story__task", STORY_CARD_TEXT.task));
  const cue = element(document, "p", "lh-story__cue");
  const [before] = (payload.form === "own_sentence" ? STORY_CARD_TEXT.cueWord : STORY_CARD_TEXT.cueMeaning)("\u0000").split("\u0000");
  const chip = ownDirection(element(document, "span", "lh-story__chip", payload.cue));
  cue.append(before!, chip);
  root.append(cue);
  // Once the backend says the chat's language, the lines carry it, and so does the cue when it
  // is the word itself (own_sentence); a write_cued cue is a meaning, in the language the tutor explains in.
  void chatLanguage(deps.call, props.chatId).then(language => {
    if (disposed || language === undefined) return;
    storyText.language = language;
    renderStory(shownMarks);
    if (payload.form === "own_sentence") chip.lang = language;
  }, () => {});

  const textarea = document.createElement("textarea");
  textarea.className = "lh-listening-recall lh-story__box";
  textarea.rows = 2;
  textarea.placeholder = STORY_CARD_TEXT.placeholder;
  textarea.setAttribute("aria-label", STORY_CARD_TEXT.boxLabel);
  ownDirection(textarea);
  textarea.addEventListener("input", () => { if (active && !draft.dontKnow) { draft = { ...draft, text: textarea.value }; publish(); } });
  root.append(textarea);
  const started = element(document, "p", "lh-story__helped", STORY_CARD_TEXT.started);
  started.setAttribute("role", "status");
  root.append(started);

  // "I don't know", a toggle that locks the box while pressed; "Give me a start", once.
  const dontKnow = dontKnowButton(document, () => {
    if (!active) return;
    draft = draft.dontKnow ? { text: draft.text, startShown: draft.startShown } : { ...draft, dontKnow: true };
    apply();
    publish();
  });
  const start = element(document, "button", "lh-listening-button lh-story__start", STORY_CARD_TEXT.start);
  start.type = "button";
  const hint = element(document, "p", "lh-listening-editor__hint lh-story__hint", STORY_CARD_TEXT.startHint);
  hint.id = idOf("lh-story-start", props.problemId);
  start.setAttribute("aria-describedby", hint.id);
  start.addEventListener("click", () => {
    if (!active || draft.startShown || draft.dontKnow) return;
    draft = giveStart(draft, payload.start);
    // The backend keeps the press, so a reload that loses this draft still saves the turn as helped.
    void deps.call?.("story-start", { problemId: props.problemId })?.catch(() => {});
    apply();
    publish();
    textarea.focus();
  });
  const actions = element(document, "div", "lh-typed-actions lh-story__actions");
  actions.append(dontKnow.button, start);
  root.append(actions, hint);

  const publish = () => {
    if (disposed || props.signal.aborted) return;
    props.onChange(storyState(draft));
  };
  const apply = () => {
    if (!draft.dontKnow && textarea.value !== draft.text) textarea.value = draft.text;
    textarea.disabled = !active || !!draft.dontKnow;
    dontKnow.set(!!draft.dontKnow, !active);
    start.disabled = !active || draft.startShown || !!draft.dontKnow;
    started.hidden = !draft.startShown;
  };
  apply();
  // A start the backend saw stays given after a reload.
  void deps.call?.("story-start-shown", { problemId: props.problemId })?.then(result => {
    if (disposed || (result as { startShown?: unknown } | null)?.startShown !== true || draft.startShown) return;
    draft = giveStart(draft, payload.start);
    apply();
    publish();
  }, () => {});

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    props.signal.removeEventListener("abort", dispose);
    release();
  };
  if (props.signal.aborted) dispose();
  else { props.signal.addEventListener("abort", dispose, { once: true }); publish(); }

  /** The card's stops for Tab, in reading order: the box, "I don't know" and "Give me a start", each while it is open. */
  const stops = (): HTMLElement[] => [textarea, dontKnow.button, start].filter(node => node.isConnected && !node.disabled);
  return {
    update(next) {
      if (disposed) return;
      active = next.active;
      draft = readStoryDraft(next.submission, draft);
      apply();
    },
    focus() {
      if (disposed || !active) return;
      (draft.dontKnow ? dontKnow.button : textarea).focus();
    },
    /** Enter presses the focused button; in the box it goes to the host, which sends a ready sentence (Shift+Enter is a
     * new line). Tab moves to the card's next stop, and past the last one the host's own Tab goes on. */
    handleKeyDown(key: PluginQuestionEditorKey) {
      const focused = document.activeElement as HTMLElement | null;
      if (disposed || !focused || !root.contains(focused)) return "pass";
      if (key === "Enter" && focused.tagName === "BUTTON") { focused.click(); return "handled"; }
      if (key !== "Tab") return "pass";
      const list = stops();
      const next = list[list.indexOf(focused) + 1];
      if (list.indexOf(focused) < 0 || !next) return "pass";
      next.focus();
      return "handled";
    },
    dispose,
  };
}

/** The submitted sentence in quotes, or "I don't know", with the badge "start given" when the start was shown.
 * Below it the turn's result, "Checking…" until the background check has saved it, then the
 * result in the five words, the word with its pronunciation and meaning, and "comes back later" while a retest is owed;
 * "Didn't know" at once after "I don't know"; "Not checked." for a dismissed turn or a checked
 * turn with no row on its word. The card looks once when it mounts and again by watchResults, and ignores a
 * reply older than its latest look. */
export function mountStorySubmitted(container: HTMLElement, props: Parameters<NonNullable<PluginSelectedProblemRenderer<StoryPayload, StorySubmission>["mountSubmitted"]>>[1], deps: StoryDeps): () => void {
  if (props.signal.aborted) return () => {};
  const document = container.ownerDocument;
  const { submission, signal } = props;
  const cleanups: (() => void)[] = [];
  const dispose = combine(cleanups);
  try {
    const body = element(document, "div", "lh-listening-answered");
    container.append(body);
    cleanups.push(() => body.remove());
    const dontKnow = "dontKnow" in submission;
    if (dontKnow) body.append(element(document, "p", "lh-listening-recall-answer lh-typed-dont-know", DONT_KNOW_LABEL));
    else body.append(ownDirection(element(document, "p", "lh-listening-recall-answer", `“${submission.text}”`)));
    if (submission.startShown) cleanups.push(mountBadge(props.headerContainer ?? container, deps.ui, STORY_CARD_TEXT.startBadge, undefined, signal));
    const result = element(document, "div", "lh-story-result");
    body.append(result);
    // The word line carries the chat's language, asked of the backend once the line is shown.
    let language: string | undefined;
    let asked = false;
    let last: AnswerResult | null = null;
    let gone = false;
    const askLanguage = () => {
      if (asked) return;
      asked = true;
      void chatLanguage(deps.call, props.chatId).then(found => {
        if (gone || found === undefined) return;
        language = found;
        render(last);
      }, () => {});
    };
    const render = (answer: AnswerResult | null) => {
      last = answer;
      const word = answer?.state === "checked" ? answer.words[0] : undefined;
      const outcome: WordOutcome = word ? word.result : dontKnow ? "didntKnow" : answer?.state === "not_checked" ? "not_checked" : "checking";
      result.replaceChildren();
      const row = element(document, "p", "lh-story-result__row");
      mountResult(row, outcome);
      if (word && outcome !== "checking" && outcome !== "not_checked") {
        const line = ownDirection(element(document, "span", "lh-story-result__word", RESULT_LINES.wordLine(word.form, word.pronunciation, word.meaning)));
        if (language) line.lang = language;
        else askLanguage();
        row.append(line);
      }
      result.append(row);
      if (word?.owes) comesBackLater(result, word.form);
    };
    render(null);
    cleanups.push(() => { gone = true; });
    const call = deps.call;
    if (call) {
      // A reply older than one already shown is ignored; a look that fails changes nothing.
      let latest = 0, shown = 0;
      let stop: () => void = () => {};
      const look = () => {
        const current = ++latest;
        call("practice-results", { chatId: props.chatId, problemId: props.problemId }).then(reply => {
          if (gone || current < shown) return;
          const answers = (reply as { answers?: unknown } | null)?.answers;
          const answer = Array.isArray(answers) ? (answers as AnswerResult[]).find(a => a && sameValue(a.submission, submission)) : undefined;
          if (!answer || !Array.isArray(answer.words)) return;
          shown = current;
          render(answer);
          // A checked answer, or one of a dismissed turn, does not change again.
          if (answer.state === "checked" || answer.dismissed) stop();
        }, () => {});
      };
      stop = watchResults({ chatId: props.chatId, signal, onNotification: deps.onNotification, onAppEvent: deps.onAppEvent, onResync: deps.onResync }, look);
      cleanups.push(() => stop());
      look();
    }
  } catch (error) { dispose(); throw error; }
  return dispose;
}

export function storyRenderer(deps: StoryDeps): PluginSelectedProblemRenderer<StoryPayload, StorySubmission> {
  return {
    id: STORY_TYPE_ID,
    supportedContractVersions: [1],
    availability: "selected",
    mountSubmissionEditor: (container, props) => mountStoryEditor(container, props, deps),
    mountSubmitted: (container, props) => mountStorySubmitted(container, props, deps),
  };
}
