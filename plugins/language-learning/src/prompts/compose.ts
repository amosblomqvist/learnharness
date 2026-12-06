/** The language prompts, composed per phase from the plugin's pieces (src/prompts/*.md) and host pieces.
 * Each piece is `<piece>.md`. The order is `COMPOSITION` below. */
import type { PluginPromptPart } from "learnharness-plugin-api";
import { pieceFiles } from "./pieces.ts";
export type Phase = "prober" | "teacher" | "practice";
/** A piece file, a host segment, or the language's own block. */
export type Slot = { piece: string } | { segment: string } | { language: true };

const piece = (name: string): Slot => ({ piece: name });
const host = (segment: string): Slot => ({ segment });
/** The language's block, right after the formatting piece. */
const LANGUAGE: Slot = { language: true };
const ACCURACY = host("shared/15-accuracy.md"), CONFIDENCE = host("shared/25-confidence.md");
const LEARNER_FILES = host("shared/30-learner-files.md"), SIDE_CONVERSATIONS = host("shared/35-side-conversations.md");
const LESSON_BASE = [piece("base"), piece("voice"), ACCURACY, piece("thinking"), piece("question-tools"), CONFIDENCE, LEARNER_FILES, SIDE_CONVERSATIONS, piece("formatting"), LANGUAGE];

export const COMPOSITION: Record<Phase, readonly Slot[]> = {
  prober: [...LESSON_BASE, piece("prober")],
  // The lesson plan uses the host's own planning text.
  teacher: [...LESSON_BASE, piece("teacher-method"), host("teacher/10-planning.md"), piece("teacher-teaching"), piece("teacher-grammar"), piece("teacher-questions"),
    host("teacher/40-jobs.md"), host("teacher/50-demos.md"), host("teacher/55-images.md")],
  practice: [piece("practice-base"), piece("voice"), ACCURACY, piece("thinking"), LEARNER_FILES, SIDE_CONVERSATIONS, piece("formatting"), LANGUAGE, piece("practice-session")],
};

/** The ordered prompt of one phase for one language. Throws for a missing piece file. `{language}` becomes the
 * language's name. The language slot holds `languageBlock` (the profile's block, with its region line when the
 * learner picked a region); with no block (a language outside the twelve) it is dropped. `files` are the piece files
 * by name; tests pass their own. */
export function phasePrompt(phase: Phase, languageName: string, languageBlock?: string,
  files: Readonly<Record<string, string>> = pieceFiles()): PluginPromptPart[] {
  return COMPOSITION[phase].flatMap((slot): PluginPromptPart[] => {
    if ("language" in slot) return languageBlock === undefined ? [] : [{ text: languageBlock.replaceAll("{language}", languageName) }];
    if ("segment" in slot) return [{ segment: slot.segment }];
    const file = `${slot.piece}.md`;
    const text = files[file];
    if (text === undefined) throw new Error(`Missing prompt piece file ${file}.`);
    return [{ text: text.replaceAll("{language}", languageName) }];
  });
}
