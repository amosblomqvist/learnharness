import type { AppLocale } from "../core/settings.ts";

const en = {
	"settings.title": "Settings",
	"settings.providers": "Providers",
	"settings.agent": "Agent",
	"settings.appearance": "Appearance",
	"settings.graph": "Graph",
	"settings.keyboard": "Keyboard",
	"settings.general": "General",
	"settings.language": "Interface language",
	"settings.languageHint": "Choose the language used by the application interface.",
	"settings.learningLanguage": "Learning language",
	"settings.learningLanguageHint": "Lessons, practice, side questions, research and generated materials use this language.",
	"settings.english": "English",
	"settings.russian": "Русский",
	"settings.storedOnDevice": "Stored on this device",
	"settings.autoUpdates": "Automatic updates",
	"settings.version": "Version",
	"common.close": "Close",
	"common.cancel": "Cancel",
	"common.save": "Save",
	"common.loading": "Loading…",
	"common.retry": "Try again",
	"common.unknown": "unknown",
	"sidebar.open": "Open sidebar",
	"sidebar.close": "Close sidebar",
	"sidebar.sessions": "Sessions",
	"sidebar.newSession": "New session",
	"sidebar.backgroundAgents": "Background agents",
	"sidebar.home": "Home",
	"sidebar.teaching": "Teaching",
	"sidebar.all": "All",
	"sidebar.search": "Search sessions",
	"sidebar.searchPlaceholder": "Search…",
	"sidebar.addFolder": "Add folder",
	"sidebar.settings": "Settings",
	"sidebar.loading": "Loading…",
	"sidebar.noMatch": "No sessions match.",
	"sidebar.noSessions": "No sessions yet.",
	"home.teach": "Teach",
	"home.practice": "Practice",
	"home.graph": "Knowledge graph",
	"home.start": "Start a session",
	"home.placeholder": "What do you want to understand?",
	"home.setupModels": "Set up your models",
	"home.startSession": "Start session",
	"home.practicePlaceholder": "What do you want to practice?",
	"home.learnPlaceholder": "What do you want to learn?",
	"chat.send": "Send",
	"chat.stop": "Stop",
	"chat.thinking": "Thinking",
	"practice.next": "Next problem",
	"practice.submit": "Submit",
	"graph.sources": "Sources",
	"graph.chains": "Chains",
	"graph.extract": "Extract files",
	"dialog.delete": "Delete",
	"dialog.confirm": "Confirm",
	"errors.settingsLoad": "Settings could not be loaded — refresh to retry.",
	"errors.settingsSave": "Could not save settings. Try again.",
	"updates.check": "Check for updates",
	"updates.checking": "Checking for updates…",
	"updates.download": "Downloading an update…",
	"updates.restart": "Restart",
	"updates.releaseNotes": "Release notes",
	"updates.autoHint": "Check at startup and every 24 hours.",
} as const;

type TranslationKey = keyof typeof en;
type Dictionary = Partial<Record<TranslationKey, string>>;

const ru: Dictionary = {
	"settings.title": "Настройки",
	"settings.providers": "Провайдеры",
	"settings.agent": "Агент",
	"settings.appearance": "Внешний вид",
	"settings.graph": "Граф знаний",
	"settings.keyboard": "Клавиатура",
	"settings.general": "Общие",
	"settings.language": "Язык интерфейса",
	"settings.languageHint": "Язык интерфейса приложения.",
	"settings.learningLanguage": "Язык обучения",
	"settings.learningLanguageHint": "На этом языке проходят уроки, практика, дополнительные вопросы, исследования и создаются учебные материалы.",
	"settings.english": "English",
	"settings.russian": "Русский",
	"settings.storedOnDevice": "Сохраняется на этом устройстве",
	"settings.autoUpdates": "Автоматические обновления",
	"settings.version": "Версия",
	"common.close": "Закрыть",
	"common.cancel": "Отмена",
	"common.save": "Сохранить",
	"common.loading": "Загрузка…",
	"common.retry": "Повторить",
	"common.unknown": "неизвестно",
	"sidebar.open": "Открыть боковую панель",
	"sidebar.close": "Закрыть боковую панель",
	"sidebar.sessions": "Занятия",
	"sidebar.newSession": "Новое занятие",
	"sidebar.backgroundAgents": "Фоновые агенты",
	"sidebar.home": "Главная",
	"sidebar.teaching": "Обучение",
	"sidebar.all": "Все",
	"sidebar.search": "Поиск занятий",
	"sidebar.searchPlaceholder": "Поиск…",
	"sidebar.addFolder": "Добавить папку",
	"sidebar.settings": "Настройки",
	"sidebar.loading": "Загрузка…",
	"sidebar.noMatch": "Подходящих занятий нет.",
	"sidebar.noSessions": "Занятий пока нет.",
	"home.teach": "Обучение",
	"home.practice": "Практика",
	"home.graph": "Граф знаний",
	"home.start": "Начать занятие",
	"home.placeholder": "Что вы хотите понять?",
	"home.setupModels": "Настроить модели",
	"home.startSession": "Начать занятие",
	"home.practicePlaceholder": "Что вы хотите практиковать?",
	"home.learnPlaceholder": "Что вы хотите изучить?",
	"chat.send": "Отправить",
	"chat.stop": "Остановить",
	"chat.thinking": "Размышление",
	"practice.next": "Следующая задача",
	"practice.submit": "Отправить",
	"graph.sources": "Источники",
	"graph.chains": "Цепочки",
	"graph.extract": "Извлечь файлы",
	"dialog.delete": "Удалить",
	"dialog.confirm": "Подтвердить",
	"errors.settingsLoad": "Не удалось загрузить настройки — обновите страницу и повторите попытку.",
	"errors.settingsSave": "Не удалось сохранить настройки. Повторите попытку.",
	"updates.check": "Проверить обновления",
	"updates.checking": "Проверка обновлений…",
	"updates.download": "Загрузка обновления…",
	"updates.restart": "Перезапустить",
	"updates.releaseNotes": "Примечания к выпуску",
	"updates.autoHint": "Проверять при запуске и каждые 24 часа.",
};

export type I18nKey = TranslationKey;
export const DEFAULT_LOCALE: AppLocale = "en";

export function translateKey(locale: AppLocale, key: string, values?: Record<string, string | number>): string {
	let result = (locale === "ru" ? (ru as Record<string, string | undefined>)[key] : undefined) ?? (en as Record<string, string>)[key] ?? key;
	if (!values) return result;
	return Object.entries(values).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), result);
}

export function translate(locale: AppLocale, key: TranslationKey, values?: Record<string, string | number>): string {
	return translateKey(locale, key, values);
}

export function formatDate(value: Date | number | string, locale: AppLocale, options?: Intl.DateTimeFormatOptions): string {
	return new Intl.DateTimeFormat(locale === "ru" ? "ru-RU" : "en-US", options).format(new Date(value));
}

export function formatNumber(value: number, locale: AppLocale, options?: Intl.NumberFormatOptions): string {
	return new Intl.NumberFormat(locale === "ru" ? "ru-RU" : "en-US", options).format(value);
}

export function plural(locale: AppLocale, count: number, forms: { one: string; few?: string; many?: string; other: string }): string {
	const category = new Intl.PluralRules(locale === "ru" ? "ru-RU" : "en-US").select(count);
	return forms[category as keyof typeof forms] ?? forms.other;
}
