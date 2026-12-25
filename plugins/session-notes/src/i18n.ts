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
  "panel.title": "Notes",
  "action.openNotes": "Open Notes",
  "action.addToNotes": "Add to Notes",
  "editor.ariaLabel": "Session notes",
  "dialog.loadSavedTitle": "Load saved note?",
  "dialog.copyDraftTitle": "Copy unsaved draft",
  "dialog.loadSavedDescription": "Copy anything you want to keep. Loading the saved note replaces only this unsaved draft; it does not write to the file.",
  "dialog.copyDraftDescription": "Clipboard access was unavailable. Select and copy the draft below.",
  "dialog.draftAriaLabel": "Unsaved Markdown draft",
  "dialog.replaceDraft": "Replace draft with saved note",
  "status.draftCopied": "Draft copied. {message}",
  "status.readError": "Could not open notes. {message}",
  "status.saveError": "Could not save notes. {message}",
  "button.retryLoad": "Retry load",
  "button.retrySave": "Retry save",
  "button.copyDraft": "Copy draft",
  "button.loadSaved": "Load saved note",
  "error.clipboardUnavailable": "Clipboard unavailable",
  "error.conflict": "This note changed outside this editor. Your text is still here, but it was not saved.",
  "error.conflictLoadFailed": "{conflict} Could not load the saved note: {detail}",
  "error.invalidSessionId": "Expected a valid saved session ID.",
  "error.notRegularFile": "The note is not a regular file.",
  "error.pluginDisabled": "Session Notes is disabled.",
  "error.savedSessionsOnly": "Notes are only available for saved teaching and practice sessions.",
  "error.invalidSaveInput": "Expected note text and a valid note revision.",
} as const;

export type TranslationKey = keyof typeof en;

export const ru: Record<TranslationKey, string> = {
  "panel.title": "Заметки",
  "action.openNotes": "Открыть заметки",
  "action.addToNotes": "Добавить в заметки",
  "editor.ariaLabel": "Заметки занятий",
  "dialog.loadSavedTitle": "Загрузить сохранённую заметку?",
  "dialog.copyDraftTitle": "Скопировать несохранённый черновик",
  "dialog.loadSavedDescription": "Скопируйте всё, что хотите сохранить. Загрузка сохранённой заметки заменит только этот несохранённый черновик и не изменит файл.",
  "dialog.copyDraftDescription": "Буфер обмена недоступен. Выделите и скопируйте черновик ниже.",
  "dialog.draftAriaLabel": "Несохранённый черновик Markdown",
  "dialog.replaceDraft": "Заменить черновик сохранённой заметкой",
  "status.draftCopied": "Черновик скопирован. {message}",
  "status.readError": "Не удалось открыть заметки. {message}",
  "status.saveError": "Не удалось сохранить заметки. {message}",
  "button.retryLoad": "Повторить загрузку",
  "button.retrySave": "Повторить сохранение",
  "button.copyDraft": "Скопировать черновик",
  "button.loadSaved": "Загрузить сохранённую заметку",
  "error.clipboardUnavailable": "Буфер обмена недоступен",
  "error.conflict": "Эта заметка изменилась вне редактора. Ваш текст сохранён здесь, но не записан в файл.",
  "error.conflictLoadFailed": "{conflict} Не удалось загрузить сохранённую заметку: {detail}",
  "error.invalidSessionId": "Ожидался корректный идентификатор сохранённого занятия.",
  "error.notRegularFile": "Файл заметки не является обычным файлом.",
  "error.pluginDisabled": "Плагин «Заметки занятий» отключён.",
  "error.savedSessionsOnly": "Заметки доступны только для сохранённых занятий по обучению и практике.",
  "error.invalidSaveInput": "Ожидался текст заметки и корректная ревизия.",
};

const dictionaries: Record<Locale, Record<TranslationKey, string>> = { en, ru };

export function resolveLocale(ctx?: HasI18n | null): Locale {
  return ctx?.i18n?.locale === "ru" ? "ru" : "en";
}

export function t(locale: Locale, key: TranslationKey, values?: Record<string, string | number>): string {
  const template = dictionaries[locale][key] ?? en[key];
  if (!values) return template;
  return template.replace(/\{(\w+)\}/g, (_, name: string) => (name in values ? String(values[name]) : `{${name}}`));
}

export function formatDate(ctx: HasI18n | undefined, value: Date | number | string, options?: Intl.DateTimeFormatOptions): string {
  if (typeof ctx?.i18n?.formatDate === "function") return ctx.i18n.formatDate(value, options);
  return new Intl.DateTimeFormat(resolveLocale(ctx) === "ru" ? "ru-RU" : "en-US", options).format(new Date(value));
}

export function formatNumber(ctx: HasI18n | undefined, value: number, options?: Intl.NumberFormatOptions): string {
  if (typeof ctx?.i18n?.formatNumber === "function") return ctx.i18n.formatNumber(value, options);
  return new Intl.NumberFormat(resolveLocale(ctx) === "ru" ? "ru-RU" : "en-US", options).format(value);
}

export function pluralize(
  ctx: HasI18n | undefined,
  count: number,
  forms: { one: string; few?: string; many?: string; other: string },
): string {
  if (typeof ctx?.i18n?.plural === "function") return ctx.i18n.plural(count, forms);
  const category = new Intl.PluralRules(resolveLocale(ctx) === "ru" ? "ru-RU" : "en-US").select(count);
  if (category === "one") return forms.one;
  if (category === "few" && forms.few !== undefined) return forms.few;
  if (category === "many" && forms.many !== undefined) return forms.many;
  return forms.other;
}

export function onLocaleChange(ctx: HasI18n | undefined, listener: (locale: Locale) => void): () => void {
  const subscribe = ctx?.i18n?.onChange;
  if (typeof subscribe !== "function") return () => {};
  return subscribe(next => listener(next === "ru" ? "ru" : "en"));
}
