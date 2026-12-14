// GENERATED FILE - do not hand-edit. Worker-side translation subset for Rich code blocks.
// Functions cannot cross postMessage, so the TeX worker embeds its own EN/RU copies of
// the seven keys it can reach (source limits, resource invariant, diagnostics wrappers).
// Values mirror messages/{en,ru}.json pluginRichCodeBlocks.* byte-for-byte; drift guards pin them.
import type { Translate } from "learnharness-plugin-api";

/** EN mirror of the worker-reachable subset. */
const workerEn: Record<string, string> = {
  "limits.sourceExceedsKiB": "{language} source exceeds the {limit} KiB limit.",
  "limits.emptySource": "Empty {language} source.",
  "limits.svgTooLarge": "Rendered SVG exceeds the 2 MiB limit.",
  "tex.resourcesLocal": "TeX resources must be local plugin assets.",
  "diagnostics.renderingFailed": "TeX rendering failed.",
  "diagnostics.lineContext": " Line {line}: {source}",
  "diagnostics.compilationFailed": "TeX compilation failed: {details}",
};

/** RU mirror of the worker-reachable subset (Google-locked RCB rounds). */
const workerRu: Record<string, string> = {
  "limits.sourceExceedsKiB": "Исходный код {language} превышает ограничение в {limit} КиБ.",
  "limits.emptySource": "Пустой исходный код {language}.",
  "limits.svgTooLarge": "Отрисованный SVG превышает ограничение в 2 МиБ.",
  "tex.resourcesLocal": "Ресурсы TeX должны быть локальными файлами плагина.",
  "diagnostics.renderingFailed": "Ошибка отрисовки TeX.",
  "diagnostics.lineContext": " Строка {line}: {source}",
  "diagnostics.compilationFailed": "Ошибка компиляции TeX: {details}",
};

function interpolate(template: string, values?: Record<string, unknown>): string {
  if (!values) return template;
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = values[name];
    return value === undefined ? whole : String(value);
  });
}

/** Locale selector with delta semantics: anything non-RU resolves to the EN mirror. */
export function workerTranslate(locale: string): Translate {
  const table = locale === "ru" ? workerRu : workerEn;
  return (key, values) => {
    const tpl = table[key];
    if (tpl === undefined) return key;
    return interpolate(tpl, values);
  };
}
