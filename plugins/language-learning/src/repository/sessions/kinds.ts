/** Per language, one lesson kind (teaching), `<code>-lesson`, and one practice kind, `<code>-practice`. A
 * session's language is read from its kind id; it is never stored. */
import type { PluginSessionKindDefinition } from "learnharness-plugin-api";
import { phasePrompt } from "../../prompts/compose.ts";
import { languageError, languageName } from "./languages.ts";
import { profileBlock, profileOf } from "./language-profiles.ts";
import { LANGUAGE_ICON } from "./icons.ts";
import { DIALOGUE_TYPE_ID } from "../../speech/dialogue-contract.ts";
import { QUESTION_TYPE_ID } from "../../speech/contract.ts";
import { SCENE_TYPE_ID } from "../questions/correction-scene.ts";
import { CHOICE_TYPE_ID } from "../questions/lesson-choice.ts";
import { TYPED_TYPE_ID } from "../questions/typed-task.ts";
import { CONCLUDE_TYPE_ID } from "../questions/conclude.ts";
import { DRILL_TYPE_ID } from "../questions/drill.ts";
import { STORY_TYPE_ID } from "../questions/story-relay.ts";
import { HINGE_TYPE_ID } from "../questions/hinge-reading.ts";
import { DICTOGLOSS_TYPE_ID } from "../questions/dictogloss.ts";
import { predictTypeId } from "../questions/variants.ts";

export type KindShape = "lesson" | "practice";
/** A language session kind: its language and its shape. */
export type LanguageKind = { language: string; shape: KindShape };

export const lessonKindId = (code: string) => `${code}-lesson`;
export const practiceKindId = (code: string) => `${code}-practice`;

/** The language and shape of a full kind id ("<pluginId>:<code>-lesson"), or null for any other kind. */
export function languageKind(pluginId: string, kindId: string | undefined): LanguageKind | null {
  if (typeof kindId !== "string" || !kindId.startsWith(`${pluginId}:`)) return null;
  const match = /^([a-z]{2,3})-(lesson|practice)$/.exec(kindId.slice(pluginId.length + 1));
  if (!match || languageError(match[1]) !== undefined) return null;
  return { language: match[1]!, shape: match[2] as KindShape };
}

/** One record kind for all languages. */
export const RECORD_KIND = "repository";
export const RECORD_LABEL = "Language repository";
export const CHUNK_TOKENS = 2000;

/** The language kinds remove only the host's two knowledge-map readers, in every phase they run. */
const MAP_READERS_OFF = { list_sessions: false, list_propositions: false } as const;
/** A lesson's questions are the plugin's own, so each one names the words it tests. The host's graded question tools
 * are off; ask_user_question stays. */
const LESSON_QUIZ_TYPES = [...[CHOICE_TYPE_ID, TYPED_TYPE_ID, QUESTION_TYPE_ID, DIALOGUE_TYPE_ID].flatMap(id => [id, predictTypeId(id)]), SCENE_TYPE_ID];
const PROBER_TOOLS_OFF = { ...MAP_READERS_OFF, probe: false, recall: false } as const;
const TEACHER_TOOLS_OFF = { ...MAP_READERS_OFF, quiz: false, explain: false } as const;
/** Practice poses and concludes with the plugin's own tools, so the host's problem tool is off, and its conclude with it. */
const PRACTICE_TOOLS_OFF = { ...MAP_READERS_OFF, problem: false } as const;

/** The session kinds of one language: the lesson kind, then the practice kind. A region changes the
 * prompts, never the ids. */
export function languageKinds(pluginId: string, code: string, region?: string): PluginSessionKindDefinition[] {
  const record = `${pluginId}:${RECORD_KIND}`, name = languageName(code), profile = profileOf(code);
  const block = profile ? profileBlock(profile, region) : undefined;
  return [
    { id: lessonKindId(code), label: `${name} lesson`, record, icon: LANGUAGE_ICON,
      prompts: { prober: phasePrompt("prober", name, block), teacher: phasePrompt("teacher", name, block) },
      quizTypes: [...LESSON_QUIZ_TYPES],
      tools: { prober: { ...PROBER_TOOLS_OFF }, teacher: { ...TEACHER_TOOLS_OFF } } },
    { id: practiceKindId(code), label: `${name} practice`, shape: "practice", record, icon: LANGUAGE_ICON,
      prompts: { practice: phasePrompt("practice", name, block) },
      practiceLifecycle: { problems: [DRILL_TYPE_ID, STORY_TYPE_ID, HINGE_TYPE_ID, DICTOGLOSS_TYPE_ID].map(problemTypeId => ({ problemTypeId, concludeTypeId: CONCLUDE_TYPE_ID })) },
      tools: { practice: { ...PRACTICE_TOOLS_OFF } } },
  ];
}
