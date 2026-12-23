/** Per language, one lesson kind (teaching), `<code>-lesson`, and one practice kind, `<code>-practice`. A
 * session's language is read from its kind id; it is never stored. */
import type { PluginSessionKindDefinition } from "learnharness-plugin-api";
import { phasePrompt } from "../../prompts/compose.ts";
import { languageError, languageName } from "./languages.ts";
import { profileBlock, profileOf } from "./language-profiles.ts";
import { LANGUAGE_ICON } from "./icons.ts";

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
/** Practice poses every drill with the plugin's drill tool, so the host's problem tool is off. conclude stays. */
const PRACTICE_TOOLS_OFF = { ...MAP_READERS_OFF, problem: false } as const;

/** Every language kind sits in one sidebar group, one row per language, with its code as the badge. */
const KIND_GROUP = { id: "languages", label: "Languages" } as const;
const groupOf = (name: string, action: "Lesson" | "Practice") => ({ ...KIND_GROUP, row: name, action });

/** The session kinds of one language: the lesson kind, then the practice kind. A region changes the
 * prompts, never the ids. */
export function languageKinds(pluginId: string, code: string, region?: string): PluginSessionKindDefinition[] {
  const record = `${pluginId}:${RECORD_KIND}`, name = languageName(code), profile = profileOf(code);
  const block = profile ? profileBlock(profile, region) : undefined;
  return [
    { id: lessonKindId(code), label: `${name} lesson`, record, icon: LANGUAGE_ICON,
      group: groupOf(name, "Lesson"), badge: code.toUpperCase(),
      prompts: { prober: phasePrompt("prober", name, block), teacher: phasePrompt("teacher", name, block) },
      tools: { prober: { ...MAP_READERS_OFF }, teacher: { ...MAP_READERS_OFF } } },
    { id: practiceKindId(code), label: `${name} practice`, shape: "practice", record, icon: LANGUAGE_ICON,
      group: groupOf(name, "Practice"), badge: code.toUpperCase(), prompts: { practice: phasePrompt("practice", name, block) },
      tools: { practice: { ...PRACTICE_TOOLS_OFF } } },
  ];
}
