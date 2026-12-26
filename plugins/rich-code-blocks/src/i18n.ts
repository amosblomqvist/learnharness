export type Locale = "en" | "ru";

export interface PluginI18nLike {
  readonly locale?: string;
  t?(key: string, values?: Record<string, string | number>): string;
  formatDate?(value: Date | number | string, options?: Intl.DateTimeFormatOptions): string;
  formatNumber?(value: number, options?: Intl.NumberFormatOptions): string;
  plural?(count: number, forms: { one: string; few?: string; many?: string; other: string }): string;
  onChange?: (listener: (locale: Locale) => void) => () => void;
}

export interface HasI18n {
  readonly i18n?: PluginI18nLike;
}

export const en = {
  "family.chemicalStructures": "Chemical structures",
  "family.musicalNotation": "Musical notation",
  "family.technicalDiagrams": "Technical diagrams",
  "error.invalidSettings": "Invalid Rich code blocks settings.",
  "error.unsupportedSettingsVersion": "Unsupported Rich code blocks settings version; the saved file has not been changed.",
  "error.unknownSettingsFields": "Unknown Rich code blocks settings fields.",
  "error.invalidChange": "A family and boolean enabled value are required.",
  "error.invalidFamilyChange": "A known family and boolean enabled value are required.",
  "error.sourceTooLarge": "{language} source exceeds the {limit} KiB limit.",
  "error.sourceEmpty": "Empty {language} source.",
  "error.svgTooLarge": "Rendered SVG exceeds the 2 MiB limit.",
  "error.smilesSingleMolecule": "Use one SMILES molecule per block, without prose or reaction notation.",
  "error.abcHeaders": "ABC requires X:, M:, L: and K: headers.",
  "error.abcSingleTune": "Use one ABC tune per block.",
  "error.abcNoScore": "ABC did not produce a score.",
  "error.unsupportedLanguage": "Unsupported code-block language.",
  "error.texRenderFailed": "TeX rendering failed.",
  "error.texCompileFailedShort": "TeX compilation failed.",
  "error.texLine": " Line {line}: {source}",
  "error.texCompileFailed": "TeX compilation failed: {details}{context}",
  "error.renderCancelled": "Rendering cancelled.",
  "error.texQueueFull": "The TeX render queue is full ({count} waiting {jobs}).",
  "error.texTimeout": "TeX rendering exceeded {seconds} seconds.",
  "error.texInvalidWorkerResult": "Invalid TeX worker result.",
  "error.texWorkerFailed": "The TeX worker failed.",
  "error.texWorkerUnreadable": "The TeX worker returned an unreadable result.",
  "error.texStartFailed": "Could not start TeX rendering.",
  "error.texLocalResources": "TeX resources must be local plugin assets.",
  "error.svgDoctype": "SVG document declarations are not supported.",
  "error.svgInvalid": "The renderer did not produce a valid SVG.",
  "error.svgDimensions": "SVG dimensions are missing or invalid.",
  "error.svgCyclic": "Cyclic SVG references are not supported.",
  "error.svgExpandedLimit": "SVG references exceed the 2 MiB expanded output limit.",
  "error.pluginDisabled": "Rich code blocks is disabled.",
  "error.revisionLimit": "Settings revision limit reached.",
} as const;

export type TranslationKey = keyof typeof en;

export const ru: Record<TranslationKey, string> = {
  "family.chemicalStructures": "Химические структуры",
  "family.musicalNotation": "Нотная запись",
  "family.technicalDiagrams": "Технические схемы",
  "error.invalidSettings": "Некорректные настройки форматированных блоков кода.",
  "error.unsupportedSettingsVersion": "Неподдерживаемая версия настроек форматированных блоков кода; сохранённый файл не изменён.",
  "error.unknownSettingsFields": "Неизвестные поля в настройках форматированных блоков кода.",
  "error.invalidChange": "Требуются семейство и логическое значение enabled.",
  "error.invalidFamilyChange": "Требуются известное семейство и логическое значение enabled.",
  "error.sourceTooLarge": "Исходный код {language} превышает лимит {limit} КиБ.",
  "error.sourceEmpty": "Пустой исходный код {language}.",
  "error.svgTooLarge": "Готовый SVG превышает лимит 2 МиБ.",
  "error.smilesSingleMolecule": "Используйте одну молекулу SMILES в блоке, без текста и записи реакций.",
  "error.abcHeaders": "Для ABC требуются заголовки X:, M:, L: и K:.",
  "error.abcSingleTune": "Используйте одну мелодию ABC в блоке.",
  "error.abcNoScore": "Не удалось построить нотную запись из ABC.",
  "error.unsupportedLanguage": "Неподдерживаемый язык блока кода.",
  "error.texRenderFailed": "Не удалось отрисовать TeX.",
  "error.texCompileFailedShort": "Ошибка компиляции TeX.",
  "error.texLine": " Строка {line}: {source}",
  "error.texCompileFailed": "Ошибка компиляции TeX: {details}{context}",
  "error.renderCancelled": "Отрисовка отменена.",
  "error.texQueueFull": "Очередь отрисовки TeX переполнена ({count} {jobs} в ожидании).",
  "error.texTimeout": "Превышено время отрисовки TeX ({seconds} с).",
  "error.texInvalidWorkerResult": "Некорректный результат обработчика TeX.",
  "error.texWorkerFailed": "Сбой обработчика TeX.",
  "error.texWorkerUnreadable": "Обработчик TeX вернул нечитаемый результат.",
  "error.texStartFailed": "Не удалось запустить отрисовку TeX.",
  "error.texLocalResources": "Ресурсы TeX должны быть локальными файлами плагина.",
  "error.svgDoctype": "Объявления документа SVG не поддерживаются.",
  "error.svgInvalid": "Отрисовщик не вернул корректный SVG.",
  "error.svgDimensions": "Размеры SVG отсутствуют или некорректны.",
  "error.svgCyclic": "Циклические ссылки SVG не поддерживаются.",
  "error.svgExpandedLimit": "Развёрнутые ссылки SVG превышают лимит 2 МиБ.",
  "error.pluginDisabled": "Плагин «Форматированные блоки кода» отключён.",
  "error.revisionLimit": "Достигнут предел версий настроек.",
};

const dictionaries: Record<Locale, Record<TranslationKey, string>> = { en, ru };

export function resolveLocale(ctx?: HasI18n | null): Locale {
  return ctx?.i18n?.locale === "ru" ? "ru" : "en";
}

export function normalizeLocale(locale?: string): Locale {
  return locale === "ru" ? "ru" : "en";
}

export function t(locale: Locale, key: TranslationKey, values?: Record<string, string | number>): string {
  const template = dictionaries[locale][key] ?? en[key];
  if (!values) return template;
  return template.replace(/\{(\w+)\}/g, (_, name: string) => (name in values ? String(values[name]) : `{${name}}`));
}

export function formatNumber(ctx: HasI18n | undefined, value: number, options?: Intl.NumberFormatOptions): string {
  if (typeof ctx?.i18n?.formatNumber === "function") return ctx.i18n.formatNumber(value, options);
  return new Intl.NumberFormat(resolveLocale(ctx) === "ru" ? "ru-RU" : "en-US", options).format(value);
}

export function formatNumberForLocale(locale: Locale, value: number, options?: Intl.NumberFormatOptions): string {
  return new Intl.NumberFormat(locale === "ru" ? "ru-RU" : "en-US", options).format(value);
}

export function pluralize(
  locale: Locale,
  count: number,
  forms: { one: string; few?: string; many?: string; other: string },
  ctx?: HasI18n,
): string {
  if (typeof ctx?.i18n?.plural === "function") return ctx.i18n.plural(count, forms);
  const category = new Intl.PluralRules(locale === "ru" ? "ru-RU" : "en-US").select(count);
  if (category === "one") return forms.one;
  if (category === "few" && forms.few !== undefined) return forms.few;
  if (category === "many" && forms.many !== undefined) return forms.many;
  return forms.other;
}

export function onLocaleChange(ctx: HasI18n | undefined, listener: (locale: Locale) => void): () => void {
  const subscribe = ctx?.i18n?.onChange;
  if (typeof subscribe !== "function") return () => {};
  return subscribe(next => listener(normalizeLocale(next)));
}
