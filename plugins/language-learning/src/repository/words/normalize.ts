import { FORMAT_MARKS, SCRIPT_FACTS, UNICODE_SCRIPTS, languageScript, scriptFacts } from "../sessions/language-profiles.ts";

/** Text with each run of whitespace as one space, trimmed. */
export const squash = (text: string) => text.replace(/\s+/g, " ").trim();

/** The gap marker in a paired phrase ("一…就"). */
export const GAP = "…";

/** "...", "…", "……" or "⋯", with or without spaces around it. Run after NFKC, which turns "…" into "...". */
const GAP_MARKERS = /\s*(?:\.{3,}|[…⋯]+)\s*/gu;
const CURLY_APOSTROPHES = /[‘’ʼ]/gu;

/** The identity key. NFKC, locale-aware lower case, whitespace collapsed, curly apostrophes as "'",
 * every gap marker as one "…" with no spaces around it, no leading or trailing "…". Accents stay. */
export function formKey(form: string, language: string): string {
  const key = form.normalize("NFKC").replace(CURLY_APOSTROPHES, "'").replace(GAP_MARKERS, GAP).replace(/\s+/gu, " ").trim()
    .toLocaleLowerCase(language);
  return trimGaps(key);
}

function trimGaps(text: string): string {
  let out = text;
  while (out.startsWith(GAP)) out = out.slice(GAP.length).trim();
  while (out.endsWith(GAP)) out = out.slice(0, -GAP.length).trim();
  return out;
}

/** The form as stored and shown: NFC, trimmed, whitespace collapsed, each gap marker written "…". */
export function displayForm(form: string): string {
  return form.normalize("NFC").replace(GAP_MARKERS, GAP).replace(/\s+/gu, " ").trim();
}

/** The language's main script (read from the language profiles' script facts). */
function script(language: string): string {
  return languageScript(language);
}

/** True when the language's script puts spaces between words. */
export function spacedScript(language: string): boolean {
  return scriptFacts(script(language)).spaces;
}

/** The fixed words of a key: split on "…", and on spaces in scripts written with spaces. */
export function parts(key: string, language: string): string[] {
  const pieces = key.split(GAP).map(p => p.trim()).filter(Boolean);
  return spacedScript(language) ? pieces.flatMap(p => p.split(" ").filter(Boolean)) : pieces;
}

const SLOT_SIGNS = /[+/[\](){}<>~_=*]/u;

/** The slot in a form ("把 + O + V"), or null when it has none. A slot is one of + / [ ] ( ) { } < > ~ _ = *,
 * or, for a language not written in Latin letters, any Latin letter. A digit is never a slot
 * ("2人", "3인분"). Returns the character found. */
export function slotProblem(form: string, language: string): string | null {
  const text = form.normalize("NFKC");
  const sign = text.match(SLOT_SIGNS);
  if (sign) return sign[0];
  if (script(language) !== "Latn") {
    const latin = text.match(/\p{Script=Latin}/u);
    if (latin) return latin[0];
  }
  return null;
}

/** True when the language is not written in Latin letters and the text is: it has letters, and every one is
 * Latin (pinyin or another romanization; the code cannot tell it from a meaning typed in Latin letters). */
export function romanized(text: string, language: string): boolean {
  const letters = text.normalize("NFKC").match(/\p{L}/gu) ?? [];
  return script(language) !== "Latn" && letters.length > 0 && letters.every(letter => /\p{Script=Latin}/u.test(letter));
}

/** Scripts written together in one word of one language share a group in the script facts: Japanese mixes kanji and
 * both kana, Korean may mix hangul and hanja, and Chinese may carry bopomofo (all "CJK"). */
const SCRIPT_TESTS = UNICODE_SCRIPTS.flatMap(code => {
  const group = SCRIPT_FACTS[code]!.writingSystem;
  return group ? [[group, new RegExp(`\\p{Script=${code}}`, "u")] as const] : [];
});

/** True when the letters of a text come from more than one script, counting kanji,
 * kana, hangul and bopomofo as one ("молокo" with a Latin o; 食べる is one). */
export function mixedScripts(text: string): boolean {
  const found = new Set<string>();
  for (const letter of text.normalize("NFKC").match(/\p{L}/gu) ?? []) {
    found.add(SCRIPT_TESTS.find(([, test]) => test.test(letter))?.[0] ?? "Other");
  }
  return found.size > 1;
}

/** The same key with combining accents removed, for near-candidate search only. */
export function accentFree(key: string): string {
  return key.normalize("NFD").replace(/\p{M}+/gu, "").normalize("NFC");
}

/** The sentences of a text, split after each sentence end (。！？.!?), as written: the dictogloss passage's sentences,
 * and the sentence a split named form must stand in. */
export function passageSentences(text: string): string[] {
  return text.split(/(?<=[。！？.!?])/u).map(sentence => sentence.trim()).filter(sentence => /[\p{L}\p{N}]/u.test(sentence));
}

/** Marks that are optional reading aids in their script, dropped by markFold wherever they stand: the
 * optional marks of every script in the script facts (Hebrew points, Arabic vowel marks with shadda and sukun, the
 * superscript alef, the tatweel), and every invisible format character. */
const OPTIONAL_MARKS = new RegExp(`[${Object.values(SCRIPT_FACTS).map(facts => facts.optionalMarks ?? "").join("")}${FORMAT_MARKS}]`, "u");
/** The scripts with stress marks (Cyrillic: a combining acute or grave), each with a test for its letters, its marks and
 * its vowels. NFC composes a grave on е or и into ѐ or ѝ, which markFold takes apart to drop the stress mark. */
const STRESSED = UNICODE_SCRIPTS.flatMap(code => {
  const stress = SCRIPT_FACTS[code]!.stressMarks;
  return stress ? [{ letter: new RegExp(`\\p{Script=${code}}`, "u"), mark: new RegExp(`[${stress.marks}]`, "u"), vowel: new RegExp(`[${stress.vowels}]`, "u") }] : [];
});
const MARK = /\p{M}/u;

/** A precomposed Cyrillic vowel with a stress mark (ѐ, ѝ), as its vowel; any other character as it is. */
function unstressedVowel(char: string): string {
  const stress = STRESSED.find(({ letter }) => letter.test(char));
  if (!stress) return char;
  const [vowel, mark, ...rest] = char.normalize("NFD");
  return vowel && mark && rest.length === 0 && stress.vowel.test(vowel) && stress.mark.test(mark) ? vowel : char;
}

/** The same text, in NFC, with the marks that are optional reading aids in their script dropped:
 * Arabic and Hebrew vowel points, the tatweel, invisible format characters, and a combining acute or grave on a Cyrillic
 * letter (a stress mark, also in a precomposed vowel such as ѐ or ѝ; a precomposed consonant such as ѓ stays). Everything else counts as a letter and stays: accents,
 * umlauts, ё, й, the Greek tonos, dakuten, Turkish letters, hamza, Devanagari vowel signs, nukta and nasal marks, pinyin
 * tone marks. */
export function markFold(text: string): string {
  let out = "";
  let base = "";
  for (const composed of text.normalize("NFC")) {
    const char = unstressedVowel(composed);
    if (OPTIONAL_MARKS.test(char)) continue;
    if (MARK.test(char)) {
      if (STRESSED.some(({ letter, mark }) => mark.test(char) && letter.test(base))) continue;
    } else base = char;
    out += char;
  }
  return out.normalize("NFC");
}

/** The text without punctuation and symbols at its ends ("¿cuánto es?" → "cuánto es"),
 * for comparing forms only; keys stay as stored. An apostrophe stays: it can stand for an accent ("perche'") or an
 * elided letter ("l'"). A text of punctuation only is returned as it is. */
export function trimEnds(text: string): string {
  const trimmed = text.replace(END_MARKS, "");
  return trimmed === "" ? text : trimmed;
}
const END_MARKS = /^(?:\s|(?!['’])[\p{P}\p{S}])+|(?:\s|(?!['’])[\p{P}\p{S}])+$/gu;

/** True when text has something to read: more than whitespace, control and invisible characters (zero-width, fillers). */
export function hasContent(text: unknown): text is string {
  return typeof text === "string" && text.replace(/[\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, "") !== "";
}
