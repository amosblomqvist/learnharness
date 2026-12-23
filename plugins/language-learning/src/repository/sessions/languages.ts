const names = new Intl.DisplayNames(["en"], { type: "language", fallback: "none" });

/** Base codes only: ISO 639-1, or a 3-letter code where no 2-letter one exists.
 * The runtime's CLDR data canonicalizes 3-letter aliases ("spa" → "es"), so a
 * code is accepted only when it is already canonical and has a known name. */
export function languageError(code: unknown): string | undefined {
  if (typeof code !== "string" || !/^[a-z]{2,3}$/.test(code)) return "Use a 2- or 3-letter base language code, like es or yue.";
  let canonical: string | undefined;
  try { canonical = Intl.getCanonicalLocales(code)[0]; } catch { return "Unknown language code."; }
  if (canonical !== code) return `Use "${canonical}" for this language.`;
  if (!names.of(code) || code === "und" || code === "mis" || code === "mul" || code === "zxx") return "Unknown language code.";
  return undefined;
}

export function languageName(code: string): string {
  return names.of(code) ?? code;
}

interface LanguageEntry { code: string; name: string }

let every: readonly LanguageEntry[] | undefined;

/** Every language the runtime can name, by name. Each code passes languageError, so the list
 * changes with the runtime's CLDR data exactly as the setting's check does. Built once, on first use. */
export function allLanguages(): readonly LanguageEntry[] {
  if (every) return every;
  const letters = "abcdefghijklmnopqrstuvwxyz";
  const found: LanguageEntry[] = [];
  for (const a of letters) for (const b of letters) {
    for (const code of [a + b, ...[...letters].map(c => a + b + c)]) {
      if (languageError(code) === undefined) found.push({ code, name: languageName(code) });
    }
  }
  every = found.sort((x, y) => x.name.localeCompare(y.name, "en") || x.code.localeCompare(y.code));
  return every;
}

/** The languages matching a query, best first: exact code, name start, a later word's start, then anywhere
 * in the name. An empty query matches all. Picked codes are left out. */
export function searchLanguages(query: string, picked: readonly string[]): LanguageEntry[] {
  const q = query.trim().toLowerCase();
  const left = allLanguages().filter(language => !picked.includes(language.code));
  if (!q) return left;
  const rank = ({ code, name }: LanguageEntry) => {
    const lower = name.toLowerCase();
    if (code === q) return 0;
    if (lower.startsWith(q)) return 1;
    if (lower.split(/[\s(),-]+/).some(word => word.startsWith(q))) return 2;
    if (lower.includes(q)) return 3;
    return undefined;
  };
  return left
    .map(language => ({ language, rank: rank(language) }))
    .filter((entry): entry is { language: LanguageEntry; rank: number } => entry.rank !== undefined)
    .sort((x, y) => x.rank - y.rank)
    .map(entry => entry.language);
}
