import type { PluginI18n } from "learnharness-plugin-api";

export type Locale = "en" | "ru";

/** Plugin-owned dictionaries. English values match the original source text verbatim
 * so existing unit tests pass unchanged. */
export const messages: Record<Locale, Record<string, string>> = {
  en: {
    "editor.answerRequired": "Coding answers must be strings.",
    "editor.ariaAnswer": "Code answer",
    "editor.ariaSubmitted": "Submitted code",
    "editor.plainText": "Plain text",
    "editor.loadingHighlighting": "Loading highlighting…",
    "diagnostics.syntaxProblem": "Syntax problem.",
    "tests.passed": "Tests passed",
    "tests.failed": "Tests failed",
    "tests.error": "Could not run tests",
    "tests.output": "Test output",
    "tests.hideOutput": "Hide test output",
    "tests.stdout": "Stdout",
    "tests.stderr": "Stderr",
    "tests.truncated": "{label} truncated at 64 KiB.",
    "tests.unavailable": "Saved test result is unavailable.",
    "solution.title": "Model solution",
    "solution.hide": "Hide model solution",
  },
  ru: {
    "editor.answerRequired": "Ответ с кодом должен быть строкой.",
    "editor.ariaAnswer": "Ответ с кодом",
    "editor.ariaSubmitted": "Отправленный код",
    "editor.plainText": "Обычный текст",
    "editor.loadingHighlighting": "Загрузка подсветки…",
    "diagnostics.syntaxProblem": "Синтаксическая ошибка.",
    "tests.passed": "Тесты пройдены",
    "tests.failed": "Тесты не пройдены",
    "tests.error": "Не удалось запустить тесты",
    "tests.output": "Вывод тестов",
    "tests.hideOutput": "Скрыть вывод тестов",
    "tests.stdout": "Вывод (stdout)",
    "tests.stderr": "Ошибки (stderr)",
    "tests.truncated": "{label}: усечено на границе 64 КиБ.",
    "tests.unavailable": "Сохранённый результат тестов недоступен.",
    "solution.title": "Эталонное решение",
    "solution.hide": "Скрыть эталонное решение",
  },
};

export function resolveLocale(i18n?: Partial<PluginI18n> | null): Locale {
  return i18n?.locale === "ru" ? "ru" : "en";
}

function interpolate(template: string, values?: Record<string, string | number>): string {
  if (!values) return template;
  return template.replace(/\{(\w+)\}/g, (_, key: string) =>
    values[key] === undefined ? `{${key}}` : String(values[key]),
  );
}

export interface Translator {
  readonly locale: Locale;
  t(key: string, values?: Record<string, string | number>): string;
  formatNumber(value: number, options?: Intl.NumberFormatOptions): string;
  plural(count: number, forms: { one: string; few?: string; many?: string; other: string }): string;
  onChange(listener: (locale: Locale) => void): () => void;
}

export function createTranslator(i18n?: Partial<PluginI18n> | null): Translator {
  const getLocale = () => resolveLocale(i18n);
  return {
    get locale() {
      return getLocale();
    },
    t(key, values) {
      const lang = getLocale();
      const template = messages[lang][key] ?? messages.en[key] ?? key;
      return interpolate(template, values);
    },
    formatNumber(value, options) {
      const lang = getLocale();
      if (i18n?.locale === lang && typeof i18n.formatNumber === "function") {
        return i18n.formatNumber(value, options);
      }
      return new Intl.NumberFormat(lang === "ru" ? "ru" : undefined, options).format(value);
    },
    plural(count, forms) {
      const lang = getLocale();
      if (i18n?.locale === lang && typeof i18n.plural === "function") {
        return i18n.plural(count, forms);
      }
      const rule = new Intl.PluralRules(lang).select(Math.abs(count));
      return forms[rule as keyof typeof forms] ?? forms.other;
    },
    onChange(listener) {
      if (typeof i18n?.onChange === "function") {
        return i18n.onChange(listener);
      }
      return () => {};
    },
  };
}
