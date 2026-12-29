/** The language profiles and the facts of the scripts they are written in, in one module. The code
 * rules (spacedScript, mixedScripts, markFold, slotProblem, textDirection) read their script facts from here. No Node
 * imports: the picker and the cards use this module in the browser. */

/** The facts of one script, by its ISO 15924 code. A code that names one Unicode script ("Latn", "Hani") matches its
 * letters with \p{Script=<code>}. A writing system of several scripts ("Jpan", "Kore", "Hans", "Hant") is listed for its
 * spacing only. */
interface ScriptFacts {
  /** Whether words are written with spaces between them. */
  spaces: boolean;
  direction: "ltr" | "rtl";
  /** The marks that are optional reading aids in this script, as the body of a character class
   * (dropped by markFold wherever they stand). */
  optionalMarks?: string;
  /** Combining marks that are stress marks on this script's letters, and its vowels, as character class bodies: a mark
   * after any letter of the script is dropped, and a precomposed vowel with one is read as its vowel. */
  stressMarks?: { marks: string; vowels: string };
  /** The group mixedScripts counts the script's letters in: "CJK" for Han, the kana, Hangul and bopomofo, which one
   * word may mix; else its own code. Absent: its letters count with every unlisted script, as "other". */
  writingSystem?: string;
  /** For a writing system of several scripts: the Unicode scripts it is made of. */
  combines?: readonly string[];
}

const ltr = (spaces: boolean, writingSystem?: string): ScriptFacts => ({ spaces, direction: "ltr", ...(writingSystem ? { writingSystem } : {}) });

/** The scripts the code knows. A script not listed is written with spaces, left to right, with no optional marks. */
export const SCRIPT_FACTS: Readonly<Record<string, ScriptFacts>> = {
  Latn: ltr(true, "Latn"),
  Cyrl: { ...ltr(true, "Cyrl"),
    // A combining acute or grave; the Cyrillic vowels (а е ё и о у ы э ю я і ї є ѣ ѵ, both cases). NFC composes a
    // grave on е or и into ѐ or ѝ. A consonant with an acute that NFC composes, such as ѓ or ќ, stays a letter.
    stressMarks: { marks: "̀́", vowels: "аеёиоуыэюяіїєѣѵАЕЁИОУЫЭЮЯІЇЄѢѴ" } },
  Grek: ltr(true, "Grek"),
  // Arabic vowel marks with shadda and sukun (U+064B–U+0652, U+0656–U+065E; hamza above and below, U+0654–U+0655, and
  // madda stay), the superscript alef (U+0670) and the tatweel (U+0640).
  Arab: { spaces: true, direction: "rtl", writingSystem: "Arab", optionalMarks: "ً-ْٖ-ٰٞـ" },
  // Hebrew points and cantillation (U+0591–U+05C7, marks only).
  Hebr: { spaces: true, direction: "rtl", writingSystem: "Hebr", optionalMarks: "֑-ׇֽֿׁׂׅׄ" },
  Syrc: { spaces: true, direction: "rtl" },
  Thaa: { spaces: true, direction: "rtl" },
  Nkoo: { spaces: true, direction: "rtl" },
  Adlm: { spaces: true, direction: "rtl" },
  Deva: ltr(true, "Deva"), Beng: ltr(true, "Beng"), Armn: ltr(true, "Armn"), Geor: ltr(true, "Geor"), Ethi: ltr(true, "Ethi"),
  Taml: ltr(true, "Taml"), Telu: ltr(true, "Telu"), Knda: ltr(true, "Knda"), Mlym: ltr(true, "Mlym"), Gujr: ltr(true, "Gujr"),
  Guru: ltr(true, "Guru"), Orya: ltr(true, "Orya"), Sinh: ltr(true, "Sinh"), Tibt: ltr(true, "Tibt"),
  Thai: ltr(false, "Thai"), Laoo: ltr(false, "Laoo"), Khmr: ltr(false, "Khmr"), Mymr: ltr(false, "Mymr"),
  Hani: ltr(false, "CJK"),
  // Kana written alone (Ainu in katakana, a children's text in hiragana) puts spaces between words; Japanese ("Jpan")
  // does not. Bopomofo stands beside Han characters, and "Hant" carries the spacing.
  Hira: ltr(true, "CJK"), Kana: ltr(true, "CJK"), Bopo: ltr(true, "CJK"), Hang: ltr(true, "CJK"),
  Hans: { ...ltr(false), combines: ["Hani"] }, Hant: { ...ltr(false), combines: ["Hani", "Bopo"] },
  Jpan: { ...ltr(false), combines: ["Hani", "Hira", "Kana"] }, Kore: { ...ltr(true), combines: ["Hang", "Hani"] },
};

/** Every invisible format character (\p{Cf}: zero-width joiners and spaces, soft hyphens, direction marks) is an optional
 * mark in every script. */
export const FORMAT_MARKS = "\\p{Cf}";

/** The facts of a script, or the defaults for one not listed (spaces, left to right, no optional marks). */
export function scriptFacts(code: string): ScriptFacts {
  return SCRIPT_FACTS[code] ?? { spaces: true, direction: "ltr" };
}

/** The main script of a language, by its ISO 15924 code: its profile's script, else the one the runtime's likely-subtags
 * data gives ("" when it gives none). */
export function languageScript(language: string): string {
  const profile = profileOf(language);
  if (profile) return profile.script;
  try { return new Intl.Locale(language).maximize().script ?? ""; } catch { return ""; }
}

/** The Unicode scripts of the table (not the writing systems of several), in table order. */
export const UNICODE_SCRIPTS = Object.entries(SCRIPT_FACTS).filter(([, facts]) => !facts.combines).map(([code]) => code);

/** One region of a language: its ISO 3166 code, its name as the picker and the tutor's line give it, and a line
 * the tutor gets beside the region line. */
export interface Region { code: string; name: string; note?: string }

/** What the plugin knows about one supported language. `block` is the language's own section of the tutor's prompt
 * and of the background check's input, with `{language}` for its name. */
export interface LanguageProfile {
  code: string;
  /** Its main script, by ISO 15924 code: a key of SCRIPT_FACTS. */
  script: string;
  /** The pronunciation notation the tutor writes. */
  notation: string;
  block: string;
  regions: readonly Region[];
}

const block = (...lines: string[]) => ["## {language}: notation and spelling", ...lines.map(line => `- ${line}`)].join("\n") + "\n";

/** The twelve supported languages, by base code, in the documentation's order. */
export const PROFILES: Readonly<Record<string, LanguageProfile>> = {
  zh: { code: "zh", script: "Hans", notation: "pinyin with tone marks",
    block: block(
      "Pronunciation: pinyin with tone marks, such as 碗 (wǎn). Write tones as marks, never as numbers (wan3).",
      "Write simplified characters unless the learner uses traditional ones.",
      "A wrong tone or a wrong character is a mistake. 吧 for 把 is a slip on 把.",
      "Measure words such as 碗 and 个 are items only when a question is about them."),
    regions: [{ code: "CN", name: "Mainland China" }, { code: "TW", name: "Taiwan", note: "Write traditional characters." }] },
  de: { code: "de", script: "Latn", notation: "IPA",
    block: block(
      "Pronunciation: IPA, such as Straße (ˈʃtʁaːsə).",
      "Right, and a spelling: ae, oe, ue for ä, ö, ü, and ss for ß (\"schoen\", \"gross\").",
      "Partly right: a noun without its capital; \"schon\" for schön, which is another word (\"already\").",
      "A noun is saved with its article. A bare noun is the saved noun."),
    regions: [] },
  es: { code: "es", script: "Latn", notation: "IPA",
    block: block(
      "Pronunciation: IPA, such as café (kaˈfe).",
      "Partly right: a missing or wrong accent (\"cafe\"). When it makes another word, name it: el is \"the\", él is \"he\".",
      "A noun is saved with its article."),
    regions: [{ code: "ES", name: "Spain" }, { code: "MX", name: "Mexico" }] },
  fr: { code: "fr", script: "Latn", notation: "IPA",
    block: block(
      "Pronunciation: IPA, such as croissant (kʁwa.sɑ̃).",
      "Right, and a spelling: oe for œ (\"coeur\").",
      "Partly right: a missing accent; name the other word it makes: sur is \"on\", sûr is \"sure\".",
      "\"une café\" is partly right on café, fix \"un café\". The article is no item of its own."),
    regions: [] },
  it: { code: "it", script: "Latn", notation: "IPA",
    block: block(
      "Pronunciation: IPA, such as caffè (kafˈfɛ).",
      "Right, and a spelling: an apostrophe for an accent (\"perche'\").",
      "Partly right: a missing accent (e is \"and\", è is \"is\"); a single or double consonant (pena is \"pain\", penna is \"pen\").",
      "\"l'amico\" and \"amico\" are one word."),
    regions: [] },
  pt: { code: "pt", script: "Latn", notation: "IPA",
    block: block(
      "Pronunciation: IPA, such as avó (aˈvɔ).",
      "Partly right: a missing or wrong accent; name the other word: avó is \"grandmother\", avô is \"grandfather\".",
      "A noun is saved with its article. \"na casa\" and \"do pão\" are forms of a casa and o pão."),
    regions: [{ code: "BR", name: "Brazil" }, { code: "PT", name: "Portugal" }] },
  ru: { code: "ru", script: "Cyrl", notation: "the word with a stress mark",
    block: block(
      "Pronunciation: the Cyrillic word with a stress mark, such as молоко́. No Latin letters.",
      "Right, and a spelling: е for ё, unless that makes another word (все is \"everyone\", всё is \"everything\").",
      "Stress marks are reading aids. A missing ь or й is partly right. A Latin letter inside the word is partly right."),
    regions: [] },
  tr: { code: "tr", script: "Latn", notation: "IPA",
    block: block(
      "Pronunciation: IPA, such as çocuk (tʃoˈdʒuk).",
      "Partly right: a missing ç ş ğ ö ü ı, and I typed for İ (\"Istanbul\").",
      "A negative is a form of its verb: \"kalmadı\" goes on kalmak."),
    regions: [] },
  ar: { code: "ar", script: "Arab", notation: "transliteration",
    block: block(
      "Pronunciation: a standard transliteration with ā ī ū, ḥ ṣ ḍ ṭ ẓ, ʿ for ʿayn and ʾ for hamza, such as kitāb.",
      "Right: a word written without vowel marks, or with them; a tatweel is no letter.",
      "Partly right: a missing hamza (اريد for أريد); ه for ة; ي for ى."),
    regions: [] },
  hi: { code: "hi", script: "Deva", notation: "IAST",
    block: block(
      "Pronunciation: IAST, such as kitāb.",
      "Right, and a spelling: a missing nukta (जरूर), anusvara for chandrabindu (मां), the nasal conjunct.",
      "Partly right: a long or short vowel sign (दिजिए for दीजिए).",
      "Romanised Hindi is partly right, except by ear."),
    regions: [] },
  ja: { code: "ja", script: "Jpan", notation: "kana in brackets",
    block: block(
      "Pronunciation: the kana reading in brackets, such as 食べた (たべた). No line for a word written only in kana.",
      "Right, and a spelling: kana for a kanji word (ねこ for 猫).",
      "Partly right: a missing dakuten (てす for です). Romaji is partly right, except by ear.",
      "Particles and endings (を, で, ます) are items only when a question is about them."),
    regions: [] },
  ko: { code: "ko", script: "Kore", notation: "Revised Romanization",
    block: block(
      "Pronunciation: Revised Romanization, such as juseyo.",
      "Partly right: a spacing slip (세명 for 세 명) and the wrong number form (셋 명 for 세 명).",
      "드시다 is its own word beside 먹다. 주세요 taught as a phrase is its own expression beside 주다.",
      "Counters and 이다 are items only when a question is about them."),
    regions: [] },
};

/** The line that ends a language's block when the learner picked a region,
 * with `{region}` (the region's name) to fill in. */
export const REGION_LINE = "Use the words and spellings of {region}. When the learner uses a word from another standard, say which standard it belongs to and give the word used in {region}.";

/** A profile's block, with the region line and the region's note at its end when the region is one the profile lists.
 * `{language}` is left for the caller to fill in. */
export function profileBlock(profile: LanguageProfile, regionCode?: string): string {
  const region = regionCode === undefined ? undefined : profile.regions.find(entry => entry.code === regionCode);
  if (!region) return profile.block;
  const lines = [REGION_LINE.replaceAll("{region}", region.name), ...(region.note ? [region.note] : [])];
  return profile.block + lines.map(line => `- ${line}\n`).join("");
}

/** The profile of a base code, or null for a language outside the twelve. */
export function profileOf(code: string): LanguageProfile | null {
  return Object.hasOwn(PROFILES, code) ? PROFILES[code]! : null;
}

/** True for the twelve supported languages; any other is "Not tested". */
export function supported(code: string): boolean {
  return profileOf(code) !== null;
}
