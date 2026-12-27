/** Who wrote each line of a story turn, read from the chat, and what the card marks in it.
 * Read-only: it reads the chat and the repository's keys for each turn's word, and saves nothing. */
import type { Store, AskedQuestion } from "../store/store.ts";
import { posedProblems, type LhMessage } from "../extraction/transcript.ts";
import { STORY_TYPE_ID, sameSentence, storyAnswer, type StoryPayload } from "../questions/story-relay.ts";
import { formRunSpans, formSpans, itemOf, namedForm, wordKeys, wordRunSpans, wordSpans, wordsProblem, type TextSpan } from "../words/word-match.ts";
import { declaredIds } from "../extraction/pipeline.ts";
import { spacedScript, squash } from "../words/normalize.ts";

/** One line of a turn's story: who wrote it as the chat shows, the learner's sentence a tutor's fix replaced,
 * and where the turn's word stands, in `struck` when there is one and in the line otherwise (never in a tutor's
 * own line). */
export type StoryLineMark = { by: "tutor" | "learner"; struck?: string; bold: TextSpan[] };

/** Where the turn's word stands, by its keys and by the form the turn names in appears_as, in
 * order and without overlaps. Also by the form the background check quoted from the
 * learner's sentence (`quoted`). A line that carries its words (a script written without spaces) is read by whole
 * words; the learner's own text without words is read by characters there, and by the quoted form only when there is
 * one. */
function bolded(text: string, keys: readonly string[], form: string | null, language: string, quoted: string | null, words?: unknown): TextSpan[] {
  const forms = [form, quoted].filter((value): value is string => value !== null);
  const listed = !spacedScript(language) && wordsProblem(text, words) === null ? words as string[] : null;
  const found = listed
    ? [...wordRunSpans(text, listed, keys, language), ...forms.flatMap(named => formRunSpans(text, listed, named, language))]
    : !spacedScript(language) && quoted !== null ? formSpans(text, quoted, language)
    : [...wordSpans(text, keys, language), ...forms.flatMap(named => formSpans(text, named, language))];
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  return found.filter((span, i) => !found.slice(0, i).some(other => other.start < span.end && span.start < other.end));
}

/** The id of the learner's first answer message to a turn, or null. */
function answerMessage(messages: readonly LhMessage[], problemId: string): string | null {
  for (const m of messages) {
    if (m.role !== "custom" || m.customType !== "plugin-problem-submission") continue;
    const envelope = m.details as { problemId?: unknown; typeId?: unknown } | null;
    if (envelope?.problemId === problemId && envelope.typeId === STORY_TYPE_ID) return typeof m.id === "string" ? m.id : null;
  }
  return null;
}

/** Per line of the problem's `payload.story`, in order. The payload of turn k is turn k−1's story, its line and, when
 * turn k−1 had an answer, the one line added for it; so line i is turn j's line when turn j's story had i lines, and
 * the line added for turn j when it had i − 1 and line i − 1 is turn j's line. A line the chat cannot place keeps the
 * payload's mark and has no bold. Nothing for a problem that is not a story turn of this chat. */
export function storyLines(store: Store, input: { problemId: string; language: string; messages: readonly LhMessage[]; chatId?: string }): { lines: StoryLineMark[] } {
  const { problemId, language, messages, chatId } = input;
  /** The form the background check quoted from a turn's answer on the turn's word, read by the
   * answer's message id; null before the check, or with no chat to read. */
  const quotedForm = (turnId: string, question: AskedQuestion, entry: object): string | null => {
    const messageId = chatId === undefined ? null : answerMessage(messages, turnId);
    if (messageId === null) return null;
    const ids = declaredIds(store, language, [entry], chatId, question).ids;
    const row = store.observationsFor(chatId!, messageId).find(r => ids.has(r.item_id) && r.outcome !== null && typeof r.used_form === "string" && r.used_form.trim() !== "");
    return row ? row.used_form!.trim() : null;
  };
  const posed = [...posedProblems(messages)].filter(([, problem]) => problem.type.typeId === STORY_TYPE_ID);
  const at = posed.findIndex(([id]) => id === problemId);
  if (at < 0) return { lines: [] };
  const story = (posed[at]![1].payload as StoryPayload).story;
  // The earlier turns of this story, latest first, back to the turn that began it.
  const earlier: { problemId: string; question: AskedQuestion; payload: StoryPayload }[] = [];
  for (let j = at - 1; j >= 0; j--) {
    const payload = posed[j]![1].payload as StoryPayload;
    earlier.push({ problemId: posed[j]![0], question: posed[j]![1].question, payload });
    if (payload.story.length === 0) break;
  }
  const lines = story.map((line, i): StoryLineMark => {
    const text = line.text;
    if (earlier.some(turn => turn.payload.story.length === i && squash(turn.payload.line) === squash(text))) return { by: "tutor", bold: [] };
    const turn = earlier.find(turn => turn.payload.story.length === i - 1 && squash(turn.payload.line) === squash(story[i - 1]!.text));
    const answer = turn ? storyAnswer(messages, turn.problemId) : null;
    if (!turn || !answer) return { by: line.by, bold: [] };
    if (!("text" in answer)) return { by: "tutor", bold: [] };
    const entry = turn.payload.target[0] ?? {};
    const keys = wordKeys(store, language, entry, itemOf(store, language, entry, chatId, turn.question));
    const form = namedForm(entry);
    const quoted = quotedForm(turn.problemId, turn.question, entry);
    if (sameSentence(text, answer.text, language)) return { by: "learner", bold: bolded(text, keys, form, language, quoted, line.words) };
    return { by: "tutor", struck: answer.text, bold: bolded(answer.text, keys, form, language, quoted) };
  });
  return { lines };
}
