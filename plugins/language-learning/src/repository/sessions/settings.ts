/** The repository's weights, limits and learner settings. Stored in repository/settings.json. */
import { languageError } from "./languages.ts";
import { profileOf } from "./language-profiles.ts";

export const TASKS = ["options", "cued_recall", "free_recall", "unprompted"] as const;
export const HELPS = ["none", "hinted", "after_correction", "primed"] as const;
export const OUTCOMES = ["right", "partial", "wrong"] as const;
export const CLAIMS = ["dont_know", "asked_meaning", "knows"] as const;
export type Task = typeof TASKS[number];
export type Help = typeof HELPS[number];
export type Outcome = typeof OUTCOMES[number];
export type Claim = typeof CLAIMS[number];

export interface Settings {
  task: Record<Task, number>;
  help: Record<Help, number>;
  outcome: Record<Outcome, number>;
  claim: Record<Claim, number>;
  threshold: number;
  assessorCap: number;
  lookupLimit: number;
  quietMinutes: number;
  retention: number;
  dueLimit: number;
  dueCeiling: number;
  /** The languages that get a lesson and a practice session kind. Empty by default. */
  languages: string[];
  /** The region a language is studied in, by base code ({ pt: "BR" }), from its profile's list. Optional:
   * a language with no entry has no region. */
  regions?: Record<string, string>;
  /** Fill in missing pronunciations after processing a lesson. Off when absent. */
  autoPronunciations?: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  task: { options: 1, cued_recall: 2, free_recall: 3, unprompted: 3 },
  help: { none: 1, hinted: 0.5, after_correction: 0.5, primed: 0.5 },
  outcome: { right: 1, partial: 1.5, wrong: 2 },
  claim: { dont_know: 4, asked_meaning: 4, knows: 1 },
  threshold: 6,
  assessorCap: 30,
  lookupLimit: 5,
  quietMinutes: 10,
  retention: 0.9,
  dueLimit: 10,
  dueCeiling: 50,
  languages: [],
};

/** Flat keys used by the settings rows and save-repository-settings ("task.options", "threshold"). */
interface SettingSpec { key: string; label: string; min: number; max: number; step: number }
const weight = (group: string, name: string, label: string): SettingSpec => ({ key: `${group}.${name}`, label, min: 0, max: 10, step: 0.5 });
export const SETTING_SPECS: SettingSpec[] = [
  weight("task", "options", "Task weight: choosing from options"),
  weight("task", "cued_recall", "Task weight: cued recall"),
  weight("task", "free_recall", "Task weight: free recall"),
  weight("task", "unprompted", "Task weight: unprompted use"),
  weight("help", "none", "Help multiplier: no help"),
  weight("help", "hinted", "Help multiplier: hinted"),
  weight("help", "after_correction", "Help multiplier: after a correction"),
  weight("help", "primed", "Help multiplier: primed"),
  weight("outcome", "right", "Outcome multiplier: right"),
  weight("outcome", "partial", "Outcome multiplier: partly right"),
  weight("outcome", "wrong", "Outcome multiplier: wrong"),
  weight("claim", "dont_know", "Self-report weight: \"I don't know it\""),
  weight("claim", "asked_meaning", "Self-report weight: asked what it means"),
  weight("claim", "knows", "Self-report weight: \"I know it\""),
  { key: "threshold", label: "Weight needed before a new assessment", min: 1, max: 50, step: 0.5 },
  { key: "assessorCap", label: "Observations shown to the assessor", min: 5, max: 100, step: 1 },
  { key: "lookupLimit", label: "Recent observations per looked-up item", min: 1, max: 20, step: 1 },
  { key: "quietMinutes", label: "Minutes of quiet before the rest of a chat is processed", min: 1, max: 240, step: 1 },
  { key: "retention", label: "Share of reviews you aim to remember", min: 0.8, max: 0.97, step: 0.01 },
  { key: "dueLimit", label: "Due items given to the practice agent", min: 1, max: 50, step: 1 },
  { key: "dueCeiling", label: "Most due items the practice agent can ask for", min: 10, max: 200, step: 1 },
];

export function readFlat(settings: Settings, key: string): number {
  const [group, name] = key.split(".");
  if (name === undefined) return (settings as unknown as Record<string, number>)[group!]!;
  return (settings as unknown as Record<string, Record<string, number>>)[group!]![name]!;
}

function writeFlat(settings: Settings, key: string, value: number): void {
  const [group, name] = key.split(".");
  if (name === undefined) (settings as unknown as Record<string, number>)[group!] = value;
  else (settings as unknown as Record<string, Record<string, number>>)[group!]![name] = value;
}

/** The problem with a languages list, or undefined when it is a list of base codes, each once. */
export function languagesError(value: unknown): string | undefined {
  if (!Array.isArray(value)) return "Use a list of language codes.";
  const seen = new Set<string>();
  for (const code of value) {
    const error = languageError(code);
    if (error) return `${String(code)}: ${error}`;
    if (seen.has(code as string)) return `${String(code)} is listed twice.`;
    seen.add(code as string);
  }
  return undefined;
}

/** The problem with one language's region, or undefined when the language's
 * profile lists it. */
function regionError(code: string, region: unknown): string | undefined {
  const error = languageError(code);
  if (error) return `${code}: ${error}`;
  const regions = profileOf(code)?.regions ?? [];
  if (regions.length === 0) return `${code} has no regions to pick.`;
  if (typeof region !== "string") return "Pick one region per language.";
  if (!regions.some(entry => entry.code === region)) return `${code}: Use a region from this list: ${regions.map(entry => entry.code).join(", ")}.`;
  return undefined;
}

/** The problem with a regions setting, or undefined when it maps base codes to a region of each one's profile. */
export function regionsError(value: unknown): string | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "Pick one region per language.";
  for (const [code, region] of Object.entries(value)) {
    const error = regionError(code, region);
    if (error) return error;
  }
  return undefined;
}

/** The region a language is studied in, or undefined for none. */
export function regionOf(settings: Settings, code: string): string | undefined {
  return settings.regions && Object.hasOwn(settings.regions, code) ? settings.regions[code] : undefined;
}

export function settingError(key: string, value: unknown): string | undefined {
  if (key === "languages") return languagesError(value);
  if (key === "regions") return regionsError(value);
  if (key === "autoPronunciations") return typeof value === "boolean" ? undefined : "Use true or false.";
  const spec = SETTING_SPECS.find(s => s.key === key);
  if (!spec) return `Unknown setting ${key}.`;
  if (typeof value !== "number" || !Number.isFinite(value)) return "Enter a number.";
  if (value < spec.min || value > spec.max) return `Use a value from ${spec.min} to ${spec.max}.`;
  if (spec.step === 1 && !Number.isInteger(value)) return "Use a whole number.";
  return undefined;
}

export function cloneSettings(settings: Settings): Settings {
  return JSON.parse(JSON.stringify(settings)) as Settings;
}

/** Parse stored JSON; unknown or invalid fields fall back to defaults. */
export function parseSettings(raw: unknown): Settings {
  const out = cloneSettings(DEFAULT_SETTINGS);
  if (!raw || typeof raw !== "object") return out;
  for (const spec of SETTING_SPECS) {
    const [group, name] = spec.key.split(".");
    const source = raw as Record<string, unknown>;
    const value = name === undefined ? source[group!] : (source[group!] as Record<string, unknown> | undefined)?.[name];
    if (settingError(spec.key, value) === undefined) writeFlat(out, spec.key, value as number);
  }
  const languages = (raw as { languages?: unknown }).languages;
  if (languagesError(languages) === undefined) out.languages = [...languages as string[]];
  // Each stored region is kept on its own when its profile still lists it.
  const regions = (raw as { regions?: unknown }).regions;
  if (regions && typeof regions === "object" && !Array.isArray(regions))
    out.regions = Object.fromEntries(Object.entries(regions).filter(([code, region]) => regionError(code, region) === undefined));
  const autoPronunciations = (raw as { autoPronunciations?: unknown }).autoPronunciations;
  if (typeof autoPronunciations === "boolean") out.autoPronunciations = autoPronunciations;
  return out;
}

export function applyChange(settings: Settings, change: unknown): Settings {
  if (!change || typeof change !== "object" || Array.isArray(change)) throw new Error("Expected { key: value } changes.");
  const next = cloneSettings(settings);
  for (const [key, value] of Object.entries(change)) {
    const error = settingError(key, value);
    if (error) throw new Error(`${key}: ${error}`);
    if (key === "languages") next.languages = [...value as string[]];
    else if (key === "regions") next.regions = { ...value as Record<string, string> };
    else if (key === "autoPronunciations") next.autoPronunciations = value as boolean;
    else writeFlat(next, key, value as number);
  }
  return next;
}
