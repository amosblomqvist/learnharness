export const TEX_ERROR_BYTES = 2048;
export const CJK_TEXT_ERROR = "Chinese, Japanese and Korean characters are not supported inside diagrams — keep labels in ASCII/LaTeX and put that text outside the block.";

/** Diagnostics cross the worker boundary as bounded plain text, never markup or
 * a full TeX transcript. The host already renders errors beside the raw block. */
export function boundTexError(message: string): string {
  const clean = message.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
  const bytes = new TextEncoder().encode(clean);
  return bytes.length <= TEX_ERROR_BYTES ? clean : new TextDecoder().decode(bytes.subarray(0, TEX_ERROR_BYTES - 3), { stream: true }) + "…";
}

export function texErrorMessage(error: unknown, source: string): string {
  const message = error instanceof Error ? error.message : "TeX rendering failed.";
  const log = error && typeof error === "object" && "texLog" in error && typeof error.texLog === "string" ? error.texLog : "";
  const lines = log.slice(0, 4096).split(/\r\n|[\r\n]/);
  const first = lines.findIndex(line => line.startsWith("! "));
  if (first < 0) return boundTexError(message);
  const details = [lines[first]!.slice(2).trim()];
  let lineNumber: number | undefined;
  let excerpt = "";
  let shortened = false;
  for (const line of lines.slice(first + 1, first + 25)) {
    if (line.startsWith("! ")) break;
    const location = /^l\.(\d+)\s*(.*)/.exec(line);
    if (location) {
      // The pinned engine prepends exactly one newline. prepareTexSource keeps
      // authored line breaks intact, including removed class/style declarations.
      lineNumber = Number(location[1]) - 1;
      shortened = location[2]!.startsWith("...");
      excerpt = location[2]!.replace(/^\.\.\./, "").trim();
      break;
    }
    if (details.length < 5 && line.trim() && !/^(See |Type |For |\s*\.\.\.|<)/.test(line)) details.push(line.trim());
  }
  const originalLine = lineNumber !== undefined && lineNumber > 0 ? source.split(/\r\n|[\r\n]/)[lineNumber - 1]?.trim() : undefined;
  // A package's own error can report a line in its .sty file. Only attribute
  // it to saved source when the engine's actual excerpt agrees with that line.
  const seen = logText(excerpt, shortened).replace(/\s+/g, " ");
  const agrees = originalLine && seen.trim() && originalLine.replace(/\s+/g, " ").includes(seen);
  const context = agrees ? ` Line ${lineNumber}: ${originalLine.slice(0, 400)}` : "";
  // The bundled engine has no CJK fonts, so inputenc rejects CJK text.
  // Say so plainly instead of quoting the byte-level package error.
  const unicode = /^Package inputenc Error: Unicode character .*\(U\+([0-9A-F]{4,6})\)/.exec(details[0]!);
  if (unicode && isCjkText(Number.parseInt(unicode[1]!, 16))) return boundTexError(CJK_TEXT_ERROR + context);
  return boundTexError(`TeX compilation failed: ${details.join(" ")}${context}`);
}

/** TeX logs bytes >= 128 as ^^xx. Decode those runs as UTF-8 so a line
 * holding non-ASCII text can still be matched against the saved source. A
 * shortened excerpt ("...") can start inside a run: drop that partial
 * character, since a shorter excerpt must still match the same line. */
function logText(excerpt: string, shortened: boolean): string {
  const start = shortened ? excerpt.replace(/^\^?[0-9a-f]{1,2}(?=\^\^)/, "") : excerpt;
  const text = start.replace(/(?:\^\^[0-9a-f]{2})+/g, run => new TextDecoder().decode(Uint8Array.from(run.match(/[0-9a-f]{2}/g)!, hex => Number.parseInt(hex, 16))));
  return shortened ? text.replace(/^\uFFFD+/, "") : text;
}

/** Han ideographs, radicals and strokes (also enclosed), with the punctuation,
 * full-width forms and bopomofo that come with Chinese text; Japanese kana and
 * Korean Hangul, including their half-width forms and circled, parenthesized
 * or squared ones; and the CJK compatibility squares (units such as ㎡,
 * squared katakana words, era names and telegraph symbols). */
function isCjkText(code: number): boolean {
  return (code >= 0x1100 && code <= 0x11ff) || (code >= 0x2e80 && code <= 0x2fdf)
    // CJK punctuation, hiragana, katakana, bopomofo, Hangul compatibility jamo.
    || (code >= 0x3000 && code <= 0x318f)
    // Bopomofo extension, strokes, katakana phonetic extensions.
    || (code >= 0x31a0 && code <= 0x31ff)
    // Parenthesized Hangul; parenthesized ideographs; circled Hangul; circled
    // ideographs; circled katakana, the Reiwa era square and CJK compatibility.
    || (code >= 0x3200 && code <= 0x321e) || (code >= 0x3220 && code <= 0x3247) || (code >= 0x3260 && code <= 0x327f)
    || (code >= 0x3280 && code <= 0x32b0) || (code >= 0x32c0 && code <= 0x33ff)
    || (code >= 0x3400 && code <= 0x4dbf) || (code >= 0x4e00 && code <= 0x9fff)
    // Hangul jamo extension A; Hangul syllables and jamo extension B.
    || (code >= 0xa960 && code <= 0xa97f) || (code >= 0xac00 && code <= 0xd7ff) || (code >= 0xf900 && code <= 0xfaff)
    || (code >= 0xfe10 && code <= 0xfe1f) || (code >= 0xfe30 && code <= 0xfe4f)
    // Full-width forms, half-width CJK punctuation, katakana and Hangul.
    || (code >= 0xff00 && code <= 0xffdc) || (code >= 0xffe0 && code <= 0xffe6)
    // Historic and small kana; squared kana; supplementary ideographs.
    || (code >= 0x1aff0 && code <= 0x1b16f) || (code >= 0x1f200 && code <= 0x1f202) || (code >= 0x20000 && code <= 0x323af);
}
