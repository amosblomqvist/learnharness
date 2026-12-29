/** Render saved chat messages into evidence lines and batch them. Plugins can't import host helpers at runtime, so
 * the host's rendering is repeated here. */
import type { ChatRecord, PluginRecordBatch } from "learnharness-plugin-api";
import { hasContent } from "../words/normalize.ts";
import { optionKey, QUESTION_TYPE_ID, type ListeningOption } from "../../speech/contract.ts";
import { DIALOGUE_TYPE_ID } from "../../speech/dialogue-contract.ts";
import { DRILL_TYPE_ID, FORM_TESTS, type DrillForm } from "../questions/drill.ts";
import { HINGE_TYPE_ID } from "../questions/hinge-reading.ts";
import { KIND_TASKS, TYPED_TYPE_ID, isDontKnow, typedKind } from "../questions/typed-task.ts";
import { CHOICE_TYPE_ID } from "../questions/lesson-choice.ts";
import { baseTypeId, isPredictTypeId } from "../questions/variants.ts";
import { SUMMARY_TOOL } from "../questions/lesson-summary.ts";
import { SCENE_TYPE_ID, type LastAnswer } from "../questions/correction-scene.ts";
import type { QuestionType } from "../store/records.ts";
import type { AskedQuestion } from "../store/store.ts";
import { practiceClose, problemSnapshot, type PracticeClose, type ProblemSnapshot } from "../questions/practice-records.ts";
import { DONT_KNOW_MARKER, practiceType, slowPlaybackUsed, type CodeAnswer, type CodeObservation, type JudgedEntry, type PracticeType } from "../questions/practice-types.ts";

export type LhMessage = ChatRecord["messages"][number];

export const QUESTION_TOOLS = new Set(["quiz", "probe", "ask_user_question", "explain", "recall"]);
/** The host tools that carry the plugin's `target` field in language sessions. */
const FIELD_TOOLS = new Set(["quiz", "probe", "explain", "recall", "problem"]);
const DUE_ITEMS = "due_items";
const SEND_TO_USER = "send_to_user";

export interface RenderedMessage {
  id: string;
  timestamp: number;
  lines: string[];
  /** Text a quote may be taken from. Empty for teacher-only messages. */
  evidenceText: string;
  /** A teacher message: no evidence and at least one TEACHER or VERDICT line. A batch may end after it. */
  teacher: boolean;
  /** Carries the end of a practice question. */
  verdict: boolean;
  /** Set on the messages after a practice problem's pose, up to and including its end: the index of the posing
   * message. A batch that starts among them reads from the pose, as context. */
  problemFrom?: number;
  /** This message ends the open practice question. */
  problemEnds?: true;
  /** The question this message answers or belongs to. */
  question?: AskedQuestion;
  /** The raw `target` of each posed host question or problem, and the `payload.target` of each posed plugin question, in this message. */
  declared: { callId: string; entries: unknown }[];
  /** The item ids a successful due_items call handed out. */
  handedOut: number[];
  /** A learner message inside an open drill after the drill's first answer. The code saves its observations as
   * helped, whatever the extractor says. */
  afterFirstAnswer?: true;
  /** A chat message inside an open drill before its first submission: the `payload.target` of that drill. It
   * spends no attempt, and the code never saves it as an unaided right answer on one of those items. */
  beforeFirstSubmission?: { target: unknown };
  /** A chat message inside an open practice problem after the first answer of some of its keys, while others are
   * still open: the declared entries of the answered keys. The code saves its observations on those words as helped,
   * whatever the extractor says (`beforeFirstSubmission` then holds the open keys' words). Once every key has its first
   * answer the message is marked `afterFirstAnswer` instead, as a drill's is. */
  afterFirstFor?: { target: unknown };
  /** The answer was given after slow playback. The code saves its observations as hinted where the extractor
   * says none. */
  slowPlayback?: true;
  /** On a drill submission or a typed task's answer, what the code sets on the declared items' observations:
   * the modality and task the form or kind tests, the form itself, the question type, and the items it declared.
   * `modality` is null on a typed recall task and a hear_type drill: the extractor decides whether the learner typed the
   * language (wrote) or a meaning (read on a recall task, heard on a hear_type drill). A Listening or dialogue
   * answer is labelled here too, so the code, not the model, sets its form. */
  test?: { modality: string | null; task: string; form: string; type: QuestionType; target: unknown };
  /** Observations the code writes on this submission, each with the form and question type of the key it judges.
   * The pipeline saves each where the extractor gave none on that word from this message. */
  codeObservations?: (CodeObservation & { form: string | null; type: QuestionType })[];
  /** The answer the code decided for the judged word (a hinge answer): its row takes it whatever
   * the extractor says. `entry` is the judged word's declared entry. */
  codeAnswer?: CodeAnswer & { entry: CodeObservation["entry"] };
  /** A submission only the code may score, with no result of its check (its card says "Not checked."): no score is saved
   * on the judged word. */
  unchecked?: true;
  /** An answer to a lesson question that holds a press of "I don't know", on any part of it: the question's declared
   * target. */
  pressed?: { target?: unknown };
  /** A lesson question answered "I don't know", on every part of a dialogue: the question's declared target. */
  abstained?: { target?: unknown };
  /** An answer holding picked options, which the tutor wrote: the quotable texts the learner wrote beside them, and
   * the declared target of the question. */
  pick?: { own: string[]; target?: unknown };
  /** This submission rebuilds a hidden passage: the extractor may list its judged words as said another
   * way, and a right answer on a judged word must hold the word in the rebuild. */
  rebuild?: true;
  /** The reply in a correction scene. The code saves its observations with this help, whatever the extractor
   * says: after_correction in the unnatural moment, primed in the unknown-word moment. */
  sceneHelp?: "after_correction" | "primed";
  tokens: number;
}

/** A posed practice problem, by problem id: its type's descriptor and its payload as the descriptor read it. */
type PosedProblem = { type: PracticeType; payload: unknown; question: AskedQuestion };

/** The ids and forms in a declared `target`. Tolerates bad shapes from edited records. */
export function parseDeclared(entries: unknown): { ids: number[]; forms: string[]; newForms: string[] } {
  const ids: number[] = [], forms: string[] = [], newForms: string[] = [];
  if (!Array.isArray(entries)) return { ids, forms, newForms };
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const { id, form, new: isNew } = entry as { id?: unknown; form?: unknown; new?: unknown };
    if (typeof id === "number" && Number.isInteger(id)) ids.push(id);
    else if (typeof form === "string" && hasContent(form)) {
      forms.push(form.trim());
      // A form marked "new" stays in `forms` too.
      if (isNew === true) newForms.push(form.trim());
    }
  }
  return { ids, forms, newForms };
}

type Block = { type?: string; text?: unknown; id?: unknown; name?: unknown; arguments?: unknown };

/** "[label](lh-citation://…)" → "label". */
export function stripCitations(text: string): string {
  return text.replace(/\[([^\]]*)\]\(lh-citation:\/\/[^)]*\)/g, "$1");
}

function oneLine(text: string): string { return stripCitations(text).trim(); }

function textOf(content: unknown): string[] {
  if (typeof content === "string") return content.trim() ? [content] : [];
  if (!Array.isArray(content)) return [];
  return (content as Block[]).filter(b => b?.type === "text" && typeof b.text === "string" && b.text.trim()).map(b => b.text as string);
}

function failedSends(messages: readonly LhMessage[]): Set<string> {
  const failed = new Set<string>();
  for (const m of messages) {
    if (m.role === "toolResult" && m.toolName === SEND_TO_USER && m.isError) failed.add(m.toolCallId);
    else if (m.role === "assistant" && (m.stopReason === "error" || m.stopReason === "aborted"))
      for (const b of m.content as Block[]) if (b.type === "toolCall" && b.name === SEND_TO_USER && typeof b.id === "string") failed.add(b.id);
  }
  return failed;
}

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;

/** A rough token count: a Chinese, Japanese or Korean character counts as one token, other text as four characters per token. */
export function tokensOf(lines: string[]): number {
  const text = lines.join("\n");
  const cjk = text.match(CJK)?.length ?? 0;
  return cjk + Math.ceil((text.length - cjk) / 4);
}

/** A tool call's saved result, as the readers of a chat need it, with the practice pose the host saved on it. */
export type ToolResult = { isError: boolean; details: unknown; pose?: ProblemSnapshot };

/** The results of each tutor message's calls, by tool call id. A result belongs to the nearest call before it with its
 * id, so a saved chat that repeats an id keeps each call's own result. */
function toolResults(messages: readonly LhMessage[]): Map<LhMessage, ReadonlyMap<string, ToolResult>> {
  const waiting = new Map<string, ToolResult>();
  const results = new Map<LhMessage, ReadonlyMap<string, ToolResult>>();
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role === "toolResult") waiting.set(m.toolCallId, { isError: !!m.isError, details: m.details, pose: problemSnapshot(m) });
    if (m.role !== "assistant") continue;
    const own = new Map<string, ToolResult>();
    for (const b of m.content as Block[]) {
      const id = String(b.id), result = b.type === "toolCall" ? waiting.get(id) : undefined;
      if (result) own.set(id, result);
      if (result) waiting.delete(id);
    }
    results.set(m, own);
  }
  return results;
}

/** What renderMessage needs to know about other messages: failed sends and each call's tool result. */
interface RenderContext {
  failed: ReadonlySet<string>;
  results: ReadonlyMap<LhMessage, ReadonlyMap<string, ToolResult>>;
  /** Posed plugin questions by tool call id (from the assistant message's lhQuestions). */
  pluginQuestions: ReadonlyMap<LhMessage, { question: PluginQuestion; messageId: string }>;
  /** Posed practice problems by problem id (from their acknowledgments). */
  problems: ReadonlyMap<string, PosedProblem>;
  /** By submission message id: the submissions to the same problem saved before it, in chat order. */
  earlier: ReadonlyMap<string, readonly unknown[]>;
}

type PluginQuestion = { questionId: string; label?: unknown; input: { question?: unknown; payload?: unknown } };

/** A posed plugin question at content index `index`, or null for attempts and unreadable metadata. */
function pluginQuestionAt(m: LhMessage, index: number): PluginQuestion | null {
  const entry = (m as { lhQuestions?: Record<string, unknown> }).lhQuestions?.[String(index)] as Partial<PluginQuestion> | undefined;
  return entry && typeof entry.questionId === "string" && entry.input && typeof entry.input === "object" ? entry as PluginQuestion : null;
}

/** The learner's own text inside a plugin answer or submission: the string itself, or its string values. */
function learnerText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(learnerText).filter(Boolean).join("\n");
  if (value && typeof value === "object") return Object.values(value).map(learnerText).filter(Boolean).join("\n");
  return "";
}

/** Confidence by option question: "answer" for a listening question, the question's number in a dialogue. */
function pickedConfidence(typeId: unknown, answer: unknown): Record<string, number> | null {
  if (typeId !== QUESTION_TYPE_ID && typeId !== DIALOGUE_TYPE_ID) return null;
  const record = answer as { confidence?: unknown; answers?: unknown } | null;
  const parts: [string, unknown][] = typeId === QUESTION_TYPE_ID ? [["answer", record?.confidence]]
    : Array.isArray(record?.answers) ? record.answers.map((part, i) => [String(i + 1), (part as { confidence?: unknown } | null)?.confidence]) : [];
  const saved = parts.filter((entry): entry is [string, number] => typeof entry[1] === "number");
  return saved.length ? Object.fromEntries(saved) : null;
}

/** A Listening answer as the learner saw it. A picked option is its label, found through the posed payload the way
 * the question resolves it (value, else label); typed text is as written. The status and playback data are not the
 * learner's words, so they are left out. Null for any other plugin's answer. */
function listeningParts(typeId: unknown, payload: unknown, answer: unknown): AnswerPart[] | null {
  if (typeId !== QUESTION_TYPE_ID && typeId !== DIALOGUE_TYPE_ID) return null;
  const record = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});
  const one = (options: unknown, part: unknown): AnswerPart => {
    const { choice, text, dontKnow } = record(part);
    // "I don't know" on a typed answer reads as the marker the extractor records as dont_know.
    if (dontKnow === true) return { text: DONT_KNOW_MARKER };
    if (typeof text === "string") return { text };
    if (typeof choice !== "string") return { text: "" };
    const picked = Array.isArray(options) ? (options as ListeningOption[]).find(option => typeof option?.label === "string" && optionKey(option) === choice.trim()) : undefined;
    return { text: picked ? picked.label : choice, picked: true };
  };
  const posed = record(payload), given = record(answer);
  if (given.status !== "answered") return [];
  if (typeId === QUESTION_TYPE_ID) return [one(posed.options, given)];
  const questions = Array.isArray(posed.questions) ? posed.questions : [];
  return (Array.isArray(given.answers) ? given.answers : []).map((part, i) => one(record(questions[i]).options, part)).filter(part => part.text);
}

/** The heard form a Listening or dialogue question tests, from its format: choice is hear_pick, recall
 * is hear_type. A dialogue whose questions are all of one format takes that form; a mixed one, or one with no
 * readable questions, takes none. */
function heardForm(typeId: unknown, payload: unknown): "hear_pick" | "hear_type" | null {
  const posed = (payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {}) as { format?: unknown; questions?: unknown };
  const formats = typeId === QUESTION_TYPE_ID ? [posed.format]
    : typeId === DIALOGUE_TYPE_ID && Array.isArray(posed.questions) ? posed.questions.map(q => (q && typeof q === "object" ? (q as { format?: unknown }).format : undefined))
    : [];
  if (formats.length === 0) return null;
  if (formats.every(f => f === "choice")) return "hear_pick";
  if (formats.every(f => f === "recall")) return "hear_type";
  return null;
}

/** The parts of the host's saved answer (QuestionAnswerData) that are read here. */
type NativeAnswer = { kind?: unknown; dismissed?: unknown; dontKnow?: unknown; answers?: unknown; text?: unknown; other?: unknown;
  thinking?: unknown; note?: unknown; readingThinking?: unknown; correct?: unknown; confidence?: unknown };
/** The parts of the host's saved answer to a plugin question that are read here. */
type PluginAnswer = { kind?: unknown; questionId?: unknown; typeId?: unknown; dismissed?: unknown; answer?: unknown; thinking?: unknown;
  readingThinking?: unknown; grading?: { result?: unknown } };

const VERDICT_FIELDS = ["outcome", "verdict", "rung", "missClass"] as const;

/** The details of a learner's submission to a plugin problem. */
type SubmissionEnvelope = { kind?: unknown; problemId?: unknown; typeId?: unknown; submission?: unknown; thinking?: unknown; processing?: { result?: unknown } };
/** One exchange of a side question. */
type SideUpdate = { role?: unknown; text?: unknown };

type UserMessage = Extract<LhMessage, { role: "user" }>;
type TutorMessage = Extract<LhMessage, { role: "assistant" }>;
type ToolResultMessage = Extract<LhMessage, { role: "toolResult" }>;
type CustomMessage = Extract<LhMessage, { role: "custom" }>;
type ToolCall = Block & { name: string };

/** One text of an answer, and whether it is a picked option's. */
type AnswerPart = { text: string; picked?: true };

/** What one message renders to, filled in by the renderer of its shape. */
class Rendering {
  readonly lines: string[] = [];
  /** The quotable texts, in order. */
  readonly evidence: string[] = [];
  readonly declared: RenderedMessage["declared"] = [];
  readonly handedOut: number[] = [];
  test: RenderedMessage["test"];
  question: AskedQuestion | undefined;
  sceneHelp: RenderedMessage["sceneHelp"];
  codeObservations: RenderedMessage["codeObservations"];
  codeAnswer: RenderedMessage["codeAnswer"];
  unchecked = false;
  abstained: RenderedMessage["abstained"];
  pressed: RenderedMessage["pressed"];
  /** The quotable texts the learner wrote: every one but a picked option. */
  private readonly own: string[] = [];
  private picked = false;
  /** The declared target of the question this message answers. */
  target: unknown;
  rebuild = false;
  verdict = false;
  slowPlayback = false;

  constructor(private readonly m: LhMessage) {}

  /** The learner's answer: a line the extractor may quote. `parts` says which of it is the text of a picked option. */
  learner(label: string, text: string, suffix = "", parts: readonly AnswerPart[] = [{ text }]): void {
    const t = oneLine(text);
    if (!hasContent(t)) return;
    this.lines.push(`${label} [${this.m.id}]${suffix} ${t}`);
    this.evidence.push(t);
    for (const part of parts) {
      if (part.picked) this.picked = true;
      else this.own.push(oneLine(part.text));
    }
  }

  /** A picked option's text, which the tutor wrote. */
  option(label: string, text: string, suffix = ""): void {
    this.learner(label, text, suffix, [{ text, picked: true }]);
  }

  /** The learner's words shown as context only: never quotable. */
  context(label: string, text: string): void {
    const t = oneLine(text);
    if (hasContent(t)) this.lines.push(`${label} [${this.m.id}] ${t}`);
  }

  /** The result a plugin's processing or grading saved, when there is one. */
  processing(saved: { result?: unknown } | undefined, typeId?: unknown): void {
    if (saved && "result" in saved) this.lines.push(`PROCESSING [${this.m.id}] ${JSON.stringify(evidenceResult(typeId, saved.result))}`);
  }

  done(): RenderedMessage {
    const { m, lines, evidence, verdict } = this;
    const teacher = evidence.length === 0 && (verdict || lines.some(l => l.startsWith("TEACHER ")));
    return { id: m.id, timestamp: m.timestamp, lines, evidenceText: evidence.join("\n"), teacher, verdict, declared: this.declared, handedOut: this.handedOut,
      ...(this.test ? { test: this.test } : {}), ...(this.question === undefined ? {} : { question: this.question }), ...(this.sceneHelp ? { sceneHelp: this.sceneHelp } : {}), ...(this.codeObservations ? { codeObservations: this.codeObservations } : {}),
      ...(this.codeAnswer ? { codeAnswer: this.codeAnswer } : {}), ...(this.unchecked ? { unchecked: true as const } : {}), ...(this.picked ? { pick: { own: this.own, target: this.target } } : {}), ...(this.pressed ? { pressed: this.pressed } : {}), ...(this.abstained ? { abstained: this.abstained } : {}), ...(this.rebuild ? { rebuild: true as const } : {}), ...(this.slowPlayback ? { slowPlayback: true as const } : {}),
      tokens: tokensOf(lines) };
  }
}

/** Display observations belong in the tutor's saved tool result, not in the extractor's evidence. */
function evidenceResult(typeId: unknown, result: unknown): unknown {
  if (!result || typeof result !== "object" || Array.isArray(result)) return result;
  const record = result as Record<string, unknown>;
  if ((typeId === QUESTION_TYPE_ID && record.format === "choice") ||
    (typeId === DRILL_TYPE_ID && (record.form === "read_pick" || record.form === "hear_pick")) || typeId === HINGE_TYPE_ID) {
    return withoutOptionLetters(record);
  }
  if (typeId !== DIALOGUE_TYPE_ID || !Array.isArray(record.questions)) return result;
  return { ...record, questions: record.questions.map(question =>
    question && typeof question === "object" && !Array.isArray(question) && question.format === "choice" ? withoutOptionLetters(question) : question) };
}

function withoutOptionLetters(record: Record<string, unknown>): Record<string, unknown> {
  if (!("optionOrder" in record || "letter" in record)) return record;
  const evidence = { ...record };
  delete evidence.optionOrder;
  delete evidence.letter;
  return evidence;
}

/** Render one message by its shape. Pass the context from renderAll so conclude and plugin-posed problems can see their results. */
function renderMessage(m: LhMessage, context: RenderContext): RenderedMessage {
  const out = new Rendering(m);
  if (m.role === "user") renderLearnerMessage(m, out);
  else if (m.role === "assistant") renderTutorMessage(m, out, context);
  else if (m.role === "toolResult") renderToolResult(m, out, context);
  else if (m.role === "custom") {
    const dismissal = practiceClose(m);
    if (dismissal) renderVerdict(m.id, dismissal, out);
    else if (m.customType === "practice-thinking") renderPracticeThinking(m, out);
    else if (m.customType === "plugin-problem-submission") renderSubmission(m, out, context);
    else if (m.customType === "side-question") renderSideQuestion(m, out);
  }
  return out.done();
}

function renderLearnerMessage(m: UserMessage, out: Rendering): void {
  for (const t of textOf(m.content)) out.learner("LEARNER", t);
}

/** A tutor's message: its text and each tool call, in order. */
function renderTutorMessage(m: TutorMessage, out: Rendering, context: RenderContext): void {
  for (const [index, b] of (m.content as Block[]).entries()) {
    if (b.type === "text" && typeof b.text === "string" && b.text.trim()) out.lines.push(`TEACHER [${m.id}] ${oneLine(b.text)}`);
    else if (b.type === "toolCall" && typeof b.name === "string") renderToolCall(m, index, b as ToolCall, out, context);
  }
}

/** One tool call of a tutor's message, by what it calls. */
function renderToolCall(m: TutorMessage, index: number, b: ToolCall, out: Rendering, { failed, results: all }: RenderContext): void {
  const results = all.get(m)!;
  if (b.name === SEND_TO_USER) return renderSend(m, b, out, failed);
  if (QUESTION_TOOLS.has(b.name) || b.name === "problem") return renderHostQuestion(b, out, results);
  // The lesson summary card is the tutor's account, never evidence: the extractor sees nothing of it.
  if (b.name === SUMMARY_TOOL) return;
  const question = pluginQuestionAt(m, index);
  if (question) return renderPluginQuestion(b, question, out);
  // Any other call counts only once its result came back without an error.
  const result = results.get(String(b.id));
  if (!result || result.isError) return;
  renderProblemPose(b, result, out);
}

/** A message the tutor sent with send_to_user; a failed send was never shown. */
function renderSend(m: TutorMessage, b: ToolCall, out: Rendering, failed: ReadonlySet<string>): void {
  const message = (b.arguments as { message?: unknown } | undefined)?.message;
  if (typeof message === "string" && message.trim() && !failed.has(String(b.id))) out.lines.push(`TEACHER [${m.id}] ${oneLine(message)}`);
}

/** A host question or problem, as posed, with its `target`. */
function renderHostQuestion(b: ToolCall, out: Rendering, results: ReadonlyMap<string, ToolResult>): void {
  // A pose the host refused renders nothing, so its declaration never counts. One with no result yet still renders.
  if (results.get(String(b.id))?.isError) return;
  out.lines.push(b.name === "problem" ? `PROBLEM [${String(b.id)}] ${JSON.stringify(b.arguments ?? {})}` : `QUESTION [${String(b.id)}] (${b.name}) ${JSON.stringify(b.arguments ?? {})}`);
  const args = b.arguments as { target?: unknown } | undefined;
  if (FIELD_TOOLS.has(b.name) && args && typeof args === "object" && "target" in args) out.declared.push({ callId: String(b.id), entries: args.target });
}

/** A plugin question, as posed, with its `payload.target` (the Listening questions among them). */
function renderPluginQuestion(b: ToolCall, q: PluginQuestion & { typeId?: unknown }, out: Rendering): void {
  // A prediction is marked, as a host quiz's arguments mark it.
  const role = isPredictTypeId(q.typeId) ? { type: "predict" } : {};
  out.lines.push(`QUESTION [${String(b.id)}] (${String(q.label ?? "plugin question")}) ${JSON.stringify({ ...role, question: q.input.question, payload: q.input.payload })}`);
  const payload = q.input.payload;
  if (payload && typeof payload === "object" && !Array.isArray(payload) && "target" in payload) out.declared.push({ callId: String(b.id), entries: (payload as { target?: unknown }).target });
}

/** How a practice question ended: the tutor's accepted conclusion, or the learner's dismissal (outcome "dismissed"). */
function renderVerdict(id: string, close: PracticeClose, out: Rendering): void {
  out.lines.push(`VERDICT [${id}] ${JSON.stringify(Object.fromEntries(VERDICT_FIELDS.filter(k => close[k] !== undefined).map(k => [k, close[k]])))}`);
  out.verdict = true;
}

/** A plugin problem the host accepted, as it saved it on the pose's result. A practice problem declares its items as its type
 * says (a drill in payload.target), like a plugin question. */
function renderProblemPose(b: ToolCall, result: ToolResult, out: Rendering): void {
  const snapshot = result.pose;
  const input = snapshot?.input;
  if (input) out.lines.push(`PROBLEM [${String(b.id)}] ${JSON.stringify({ statement: input.statement, payload: input.payload })}`);
  const type = practiceType(snapshot?.typeId);
  const entries = type ? type.declared(input?.payload) : undefined;
  if (entries !== undefined) out.declared.push({ callId: String(b.id), entries });
}

/** A tool's result: the items a due_items call handed out, and the learner's answer to a host or plugin question. */
function renderToolResult(m: ToolResultMessage, out: Rendering, { pluginQuestions }: RenderContext): void {
  const close = practiceClose(m);
  if (close) return renderVerdict(m.toolCallId, close, out);
  if (m.toolName === DUE_ITEMS && !m.isError) {
    const items = (m.details as { items?: unknown } | null)?.items;
    if (Array.isArray(items)) for (const item of items as { id?: unknown }[]) if (typeof item?.id === "number") out.handedOut.push(item.id);
  }
  if (m.isError) return;
  if (QUESTION_TOOLS.has(m.toolName)) {
    // A dismissed question: the learner skipped it and said nothing, so there is no evidence (like a cancelled plugin question).
    if ((m.details as NativeAnswer | null)?.dismissed !== true) renderHostAnswer(m, out);
    return;
  }
  const asked = pluginQuestions.get(m), question = asked?.question;
  const answer = m.details as PluginAnswer | null;
  if (question && answer?.kind === "plugin-question" && answer.questionId === question.questionId) {
    out.question = { messageId: asked.messageId, question: m.toolCallId };
    renderPluginAnswer(m, answer, question, out);
  }
}

/** The learner's answer to a host question. The saved content is the host's compact JSON, which escapes the learner's
 * text and mixes in the grading, so the learner's parts are read from details. A result with no saved answer renders nothing. */
function renderHostAnswer(m: ToolResultMessage, out: Rendering): void {
  const native = m.details as NativeAnswer | null;
  if (!native || typeof native !== "object" || typeof native.kind !== "string") return;
  const to = ` to [${m.toolCallId}]`;
  if (native.dontKnow === true) { out.learner("ANSWER", DONT_KNOW_MARKER, to); out.abstained = {}; }
  if (Array.isArray(native.answers)) for (const picked of native.answers as { label?: unknown }[]) if (typeof picked?.label === "string") out.option("ANSWER", picked.label, to);
  if (typeof native.text === "string") out.learner("ANSWER", native.text, to);
  if (typeof native.other === "string") out.learner("ANSWER", native.other, to);
  const thinking = native.thinking ?? native.note; // The host may save the thinking as `note`.
  if (typeof thinking === "string") out.learner("LEARNER-THINKING", thinking);
  if (typeof native.readingThinking === "string") out.learner("LEARNER-THINKING", native.readingThinking);
  const result: Record<string, unknown> = {};
  if (typeof native.correct === "boolean" && native.dontKnow !== true) result.correct = native.correct;
  if (typeof native.confidence === "number") result.confidence = native.confidence;
  if (Object.keys(result).length) out.lines.push(`RESULT [${m.id}] ${JSON.stringify(result)}`);
}

/** The learner's answer to a plugin question. The saved content mixes in the plugin's grading, so the learner's parts
 * are read from details. */
function renderPluginAnswer(m: ToolResultMessage, answer: PluginAnswer, question: PluginQuestion, out: Rendering): void {
  const payload = question.input.payload;
  const typeId = baseTypeId(answer.typeId);
  if (typeId === CHOICE_TYPE_ID) return renderChoiceAnswer(m, answer, payload, out);
  const listening = listeningParts(typeId, payload, answer.answer);
  const status = (answer.answer as { status?: unknown } | null)?.status;
  // A typed task's or a scene's "I don't know" press reads as the marker the extractor records as dont_know.
  const typed = (typeId === TYPED_TYPE_ID || typeId === SCENE_TYPE_ID) && isDontKnow(answer.answer) ? DONT_KNOW_MARKER : null;
  const text = listening?.map(part => part.text).join("\n") ?? typed ?? learnerText(answer.answer);
  out.learner("ANSWER", text, ` to [${m.toolCallId}]`, listening ?? [{ text }]);
  const parts = (answer.answer as { answers?: unknown } | null)?.answers;
  if (typed !== null || (listening !== null && status === "answered" && (isDontKnow(answer.answer) || (Array.isArray(parts) && parts.length > 0 && parts.every(isDontKnow))))) out.abstained = {};
  labelPluginAnswer(typeId, payload, listening !== null && status === "answered", out);
  // A Listening answer whose audio was unavailable is no evidence at all, its thinking included: nothing was heard.
  const unavailable = listening !== null && status === "audio_unavailable";
  if (!unavailable) {
    if (typeof answer.thinking === "string") out.learner("LEARNER-THINKING", answer.thinking);
    if (typeof answer.readingThinking === "string") out.learner("LEARNER-THINKING", answer.readingThinking);
    // The learner's Confidence on picked answers, one number per option question, as a quiz answer's RESULT carries it.
    const confidence = pickedConfidence(typeId, answer.answer);
    if (confidence) out.lines.push(`RESULT [${m.id}] ${JSON.stringify({ confidence })}`);
  }
  out.processing(answer.grading, typeId);
  // Slow listening saved by another window is in the grading, which read it when the answer was accepted.
  if (listening !== null && !unavailable && (slowPlaybackUsed(answer.answer) || slowPlaybackUsed(answer.grading?.result))) out.slowPlayback = true;
}

/** The answer to a multiple-choice question, rendered as a host quiz answer is: each picked label, then whether it
 * was right and how sure the learner was. */
function renderChoiceAnswer(m: ToolResultMessage, answer: PluginAnswer, payload: unknown, out: Rendering): void {
  const given = (answer.answer ?? {}) as { choices?: unknown; confidence?: unknown; dontKnow?: unknown };
  const options = (payload as { options?: unknown } | null)?.options;
  const to = ` to [${m.toolCallId}]`;
  if (given.dontKnow === true) { out.learner("ANSWER", DONT_KNOW_MARKER, to); out.abstained = {}; }
  if (Array.isArray(given.choices)) for (const choice of given.choices) {
    const picked = Array.isArray(options) ? (options as ListeningOption[]).find(option => typeof option?.label === "string" && optionKey(option) === choice) : undefined;
    if (picked) out.option("ANSWER", picked.label, to);
  }
  if (typeof answer.thinking === "string") out.learner("LEARNER-THINKING", answer.thinking);
  if (typeof answer.readingThinking === "string") out.learner("LEARNER-THINKING", answer.readingThinking);
  const graded = answer.grading?.result as { correct?: unknown } | undefined;
  const result: Record<string, unknown> = {};
  if (typeof graded?.correct === "boolean") result.correct = graded.correct;
  if (typeof given.confidence === "number") result.confidence = given.confidence;
  if (Object.keys(result).length) out.lines.push(`RESULT [${m.id}] ${JSON.stringify(result)}`);
}

/** What the code sets on a plugin answer's observations, so the extractor never judges it.
 * - A typed task's task follows its kind. A construction is written; a recall answer may be the language (wrote) or a
 *   meaning (read): the extractor decides that.
 * - The reply in a scene is a typed sentence, form construction, written with help set by its moment. The scene itself,
 *   the learner's quoted line included, is a QUESTION line: context only.
 * - A heard answer the learner gave is labelled by its format, like a hear drill. Nothing was heard when the audio was
 *   unavailable, so such an answer carries no label. */
function labelPluginAnswer(typeId: unknown, payload: unknown, heardAnswer: boolean, out: Rendering): void {
  const kind = typeId === TYPED_TYPE_ID ? typedKind(payload) : null;
  if (kind) out.test = { modality: kind === "construction" ? "wrote" : null, task: KIND_TASKS[kind], form: kind, type: "lesson", target: (payload as { target?: unknown }).target };
  if (typeId === SCENE_TYPE_ID) {
    const scene = (payload ?? {}) as { moment?: unknown; target?: unknown };
    out.test = { modality: "wrote", task: KIND_TASKS.construction, form: "construction", type: "lesson", target: scene.target };
    out.sceneHelp = scene.moment === "unknown_word" ? "primed" : "after_correction";
  }
  const heard = heardAnswer ? heardForm(typeId, payload) : null;
  if (heard) out.test = { modality: heard === "hear_type" ? null : FORM_TESTS[heard].modality, task: FORM_TESTS[heard].task, form: heard, type: "lesson", target: (payload as { target?: unknown }).target };
}

/** The learner's thinking on a practice problem. The saved content starts with the host's "Your thinking:" label, so the
 * learner's text is read from details. */
function renderPracticeThinking(m: CustomMessage, out: Rendering): void {
  const text = (m.details as { text?: unknown } | null)?.text;
  out.learner("LEARNER-THINKING", typeof text === "string" ? text : m.content);
}

/** A submission to a plugin problem. The saved content is the whole envelope, processing included, so the learner's
 * parts are read from details: through its type's descriptor for a practice problem of this plugin, as plain values for
 * any other problem, and as the saved content when there is no envelope. */
function renderSubmission(m: CustomMessage, out: Rendering, { problems, earlier }: RenderContext): void {
  const envelope = m.details as SubmissionEnvelope | null;
  const posed = envelope?.kind === "plugin-problem-submission" && typeof envelope.problemId === "string" ? problems.get(envelope.problemId) : undefined;
  if (posed && envelope && posed.type.typeId === envelope.typeId) renderPracticeSubmission(envelope, posed, earlier.get(m.id) ?? [], out);
  else if (envelope?.kind === "plugin-problem-submission") {
    out.learner("SUBMISSION", learnerText(envelope.submission));
    if (typeof envelope.thinking === "string") out.learner("LEARNER-THINKING", envelope.thinking);
    out.processing(envelope.processing, envelope.typeId);
  } else out.learner("SUBMISSION", m.content);
}

/** A practice problem's submission, read through its type's descriptor. For a drill the picked label or the typed text
 * is the learner's; its status and speeds are not. A submission that judges nothing (no audio, or nothing to rebuild once
 * the text was shown) is no evidence at all, its thinking included; so is one that judges its words with no answer text
 * ("I don't know" on several words). */
function renderPracticeSubmission(envelope: SubmissionEnvelope, { type, payload }: PosedProblem, earlier: readonly unknown[], out: Rendering): void {
  const judged = type.judged(payload, envelope.submission);
  const answer = judged ? type.answerText(payload, envelope.submission) : null;
  if (judged && answer !== null) {
    out.target = judged.target;
    if (type.optionAnswer?.(envelope.submission)) out.option("SUBMISSION", answer);
    else out.learner("SUBMISSION", answer);
    if (typeof envelope.thinking === "string") {
      if (type.thinking === "evidence") out.learner("LEARNER-THINKING", envelope.thinking);
      else out.context("LEARNER-NOTES", envelope.thinking);
    }
  }
  out.processing(envelope.processing, type.typeId);
  if (judged && answer !== null) labelPracticeSubmission(envelope, type, payload, judged, earlier, out);
}

/** What the code sets on a practice submission that is evidence: the modality and task of the form it judges, so the
 * extractor never guesses them (on hear_type the learner types what they heard or its meaning, and the extractor decides
 * which), help, the observations and the answer the code writes, and the rebuild mark. */
function labelPracticeSubmission(envelope: SubmissionEnvelope, type: PracticeType, payload: unknown, judged: JudgedEntry, earlier: readonly unknown[], out: Rendering): void {
  const { modality, task } = FORM_TESTS[judged.form];
  const test = { modality: judged.form === "hear_type" ? null : modality, task, form: judged.form, type: type.questionType(payload), target: judged.target };
  out.test = test;
  const processed = envelope.processing && "result" in envelope.processing ? envelope.processing.result : undefined;
  // Help the type's code sets (a drill's slow playback) is saved as hinted where the extractor says none.
  if (type.codeHelp(payload, envelope.submission, processed)) out.slowPlayback = true;
  const written = type.codeObservations?.(payload, envelope.submission, earlier) ?? [];
  // The code's answer on the judged word, which the pipeline also writes where the extractor gave none.
  const decided = type.codeAnswer?.(payload, envelope.submission, processed) ?? null;
  const entry = decided ? judgedEntry(judged.target) : null;
  if (type.codeGraded && !(decided && entry)) out.unchecked = true;
  if (decided && entry) {
    out.codeAnswer = { ...decided, entry };
    written.push("claim" in decided ? { entry, quote: decided.quote, claim: decided.claim }
      : { entry, quote: decided.quote, usedForm: decided.quote, outcome: decided.outcome, help: decided.help });
  }
  if (written.length) out.codeObservations = written.map(o => ({ ...o, form: judged.form, type: test.type }));
  if (type.rebuild && !type.dontKnow(envelope.submission)) out.rebuild = true;
}

/** A side question's exchange: the learner's questions are evidence, the helper's replies are not. */
function renderSideQuestion(m: CustomMessage, out: Rendering): void {
  const updates = (m.details as { updates?: unknown } | null)?.updates;
  if (Array.isArray(updates)) for (const u of updates as SideUpdate[]) {
    if (!hasContent(u?.text)) continue;
    if (u.role === "user") out.learner("SIDE-LEARNER", u.text);
    else if (u.role === "assistant") out.lines.push(`SIDE-HELPER [${m.id}] ${oneLine(u.text)}`);
  }
}

/** The one declared entry of a judged target, as a code observation names it; null for any other target. */
function judgedEntry(target: unknown): CodeObservation["entry"] | null {
  if (!Array.isArray(target) || target.length !== 1) return null;
  const { id, form, meaning } = (target[0] ?? {}) as { id?: unknown; form?: unknown; meaning?: unknown };
  if (typeof id === "number") return { id };
  return typeof form === "string" ? { form, ...(typeof meaning === "string" ? { meaning } : {}) } : null;
}

/** The practice problems posed in a chat, by problem id, read from their acknowledgments: each with its type's
 * descriptor and its whole payload. A pose its type cannot read is left out. */
export function posedProblems(messages: readonly LhMessage[]): Map<string, PosedProblem> {
  const problems = new Map<string, PosedProblem>();
  for (const m of messages) {
    if (m.role !== "toolResult" || m.isError) continue;
    const snapshot = problemSnapshot(m);
    const type = practiceType(snapshot?.typeId);
    const payload = type?.read(snapshot?.input?.payload) ?? null;
    if (type && payload !== null && typeof snapshot?.problemId === "string") problems.set(snapshot.problemId, { type, payload, question: { messageId: m.id, question: m.toolCallId } });
  }
  return problems;
}

/** By submission message id, the submissions to the same practice problem saved before it, in chat order. */
function earlierSubmissions(messages: readonly LhMessage[]): Map<string, unknown[]> {
  const seen = new Map<string, unknown[]>();
  const earlier = new Map<string, unknown[]>();
  for (const m of messages) {
    if (m.role !== "custom" || m.customType !== "plugin-problem-submission") continue;
    const envelope = m.details as { kind?: unknown; problemId?: unknown; submission?: unknown } | null;
    if (envelope?.kind !== "plugin-problem-submission" || typeof envelope.problemId !== "string") continue;
    const list = seen.get(envelope.problemId) ?? [];
    earlier.set(m.id, [...list]);
    seen.set(envelope.problemId, [...list, envelope.submission]);
  }
  return earlier;
}

/** A batch's saved chat with only the practice questions, answers and endings the host accepted, which it names by their
 * indexes in the chat (practiceProblems). Every other message loses any pose or conclusion stamp, and any other answer or
 * dismissal becomes a message nothing renders. */
export function acceptedTranscript({ context }: Pick<PluginRecordBatch, "context">): LhMessage[] {
  const problems = context.practiceProblems ?? [];
  const poses = new Set(problems.map(p => p.problem.resultMessageIndex));
  const attempts = new Set(problems.flatMap(p => p.attempts.map(a => a.messageIndex)));
  const conclusions = new Set(problems.flatMap(p => (p.end?.kind === "concluded" ? [p.end.close.resultMessageIndex] : [])));
  const dismissals = new Set(problems.flatMap(p => (p.end?.kind === "dismissed" ? [p.end.messageIndex] : [])));
  return context.messages.map((m, i) => {
    const { lhPracticePose, lhPracticeClose, ...rest } = m as LhMessage & { lhPracticePose?: unknown; lhPracticeClose?: unknown };
    const read = { ...rest, ...(poses.has(i) ? { lhPracticePose } : {}), ...(conclusions.has(i) ? { lhPracticeClose } : {}) } as LhMessage;
    if (read.role !== "custom") return read;
    if (read.customType === "plugin-problem-submission" && !attempts.has(i)) return { ...read, customType: "unadmitted-submission" } as unknown as LhMessage;
    if (read.customType === "selected-practice-dismissed" && !dismissals.has(i)) return { ...read, customType: "unadmitted-dismissal" } as unknown as LhMessage;
    return read;
  });
}

export function renderAll(messages: readonly LhMessage[]): RenderedMessage[] {
  const results = toolResults(messages);
  // Each result's plugin question, with the message that asked it: the nearest earlier one with its call id.
  const pluginQuestions = new Map<LhMessage, { question: PluginQuestion; messageId: string }>();
  const latest = new Map<string, { question: PluginQuestion; messageId: string }>();
  for (const m of messages) {
    if (m.role === "assistant") (m.content as Block[]).forEach((b, index) => {
      const question = b.type === "toolCall" ? pluginQuestionAt(m, index) : null;
      if (question && typeof b.id === "string") latest.set(b.id, { question, messageId: m.id });
    });
    const asked = m.role === "toolResult" ? latest.get(m.toolCallId) : undefined;
    if (asked) pluginQuestions.set(m, asked);
  }
  const context: RenderContext = { failed: failedSends(messages), results, pluginQuestions, problems: posedProblems(messages), earlier: earlierSubmissions(messages) };
  const rendered = messages.map(m => renderMessage(m, context));
  markLessonAnswers(messages, rendered);
  markLaterAnswers(messages, rendered, context.problems);
  return rendered;
}

/** Gives each answer to a lesson question what the question declared as its target. "I don't know" is no answer to the
 * word a question tests, whatever stands beside it: on a question with one declared word the code writes that word's
 * dont_know claim, as it does on a practice submission. */
function markLessonAnswers(messages: readonly LhMessage[], rendered: RenderedMessage[]): void {
  const asked = new Map<string, { messageId: string; entries: unknown }>();
  messages.forEach((m, i) => {
    const out = rendered[i]!;
    if (m.role === "assistant") for (const b of m.content as Block[]) if (b.type === "toolCall") asked.delete(String(b.id));
    for (const d of out.declared) asked.set(d.callId, { messageId: m.id, entries: d.entries });
    const pressed = m.role === "toolResult" && out.evidenceText.includes(DONT_KNOW_MARKER);
    const question = m.role === "toolResult" && (out.abstained || out.pick || pressed) ? asked.get(m.toolCallId) : undefined;
    if (!question || m.role !== "toolResult") return;
    out.question ??= { messageId: question.messageId, question: m.toolCallId };
    if (out.pick) out.pick.target = question.entries;
    if (pressed) out.pressed = { target: question.entries };
    if (!out.abstained) return;
    out.abstained = { target: question.entries };
    const entry = judgedEntry(question.entries);
    if (!entry) return;
    out.codeAnswer = { claim: "dont_know", quote: DONT_KNOW_MARKER, entry };
    out.codeObservations = [{ entry, quote: DONT_KNOW_MARKER, claim: "dont_know", form: out.test?.form ?? null, type: out.test?.type ?? "lesson" }];
  });
}

/** The declared entries of `declared` that none of `answered` holds, compared as written. */
function openEntries(declared: unknown, answered: readonly unknown[]): unknown[] {
  if (!Array.isArray(declared)) return [];
  const taken = new Set(answered.flatMap(target => (Array.isArray(target) ? target : [])).map(entry => JSON.stringify(entry)));
  return declared.filter(entry => !taken.has(JSON.stringify(entry)));
}

/** A practice problem is open from its accepted pose until its conclusion or dismissal. Inside it, only the first submission that judges a key is that key's answer that counts; a later submission on
 * the same key is marked. A drill has one key, so after its first answer every later message with evidence, submission
 * or chat, is marked. A chat message before a key's first answer is no answer for that key's words: it is marked with
 * them; one after it is helped on that key's words. */
function markLaterAnswers(messages: readonly LhMessage[], rendered: RenderedMessage[],
  problems: ReadonlyMap<string, PosedProblem>): void {
  let open: { problemId: unknown; question: AskedQuestion; declared: unknown; answered: Map<string, unknown>; all: boolean; from: number } | null = null;
  let tutor = 0;
  messages.forEach((m, i) => {
    if (m.role === "assistant") tutor = i;
    if (open) { rendered[i]!.problemFrom = open.from; rendered[i]!.question = open.question; }
    const close = practiceClose(m);
    if (close) {
      if (open && close.problemId === open.problemId) { rendered[i]!.problemEnds = true; open = null; }
      // Another question's end says nothing about the open one.
      else if (open) { rendered[i]!.lines = []; rendered[i]!.verdict = false; rendered[i]!.teacher = false; }
      return;
    }
    if (m.role === "toolResult") {
      const snapshot = m.isError ? undefined : problemSnapshot(m);
      const type = practiceType(snapshot?.typeId);
      if (type) open = { problemId: snapshot!.problemId, question: { messageId: m.id, question: m.toolCallId }, declared: type.declared(snapshot!.input?.payload), answered: new Map(), all: false, from: tutor };
      return;
    }
    if (m.role === "assistant") return;
    // The learner's thinking about an answer belongs to that answer, so it is never the answer that counts.
    if (!open || (m.role === "custom" && m.customType === "practice-thinking")) return;
    const submission = m.role === "custom" && m.customType === "plugin-problem-submission";
    const envelope = submission ? m.details as { problemId?: unknown; typeId?: unknown; submission?: unknown } | null : null;
    const posed = typeof envelope?.problemId === "string" && envelope.problemId === open.problemId ? problems.get(envelope.problemId) : undefined;
    const judged = posed && posed.type.typeId === envelope!.typeId ? posed.type.judged(posed.payload, envelope!.submission) : null;
    // A submission that judges its key is its answer even when it is no evidence ("I don't know" on several words).
    if (!rendered[i]!.evidenceText && !judged) return;
    const marked = rendered[i]!;
    if (open.all) { marked.afterFirstAnswer = true; return; }
    if (submission) {
      // A submission the problem's type cannot read is the whole problem's answer, as for a drill.
      if (!judged) { open.all = true; return; }
      if (open.answered.has(judged.key)) { marked.afterFirstAnswer = true; return; }
      open.answered.set(judged.key, judged.target);
      if (openEntries(open.declared, [...open.answered.values()]).length === 0) open.all = true;
      return;
    }
    if (open.answered.size === 0) { marked.beforeFirstSubmission = { target: open.declared }; return; }
    const answered = [...open.answered.values()];
    marked.afterFirstFor = { target: answered.flatMap(target => (Array.isArray(target) ? target : [])) };
    const rest = openEntries(open.declared, answered);
    if (rest.length) marked.beforeFirstSubmission = { target: rest };
  });
}

/** The last question posed in the chat: its call id, whether it is a plugin question, and the index of its message.
 * A host question the host refused was never posed, and a plugin question counts only once posed (its snapshot
 * carries a question id). Null when none was posed. */
function lastPosedQuestion(messages: readonly LhMessage[]): { at: number; callId: string; plugin: (PluginQuestion & { typeId?: unknown }) | null } | null {
  const failed = new Set<string>();
  for (const m of messages) if (m.role === "toolResult" && m.isError) failed.add(m.toolCallId);
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role !== "assistant") continue;
    const blocks = m.content as Block[];
    for (let index = blocks.length - 1; index >= 0; index--) {
      const b = blocks[index]!;
      if (b.type !== "toolCall" || typeof b.name !== "string") continue;
      const posed = pluginQuestionAt(m, index) as (PluginQuestion & { typeId?: unknown }) | null;
      if (posed) return { at: i, callId: String(b.id), plugin: posed };
      if ((QUESTION_TOOLS.has(b.name) || b.name === "problem") && !failed.has(String(b.id))) return { at: i, callId: String(b.id), plugin: null };
    }
  }
  return null;
}

/** The answer to the last question posed in the chat, as the quote check reads it: how that question
 * ended, and each text the learner typed since it was posed (a typed answer part, a thinking note, a plain message).
 * Picked options are the tutor's words, so they are left out. A side question is not an answer, so it is passed over. */
export function lastAnswer(messages: readonly LhMessage[]): LastAnswer {
  const posed = lastPosedQuestion(messages);
  const texts: string[] = [];
  const add = (value: unknown) => { if (typeof value !== "string") return; const t = oneLine(value); if (hasContent(t)) texts.push(t); };
  let status: LastAnswer["status"] = "none";
  for (let i = (posed?.at ?? -1) + 1; i < messages.length; i++) {
    const m = messages[i]!;
    if (m.role === "user") for (const t of textOf(m.content)) add(t);
    else if (m.role === "custom" && m.customType === "practice-thinking") add((m.details as { text?: unknown } | null)?.text);
    else if (m.role === "toolResult" && posed && m.toolCallId === posed.callId && !m.isError) {
      const details = (m.details ?? {}) as NativeAnswer & { answer?: unknown; questionId?: unknown };
      if (posed.plugin) {
        if (details.kind === "plugin-question-cancelled") { status = "dismissed"; continue; }
        if (details.kind !== "plugin-question" || details.questionId !== posed.plugin.questionId) continue;
        const given = (details.answer && typeof details.answer === "object" && !Array.isArray(details.answer) ? details.answer : {}) as { status?: unknown; text?: unknown; answers?: unknown };
        if (given.status === "audio_unavailable") { status = "failed"; continue; }
        status = "answered";
        add(given.text);
        if (Array.isArray(given.answers)) for (const part of given.answers) add((part as { text?: unknown } | null)?.text);
      } else {
        if (typeof details.kind !== "string") continue;
        if (details.dismissed === true) { status = "dismissed"; continue; }
        status = "answered";
        add(details.text);
        add(details.other);
      }
      add(details.thinking ?? details.note);
      add(details.readingThinking);
    }
  }
  return { status, texts };
}

/** Whether the last question posed in the chat was a correction scene. A host question the host refused was
 * never posed, and a plugin question counts only once posed (its snapshot carries a question id). */
export function lastQuestionWasScene(messages: readonly LhMessage[]): boolean {
  return lastPosedQuestion(messages)?.plugin?.typeId === SCENE_TYPE_ID;
}

export interface Batch { messages: RenderedMessage[]; context: RenderedMessage[]; tokens: number }

/** Closed positions: the last message with lines at or before each index is a teacher message, and no practice
 * question is open there, so its answers are only read together with how it ended. Messages that render nothing
 * keep the state before them. */
function closedFlags(pending: RenderedMessage[]): boolean[] {
  let closed = true;
  return pending.map(m => {
    if (m.problemFrom !== undefined && !m.problemEnds) closed = false;
    else if (m.lines.length > 0) closed = m.teacher;
    return closed;
  });
}

/** What one host batch extracts, from the whole rendered session. The host cuts batches by size, so a batch can end
 * on a learner answer that has no reply yet, or inside a practice question. Such an open tail is left for the next batch, and this batch starts with
 * the open tail the batch before it left: every message after the last closed position before the batch's first
 * message. It ends at the batch's last closed position. Null when the batch has no closed position. The context is the
 * few messages before it, and everything from the pose when it starts inside a practice problem. */
export function selectBatch(all: RenderedMessage[], ids: ReadonlySet<string>, contextSize = 4): Batch | null {
  const flags = closedFlags(all);
  const positions = all.flatMap((m, i) => (ids.has(m.id) ? [i] : []));
  if (positions.length === 0) return null;
  const end = positions.filter(i => flags[i]).at(-1);
  if (end === undefined) return null;
  let start = positions[0]!;
  while (start > 0 && !flags[start - 1]) start--;
  const first = positions[0]!;
  const messages = all.slice(start, end + 1).filter((m, k) => start + k < first || ids.has(m.id));
  const from = Math.max(0, Math.min(start - contextSize, all[start]!.problemFrom ?? start));
  const context = all.slice(from, start).filter(m => m.lines.length > 0);
  return { messages, context, tokens: messages.reduce((sum, m) => sum + m.tokens, 0) };
}
