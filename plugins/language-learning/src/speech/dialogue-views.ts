
import type { MountContext } from "./question-props.ts";
import type { PlayerEnvironment } from "./audio-control.ts";
import { AUDIO_TAG, readDialogueGrading, roleKey, speakerRole, voicedLines, type DialogueAnswer, type DialoguePayload } from "./dialogue-contract.ts";
import type { DisplaySettings } from "./dialogue-editor.ts";
import { element } from "./dom.ts";
import { mountAnswerSection, mountLearnerText, mountSkippedAnswer, mountWhySection, type DisclosureUi, type LearnerAnswerUi } from "./answered-presentation.ts";
import { DIALOGUE_CLIPS, lineStarted, type PlaybackRecord, type PlaybackStore } from "./playback-state.ts";
import { mountGatedAudio, type WhenOpen } from "./practice-audio.ts";
import type { LineRange, LoadedAudio, LoadOptions } from "./player.ts";
import type { LineTimings } from "./engine/provider.ts";
import { audioUnavailableNote, combine, markdown, mountBadge, mountConfidenceRecord, mountListeningOptions, type AnsweredContext, type ChoiceCardUi, type Ui } from "./views.ts";
import { dialogueOptionSeed } from "../option-order.ts";
import { inLanguage, inOwnScript, textDirection } from "../repository/page/words-nodes.ts";

export type DialogueAudioResult = LoadedAudio & { segments: LineTimings };
export type LoadDialogue = (lines: { text: string; voiceId: string }[], language: string, options?: LoadOptions) => Promise<DialogueAudioResult>;
export type LoadCachedDialogue = (lines: Parameters<LoadDialogue>[0], language: string) => Promise<DialogueAudioResult | undefined>;

/** Audio tags such as "[sarcastic]" vs the spoken words, for the transcript. */
export function splitTags(text: string): { text: string; tag: boolean }[] {
  const parts: { text: string; tag: boolean }[] = [];
  let last = 0;
  for (const match of text.matchAll(AUDIO_TAG)) {
    if (match.index > last) parts.push({ text: text.slice(last, match.index), tag: false });
    parts.push({ text: match[0], tag: true });
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last), tag: false });
  return parts;
}

const lineLabels = (payload: DialoguePayload) => payload.lines.map((line, index) => `Line ${index + 1} · ${speakerRole(payload, line)}`);
/** The speaker name of each line's label, with the language when it is in the language's script. */
const lineSpeakerNames = (payload: DialoguePayload) => payload.lines.map(line => {
  const name = speakerRole(payload, line);
  return inOwnScript(name, payload.language) ? { name, lang: payload.language } : { name };
});

/** Loads the dialogue's audio. Line ranges are read from the clip the player plays, so a load
 * the player discarded never changes them, and a new take brings its own timings. */
function dialogueLoader(payload: DialoguePayload, load: LoadDialogue) {
  return {
    load: (options?: LoadOptions) => load(voicedLines(payload), payload.language, options),
    range: (line: number, clip: LoadedAudio): LineRange | undefined => clip.segments?.[line - 1] ?? undefined,
  };
}

/** Single-line replay is offered after the first full playback, and stays offered when a new
 * take resets the gate, like the questions. */
export function lineReplayOffered(record: PlaybackRecord): boolean {
  return record.listenedOnce;
}

/** Each line's speaker as a place in payload.speakers (which picks the colour), matched like
 * voicedLines; undefined when the role matches no speaker. */
export function lineSpeakers(payload: DialoguePayload): (number | undefined)[] {
  const places = new Map(payload.speakers.map((speaker, index) => [roleKey(speaker.role), index]));
  return payload.lines.map(line => places.get(roleKey(line.speaker)));
}

/** "Speakers: Friend · Waiter". With "Show who's speaking" on, each name gets a thin
 * underline in its colour and sound bars that move while that speaker talks. Visual only:
 * no live region, so nothing talks over the audio. */
function speakersRow(container: HTMLElement, payload: DialoguePayload) {
  const document = container.ownerDocument;
  const row = element(document, "p", "lh-listening-dialogue-speakers");
  container.append(row);
  let items: HTMLElement[] = [];
  return {
    render(marked: boolean) {
      items = [];
      row.replaceChildren(element(document, "span", "lh-listening-dialogue-speakers__label", "Speakers: "));
      row.dataset.marked = String(marked);
      if (!marked) { row.append(payload.speakers.map(speaker => speaker.role.trim()).join(" · ")); return; }
      payload.speakers.forEach((speaker, index) => {
        const item = element(document, "span", "lh-listening-speaker");
        item.dataset.speaker = String(index);
        const bars = element(document, "span", "lh-listening-speaker__bars");
        bars.setAttribute("aria-hidden", "true");
        bars.append(document.createElement("i"), document.createElement("i"), document.createElement("i"));
        const name = element(document, "span", "lh-listening-speaker__name", speaker.role.trim());
        if (inOwnScript(speaker.role, payload.language)) name.lang = payload.language;
        item.append(bars, name);
        row.append(item);
        items.push(item);
      });
    },
    /** The talking speaker (a place in speakers), or none. */
    mark(speaker: number | undefined) {
      for (const [index, item] of items.entries()) {
        if (index === speaker) { item.dataset.speaking = "true"; item.setAttribute("aria-current", "true"); }
        else { delete item.dataset.speaking; item.removeAttribute("aria-current"); }
      }
    },
  };
}

/** Both views keep the same speaker row and marks just before the player. */
function dialogueTransport(container: HTMLElement, payload: DialoguePayload, display?: DisplaySettings) {
  const card = element(container.ownerDocument, "div", "lh-listening-dialogue");
  container.append(card);
  const speakers = speakersRow(card, payload);
  const lineSpeaker = lineSpeakers(payload);
  let line: number | undefined, paused = false, shown: boolean | undefined;
  const apply = () => {
    const marked = display?.showSpeaker() ?? false;
    if (marked !== shown) { shown = marked; card.dataset.showSpeaker = String(marked); speakers.render(marked); }
    card.dataset.paused = String(paused);
    speakers.mark(line === undefined ? undefined : lineSpeaker[line - 1]);
  };
  apply();
  const unsubscribe = display?.subscribe(apply);
  return {
    card,
    speaking: { speakers: lineSpeaker, changed(next: number | undefined, isPaused: boolean) { line = next; paused = isPaused; apply(); } },
    dispose() { unsubscribe?.(); card.remove(); },
  };
}

/** Pending dialogue: scene, speaker roles, gated audio and (after one full playback) line replay.
 * Never renders the lines: they are the post-answer transcript. "Show who's speaking" marks
 * the talking speaker and the playing line row, and follows the setting live. */
export function mountDialogueQuestion(container: HTMLElement, props: MountContext<DialoguePayload>, deps: { ui: Ui; load: LoadDialogue; store: PlaybackStore; display: DisplaySettings; environment?: PlayerEnvironment; whenOpen?: WhenOpen }): () => void {
  if (props.signal.aborted) return () => {};
  const { questionId, signal } = props;
  const payload = props.input.payload;
  const audio = dialogueLoader(payload, deps.load);
  const cleanups: (() => void)[] = [];
  const dispose = combine(cleanups);
  try {
    cleanups.push(markdown(container, deps.ui, "lh-listening-prompt", props.input.question, signal));
    const { card, speaking, dispose: disposeTransport } = dialogueTransport(container, payload, deps.display);
    cleanups.push(disposeTransport);
    cleanups.push(mountGatedAudio(card, {
      load: audio.load, subject: "dialogue", id: questionId, chatId: props.chatId, store: deps.store, kind: DIALOGUE_CLIPS,
      ...(deps.environment ? { environment: deps.environment } : {}), ...(deps.whenOpen ? { whenOpen: deps.whenOpen } : {}),
      lockedText: "Submit unlocks after you listen to the whole dialogue once.",
      lines: {
        labels: lineLabels(payload),
        speakers: lineSpeakerNames(payload),
        available: () => lineReplayOffered(deps.store.get(questionId)),
        range: audio.range,
        onLineStarted: (line, rate) => deps.store.update(questionId, record => lineStarted(record, line, rate)),
        speaking,
      },
    }, "pending", signal));
  } catch (error) { dispose(); throw error; }
  return dispose;
}

function transcriptLine(document: Document, role: string, text: string, language: string, rtl = false): HTMLElement {
  const row = element(document, "p", "lh-listening-dialogue-line");
  // A line of a right-to-left dialogue runs right to left, its role first.
  if (rtl) row.setAttribute("dir", "rtl");
  // A role in the language's own script carries the language; it keeps the line's direction.
  const roleLabel = element(document, "span", "lh-listening-dialogue-line__role", `${role}: `);
  if (inOwnScript(role, language)) roleLabel.lang = language;
  row.append(roleLabel);
  const words = element(document, "span", "lh-listening-dialogue-line__text lh-prose");
  inLanguage(words, language);
  for (const part of splitTags(text)) words.append(part.tag ? element(document, "span", "lh-listening-tag", part.text) : document.createTextNode(part.text));
  row.append(words);
  return row;
}

/** Answered dialogue: the shared speaker row and replay, results per question, then the transcript. */
export function mountDialogueAnswered(container: HTMLElement, props: AnsweredContext<DialoguePayload, DialogueAnswer>, deps: { ui: ChoiceCardUi & DisclosureUi & LearnerAnswerUi; load: LoadDialogue; loadCached?: LoadCachedDialogue; store: PlaybackStore; display?: DisplaySettings; environment?: PlayerEnvironment }): () => void {
  if (props.signal.aborted) return () => {};
  deps.store.forgetClip(props.questionId);
  const document = container.ownerDocument;
  const payload = props.input.payload;
  const { answer, signal } = props;
  const header = props.headerContainer ?? container;
  const grading = props.grading && "result" in props.grading ? readDialogueGrading(props.grading.result) : { questions: [] };
  const cleanups: (() => void)[] = [];
  const dispose = combine(cleanups);
  try {
    if (answer.status === "audio_unavailable") cleanups.push(mountBadge(header, deps.ui, "audio unavailable", undefined, signal));
    else {
      const checked = grading.questions.filter(question => question.correct !== undefined);
      if (checked.length > 0) {
        const right = checked.filter(question => question.correct).length;
        cleanups.push(mountBadge(header, deps.ui, `${right} of ${checked.length} correct`, right === checked.length ? "var(--lh-success)" : undefined, signal));
      }
    }
    cleanups.push(markdown(container, deps.ui, "lh-listening-prompt", props.input.question, signal));
    const { card, speaking, dispose: disposeTransport } = dialogueTransport(container, payload, deps.display);
    cleanups.push(disposeTransport);
    const audio = dialogueLoader(payload, deps.load);
    cleanups.push(mountGatedAudio(card, {
      load: audio.load, subject: "dialogue", id: props.questionId, chatId: props.chatId, store: deps.store, ...(deps.environment ? { environment: deps.environment } : {}),
      ...(deps.loadCached ? { loadCached: () => deps.loadCached!(voicedLines(payload), payload.language) } : {}),
      lines: { labels: lineLabels(payload), speakers: lineSpeakerNames(payload), available: () => true, range: audio.range, speaking },
    }, "replay", signal));
    const body = element(document, "div", "lh-listening-answered");
    container.append(body);
    cleanups.push(() => body.remove());

    if (answer.status === "audio_unavailable") {
      body.append(audioUnavailableNote(document));
    } else {
      const list = element(document, "ol", "lh-listening-dialogue-questions");
      body.append(list);
      payload.questions.forEach((question, index) => {
        const item = element(document, "li", "lh-listening-dialogue-question");
        item.append(element(document, "p", "lh-listening-dialogue-question__prompt lh-prose", question.prompt));
        const given = answer.answers[index];
        if (question.format === "choice") {
          const result = grading.questions.find(result => result.index === index + 1);
          cleanups.push(mountListeningOptions(item, deps.ui, question.prompt, question.options, question.correctAnswer, given && "choice" in given ? given.choice : undefined, dialogueOptionSeed(props.questionId, index), payload.language, signal, result));
          if (given && "choice" in given) cleanups.push(mountConfidenceRecord(item, deps.ui, given.confidence, `Confidence for question ${index + 1}`, signal));
          cleanups.push(mountWhySection(item, deps.ui, question.explanation, signal));
        } else {
          if (given && "text" in given) cleanups.push(mountLearnerText(item, deps.ui, given.text, signal, payload.language));
          else if (given && "dontKnow" in given) cleanups.push(mountSkippedAnswer(item));
          cleanups.push(mountAnswerSection(item, deps.ui, "Answer", [{ markdown: question.correctAnswer, dir: "auto" }], signal));
        }
        list.append(item);
      });
    }

    const transcript = element(document, "div", "lh-listening-transcript");
    transcript.append(element(document, "div", "lh-listening-transcript__label", "Transcript"));
    const rtl = textDirection(payload.lines.map(line => line.text).join(" ")) === "rtl";
    for (const line of payload.lines) transcript.append(transcriptLine(document, speakerRole(payload, line), line.text, payload.language, rtl));
    body.append(transcript);
  } catch (error) { dispose(); throw error; }
  return dispose;
}
