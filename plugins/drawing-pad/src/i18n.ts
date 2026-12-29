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
  windowTitle: "Drawing pad",
  "action.draw": "Draw",
  "action.drawUnsent": "Draw (unsent)",
  "action.undo": "Undo drawing",
  "action.togglePenEraser": "Toggle pen/eraser",
  "action.pen": "Pen",
  "action.eraser": "Eraser",
  "action.hand": "Hand",
  "action.zoomOut": "Zoom drawing out",
  "action.zoomIn": "Zoom drawing in",
  "action.zoomReset": "Reset drawing zoom",
  "settings.darkInkColor.label": "Dark mode ink color",
  "settings.lightInkColor.label": "Light mode ink color",
  "settings.inkColor.description": "Six-digit hex color. Recolors all unsent ink when this app theme mode is active.",
  "settings.imageScale.label": "Image scale",
  "settings.imageScale.description": "Export percentage (default 50%). Applied before the fixed 2000 × 2000 pixel cap. Does not change the drawing surface.",
  "settings.showQuestion.label": "Show question",
  "settings.showQuestion.description": "Show the question on the drawing pad and include it in the image you send. Off by default.",
  "sheet.ariaLabel": "Drawing sheet",
  "sheet.referenceAlt": "Frozen question reference",
  "sheet.canvasAriaLabel": "Draw with a mouse or pen; pan with Hand or a right mouse drag",
  "sheet.toolsAriaLabel": "Drawing tools. {tool} selected.",
  "sheet.preparing": "Preparing drawing sheet…",
  "sheet.preparingQuestion": "Preparing the question…",
  "sheet.prepareFailed": "Could not prepare the drawing background. {detail} Close and reopen Draw to try again.",
  "sheet.prepareQuestionFailed": "Could not prepare the question. {detail} Turn Show question off and on to try again.",
  "sheet.zoomAriaLabel": "Zoom",
  "tool.pen": "Pen",
  "tool.eraser": "Eraser",
  "tool.hand": "Hand",
  "tool.undo": "Undo",
  "tool.clear": "Clear",
  "tool.zoomOut": "Zoom out",
  "tool.zoomIn": "Zoom in",
  "tool.resetZoom": "Reset zoom to 100%",
  "ref.problem": "Problem",
  "ref.probe": "Probe",
  "ref.recall": "Recall",
  "ref.prediction": "Prediction",
  "ref.check": "Check",
  "ref.explain": "Explain",
  "ref.question": "Question",
  "ref.dontKnow": "I don't know",
  "ref.other": "Other…",
  "ref.selectAll": " · select all that apply",
  "error.imageScaleRange": "Enter a percentage greater than 0 and at most 100.",
  "error.expectedImageScale": "Expected an imageScale setting.",
  "error.hexColor": "Use a six-digit hex color, for example #facc15.",
  "error.invalidSettings": "Invalid Drawing Pad settings.",
  "error.invalidSettingsRevision": "Invalid Drawing Pad settings revision.",
  "error.invalidShowQuestion": "Invalid Drawing Pad question setting.",
  "error.expectedColorSetting": "Expected exactly one darkInkColor or lightInkColor setting.",
  "error.requiresSessionView": "Drawing Pad requires a session view.",
  "error.missingSessionView": "This LearnHarness build does not expose the session view context required by Drawing Pad.",
  "error.sheetReset": "The captured drawing sheet was reset. Review the current input and submit again.",
  "error.canvasCreate": "Could not create the drawing canvas.",
  "error.canvasRead": "Could not read the drawing canvas.",
  "error.sheetHidden": "The drawing sheet is not visible.",
  "error.unavailableBrowser": "Drawing is unavailable in this browser.",
  "error.referenceHidden": "The question reference is not visible.",
  "error.captureReference": "Could not capture the complete question reference.",
  "error.noVisibleInk": "No visible ink could be captured. Your drawing has been kept.",
  "error.noVisibleInkResolution": "No visible ink could be captured at the export resolution. Your drawing has been kept.",
  "error.exportFailed": "Could not export your drawing. Your drawing has been kept.",
  "error.encodeFailed": "Could not encode your drawing. Your drawing has been kept.",
  "error.confirmPose": "Could not confirm the current practice problem. Your drawing has been kept.",
  "error.pluginDisabled": "Drawing Pad is disabled.",
  "error.invalidSessionId": "Expected a valid sessionId.",
  "error.revisionLimit": "Settings revision limit reached.",
  "error.fontStylesheet": "Could not inspect the font stylesheet {href}.",
  "error.fontLoad": "Could not load a reference font ({status}).",
  "error.fontEmpty": "A reference font was empty.",
  "error.fontEncode": "Could not encode a reference font.",
  "error.fontRead": "Could not read a reference font.",
  "error.sessionKindChanged": "Drawing session kind changed.",
} as const;

export type TranslationKey = keyof typeof en;

export const ru: Record<TranslationKey, string> = {
  windowTitle: "Планшет для рисования",
  "action.draw": "Рисовать",
  "action.drawUnsent": "Рисовать (не отправлено)",
  "action.undo": "Отменить рисунок",
  "action.togglePenEraser": "Переключить перо и ластик",
  "action.pen": "Перо",
  "action.eraser": "Ластик",
  "action.hand": "Рука",
  "action.zoomOut": "Уменьшить масштаб рисунка",
  "action.zoomIn": "Увеличить масштаб рисунка",
  "action.zoomReset": "Сбросить масштаб рисунка",
  "settings.darkInkColor.label": "Цвет пера (тёмная тема)",
  "settings.lightInkColor.label": "Цвет пера (светлая тема)",
  "settings.inkColor.description": "Шестизначный шестнадцатеричный цвет. Перекрашивает все неотправленные штрихи, когда активна эта тема.",
  "settings.imageScale.label": "Масштаб изображения",
  "settings.imageScale.description": "Процент при экспорте (по умолчанию 50 %). Применяется до ограничения 2000 × 2000 пикселей. Не влияет на область рисования.",
  "settings.showQuestion.label": "Показывать вопрос",
  "settings.showQuestion.description": "Показывать вопрос на планшете для рисования и включать его в отправляемое изображение. По умолчанию выключено.",
  "sheet.ariaLabel": "Лист для рисования",
  "sheet.referenceAlt": "Зафиксированный фрагмент вопроса",
  "sheet.canvasAriaLabel": "Рисуйте мышью или пером; перемещайте холст инструментом «Рука» или правой кнопкой мыши",
  "sheet.toolsAriaLabel": "Инструменты рисования. Выбран инструмент «{tool}».",
  "sheet.preparing": "Подготовка листа для рисования…",
  "sheet.preparingQuestion": "Подготовка вопроса…",
  "sheet.prepareFailed": "Не удалось подготовить фон для рисования. {detail} Закройте и снова откройте «Рисовать», чтобы повторить попытку.",
  "sheet.prepareQuestionFailed": "Не удалось подготовить вопрос. {detail} Выключите и снова включите «Показывать вопрос», чтобы повторить попытку.",
  "sheet.zoomAriaLabel": "Масштаб",
  "tool.pen": "Перо",
  "tool.eraser": "Ластик",
  "tool.hand": "Рука",
  "tool.undo": "Отменить",
  "tool.clear": "Очистить",
  "tool.zoomOut": "Уменьшить",
  "tool.zoomIn": "Увеличить",
  "tool.resetZoom": "Сбросить масштаб до 100 %",
  "ref.problem": "Задача",
  "ref.probe": "Проверка знаний",
  "ref.recall": "Повторение",
  "ref.prediction": "Прогноз",
  "ref.check": "Проверка",
  "ref.explain": "Объяснение",
  "ref.question": "Вопрос",
  "ref.dontKnow": "Не знаю",
  "ref.other": "Другое…",
  "ref.selectAll": " · выберите все подходящие варианты",
  "error.imageScaleRange": "Введите процент больше 0 и не больше 100.",
  "error.expectedImageScale": "Ожидался параметр imageScale.",
  "error.hexColor": "Используйте шестизначный шестнадцатеричный цвет, например #facc15.",
  "error.invalidSettings": "Некорректные настройки планшета для рисования.",
  "error.invalidSettingsRevision": "Некорректная версия настроек планшета для рисования.",
  "error.invalidShowQuestion": "Некорректная настройка показа вопроса в планшете для рисования.",
  "error.expectedColorSetting": "Ожидался ровно один параметр darkInkColor или lightInkColor.",
  "error.requiresSessionView": "Планшет для рисования работает только в окне занятия.",
  "error.missingSessionView": "Эта версия LearnHarness не предоставляет контекст занятия, необходимый для работы планшета для рисования.",
  "error.sheetReset": "Захваченный лист для рисования был сброшен. Проверьте текущий ввод и отправьте ещё раз.",
  "error.canvasCreate": "Не удалось создать холст для рисования.",
  "error.canvasRead": "Не удалось прочитать холст для рисования.",
  "error.sheetHidden": "Лист для рисования не отображается.",
  "error.unavailableBrowser": "Рисование недоступно в этом браузере.",
  "error.referenceHidden": "Фрагмент вопроса не отображается.",
  "error.captureReference": "Не удалось захватить весь фрагмент вопроса.",
  "error.noVisibleInk": "Не удалось захватить видимые штрихи. Ваш рисунок сохранён.",
  "error.noVisibleInkResolution": "При выбранном разрешении экспорта видимые штрихи не обнаружены. Ваш рисунок сохранён.",
  "error.exportFailed": "Не удалось экспортировать рисунок. Ваш рисунок сохранён.",
  "error.encodeFailed": "Не удалось закодировать рисунок. Ваш рисунок сохранён.",
  "error.confirmPose": "Не удалось подтвердить текущую задачу для практики. Ваш рисунок сохранён.",
  "error.pluginDisabled": "Планшет для рисования отключён.",
  "error.invalidSessionId": "Ожидался корректный идентификатор занятия (sessionId).",
  "error.revisionLimit": "Достигнут предел версий настроек.",
  "error.fontStylesheet": "Не удалось проверить таблицу стилей шрифтов {href}.",
  "error.fontLoad": "Не удалось загрузить шрифт для фрагмента вопроса ({status}).",
  "error.fontEmpty": "Загруженный шрифт для фрагмента вопроса оказался пустым.",
  "error.fontEncode": "Не удалось закодировать шрифт для фрагмента вопроса.",
  "error.fontRead": "Не удалось прочитать шрифт для фрагмента вопроса.",
  "error.sessionKindChanged": "Тип занятия для рисования изменился.",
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

export function formatNumber(ctx: HasI18n | undefined, value: number, options?: Intl.NumberFormatOptions): string {
  if (typeof ctx?.i18n?.formatNumber === "function") return ctx.i18n.formatNumber(value, options);
  return new Intl.NumberFormat(resolveLocale(ctx) === "ru" ? "ru-RU" : "en-US", options).format(value);
}

export function formatDate(ctx: HasI18n | undefined, value: Date | number | string, options?: Intl.DateTimeFormatOptions): string {
  if (typeof ctx?.i18n?.formatDate === "function") return ctx.i18n.formatDate(value, options);
  return new Intl.DateTimeFormat(resolveLocale(ctx) === "ru" ? "ru-RU" : "en-US", options).format(new Date(value));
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
