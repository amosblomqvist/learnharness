import type { Translate } from "learnharness-plugin-api";
import { enDefault } from "./i18n-defaults.ts";

export const DEFAULT_DARK_INK_COLOR = "#ffffff";
export const DEFAULT_LIGHT_INK_COLOR = "#000000";
export const DEFAULT_IMAGE_SCALE = 50;
export interface Settings { revision: number; darkInkColor: string; lightInkColor: string; imageScale: number; showQuestion: boolean }
export const DEFAULT_SETTINGS: Readonly<Settings> = Object.freeze({ revision: 0,
  darkInkColor: DEFAULT_DARK_INK_COLOR, lightInkColor: DEFAULT_LIGHT_INK_COLOR, imageScale: DEFAULT_IMAGE_SCALE, showQuestion: false });

export function parseShowQuestionChange(value: unknown, t: Translate = enDefault): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 1 ||
    typeof (value as { showQuestion?: unknown }).showQuestion !== "boolean") throw new Error(t("errors.expectedShowQuestion"));
  return (value as { showQuestion: boolean }).showQuestion;
}
/** `showQuestion` is written only when on, so the default file still loads in older versions. */
export function storedSettings({ showQuestion, ...settings }: Settings): Omit<Settings, "showQuestion"> & { showQuestion?: true } {
  return showQuestion ? { ...settings, showQuestion } : settings;
}

export function imageScaleError(value: unknown, t: Translate = enDefault): string | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 100
    ? undefined : t("errors.percentRange");
}
export function parseImageScale(value: unknown, t: Translate = enDefault): number {
  const error = imageScaleError(value, t);
  if (error) throw new Error(error);
  return value as number;
}
export function parseImageScaleChange(value: unknown, t: Translate = enDefault): number {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
    Object.keys(value).length !== 1 || !("imageScale" in value)) throw new Error(t("errors.expectedImageScale"));
  return parseImageScale((value as { imageScale: unknown }).imageScale, t);
}

export function colorError(value: unknown, t: Translate = enDefault): string | undefined {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value)
    ? undefined : t("errors.hexColorHint");
}
export function parseColor(value: unknown, t: Translate = enDefault): string {
  const error = colorError(value, t);
  if (error) throw new Error(error);
  return (value as string).toLowerCase();
}
export function parseSettings(value: unknown, t: Translate = enDefault): Settings {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(t("errors.invalidSettings"));
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some(key => key !== "revision" && key !== "darkInkColor" && key !== "lightInkColor" && key !== "imageScale" &&
    key !== "showQuestion") ||
    !Number.isSafeInteger(input.revision) || (input.revision as number) < 0) throw new Error(t("errors.invalidRevision"));
  if (Object.hasOwn(input, "showQuestion") && typeof input.showQuestion !== "boolean") throw new Error(t("errors.invalidQuestionSetting"));
  return { revision: input.revision as number, darkInkColor: parseColor(input.darkInkColor, t), lightInkColor: parseColor(input.lightInkColor, t),
    imageScale: Object.hasOwn(input, "imageScale") ? parseImageScale(input.imageScale, t) : DEFAULT_IMAGE_SCALE,
    showQuestion: input.showQuestion === true };
}
export type ColorChange = { darkInkColor: string; lightInkColor?: never } | { lightInkColor: string; darkInkColor?: never };
export function parseColorChange(value: unknown, t: Translate = enDefault): ColorChange {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 1)
    throw new Error(t("errors.exactlyOneInk"));
  const input = value as Record<string, unknown>, key = Object.keys(input)[0];
  if (key === "darkInkColor") return { darkInkColor: parseColor(input.darkInkColor, t) };
  if (key === "lightInkColor") return { lightInkColor: parseColor(input.lightInkColor, t) };
  throw new Error(t("errors.exactlyOneInk"));
}
