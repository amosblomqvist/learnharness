/** "I don't know": the options' last row, and the words a typed practice answer is read for. */
import { element } from "./dom.ts";

export const DONT_KNOW_LABEL = "I don't know";
const SAYINGS = ["i dont know", "dont know", "idk"];
const isSaying = (text: string) => SAYINGS.includes(text.trim().toLowerCase().replace(/['’]/g, "").replace(/[.!…]+$/, ""));
const hasKnow = (text: unknown) => typeof text === "string" && /\bknow\b/i.test(text);

type Tested = { id?: number; form?: string; appears_as?: string };
/** What a question says about its answer, as far as it bears on the words "I don't know". */
export type DontKnowQuestion = { target?: readonly Tested[]; cue?: string; modelSolution?: unknown };

const idOnly = (entry: Tested) => entry.form === undefined && entry.appears_as === undefined;

/** How a typed practice answer reads: "dontKnow" when it only says "I don't know", so it is sent as that and not checked
 * as an attempt; "answer" for anything else, and for those words when they can be the answer: they are the solution, or the
 * word being tested is "know"; "unsure" while a tested word named only by its id may be "know", as the solution holds it. An
 * unsure answer can't be submitted. */
export function readTyped(text: string, question: DontKnowQuestion): "answer" | "dontKnow" | "unsure" {
  if (!isSaying(text)) return "answer";
  const { target = [], cue, modelSolution } = question;
  if ((typeof modelSolution === "string" && isSaying(modelSolution)) || hasKnow(cue) || target.some(entry => hasKnow(entry.form) || hasKnow(entry.appears_as))) return "answer";
  return hasKnow(modelSolution) && target.some(idOnly) ? "unsure" : "dontKnow";
}

export const UNSURE_NOTE = "Could not check this answer yet. Trying again…";
const RETRY_MS = 3000;

/** Reads a card's typed answers. When the solution holds "know", it asks for the saved forms of the words named only by id;
 * `changed` runs when the reply comes or fails. After a failure `note` says so while the box holds an unsure answer, and it
 * asks again. A word no longer saved can get no result, so the other tested words decide. */
export function typedReader(document: Document, posed: DontKnowQuestion, call: ((operation: string, input?: unknown) => Promise<unknown>) | undefined, changed: () => void) {
  let question = posed, asking = false, failed = false, disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const note = element(document, "p", "lh-listening-editor__hint lh-dont-know-unsure", UNSURE_NOTE);
  note.setAttribute("role", "status");
  note.hidden = true;
  const ids = (posed.target ?? []).flatMap(entry => (idOnly(entry) && entry.id !== undefined ? [entry.id] : []));
  const ask = async () => {
    timer = undefined;
    asking = true;
    try {
      const forms = (await call?.("word-forms", { itemIds: ids }) as { forms?: Record<string, string> } | null | undefined)?.forms;
      if (!forms) throw new Error("No forms.");
      question = { ...posed, target: posed.target!.map(entry => (idOnly(entry) ? { ...entry, form: forms[String(entry.id)] ?? "" } : entry)) };
      failed = false;
    } catch { failed = true; }
    asking = false;
    if (!disposed) changed();
  };
  if (ids.length && hasKnow(posed.modelSolution)) void ask();
  return {
    note,
    /** How the box's text reads now; also shows or hides the note. */
    read(text: string) {
      const read = readTyped(text, question);
      note.hidden = read !== "unsure" || !failed;
      if (!note.hidden && !asking && timer === undefined && !disposed) timer = setTimeout(() => { void ask(); }, RETRY_MS);
      return read;
    },
    dispose() { disposed = true; clearTimeout(timer); },
  };
}

export const DONT_KNOW_OPTION = { key: "dont-know", label: DONT_KNOW_LABEL, dontKnow: true } as const;
