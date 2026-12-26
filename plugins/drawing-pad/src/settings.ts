import { t, type Locale } from "./i18n.ts";

export const DEFAULT_DARK_INK_COLOR = "#ffffff";
export const DEFAULT_LIGHT_INK_COLOR = "#000000";
export const DEFAULT_IMAGE_SCALE = 50;
export interface Settings { revision: number; darkInkColor: string; lightInkColor: string; imageScale: number; showQuestion: boolean }
export const DEFAULT_SETTINGS: Readonly<Settings> = Object.freeze({ revision: 0,
  darkInkColor: DEFAULT_DARK_INK_COLOR, lightInkColor: DEFAULT_LIGHT_INK_COLOR, imageScale: DEFAULT_IMAGE_SCALE, showQuestion: false });

export function parseShowQuestionChange(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 1 ||
    typeof (value as { showQuestion?: unknown }).showQuestion !== "boolean") throw new Error("Expected a showQuestion setting.");
  return (value as { showQuestion: boolean }).showQuestion;
}
/** `showQuestion` is written only when on, so the default file still loads in older versions. */
export function storedSettings({ showQuestion, ...settings }: Settings): Omit<Settings, "showQuestion"> & { showQuestion?: true } {
  return showQuestion ? { ...settings, showQuestion } : settings;
}

export function imageScaleError(value: unknown, locale: Locale = "en"): string | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 100
    ? undefined : t(locale, "error.imageScaleRange");
}
export function parseImageScale(value: unknown, locale: Locale = "en"): number {
  const error = imageScaleError(value, locale);
  if (error) throw new Error(error);
  return value as number;
}
export function parseImageScaleChange(value: unknown, locale: Locale = "en"): number {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
    Object.keys(value).length !== 1 || !("imageScale" in value)) throw new Error(t(locale, "error.expectedImageScale"));
  return parseImageScale((value as { imageScale: unknown }).imageScale, locale);
}

export function colorError(value: unknown, locale: Locale = "en"): string | undefined {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value)
    ? undefined : t(locale, "error.hexColor");
}
export function parseColor(value: unknown, locale: Locale = "en"): string {
  const error = colorError(value, locale);
  if (error) throw new Error(error);
  return (value as string).toLowerCase();
}
export function parseSettings(value: unknown, locale: Locale = "en"): Settings {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(t(locale, "error.invalidSettings"));
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some(key => key !== "revision" && key !== "darkInkColor" && key !== "lightInkColor" && key !== "imageScale" &&
    key !== "showQuestion") ||
    !Number.isSafeInteger(input.revision) || (input.revision as number) < 0) throw new Error(t(locale, "error.invalidSettingsRevision"));
  if (Object.hasOwn(input, "showQuestion") && typeof input.showQuestion !== "boolean") throw new Error("Invalid Drawing Pad question setting.");
  return { revision: input.revision as number, darkInkColor: parseColor(input.darkInkColor, locale), lightInkColor: parseColor(input.lightInkColor, locale),
    imageScale: Object.hasOwn(input, "imageScale") ? parseImageScale(input.imageScale, locale) : DEFAULT_IMAGE_SCALE,
    showQuestion: input.showQuestion === true };
}
export type ColorChange = { darkInkColor: string; lightInkColor?: never } | { lightInkColor: string; darkInkColor?: never };
export function parseColorChange(value: unknown, locale: Locale = "en"): ColorChange {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 1)
    throw new Error(t(locale, "error.expectedColorSetting"));
  const input = value as Record<string, unknown>, key = Object.keys(input)[0];
  if (key === "darkInkColor") return { darkInkColor: parseColor(input.darkInkColor, locale) };
  if (key === "lightInkColor") return { lightInkColor: parseColor(input.lightInkColor, locale) };
  throw new Error(t(locale, "error.expectedColorSetting"));
}
