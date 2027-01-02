/** Compilation-only compatibility for the engine's fixed standalone format.
 * Keep line breaks intact so TeX's input line numbers still identify the saved
 * source. This scans literal preamble commands, not expanded TeX/macros. */
const TIKZ_ENVIRONMENTS = ["tikzpicture", "tikzcd", "circuitikz"];
const TIKZ_OPTION_ENVIRONMENTS = [...TIKZ_ENVIRONMENTS, "scope", "axis", "semilogxaxis", "semilogyaxis", "loglogaxis", "groupplot"];
const VERBATIM_ENVIRONMENTS = ["verbatim", "verbatim*", "Verbatim", "lstlisting", "minted"];
const TEX_PRIMITIVES = ["catcode", "def", "gdef", "edef", "xdef", "let", "futurelet", "csname", "string", "verb", "begingroup", "bgroup"];
const TEX_DECLARATIONS = ["newcommand", "renewcommand", "providecommand", "DeclareRobustCommand"];
const TIKZ_PREAMBLE_COMMANDS = ["usetikzlibrary", "usepgfplotslibrary", "tikzset", "pgfplotsset", "tikzcdset", "ctikzset"];
const PGFPLOTS_LEGEND_DEFAULT = "\\pgfplotsset{every axis legend/.append style={fill=none}}";
type Span = { start: number; end: number };

export function prepareTexSource(source: string): string {
  const removals: Span[] = [];
  let depth = 0, brackets = 0;
  let documentStart: number | undefined;
  let documentEnd: number | undefined;
  let pgfplotsEnd: number | undefined;
  for (let i = 0; i < source.length;) {
    const char = source[i];
    if (char === "%") { i = commentEnd(source, i); continue; }
    if (char === "{") { depth++; i++; continue; }
    if (char === "}") { depth--; i++; continue; }
    if (depth === 0 && char === "[") { brackets++; i++; continue; }
    if (depth === 0 && char === "]") { brackets--; i++; continue; }
    if (char !== "\\") { i++; continue; }
    const start = i;
    const command = /^\\([a-zA-Z@]+|[^\r\n])/u.exec(source.slice(i));
    if (!command) { i++; continue; }
    i += command[0].length;
    if (depth !== 0 || brackets !== 0) continue;
    const name = command[1]!;
    if (TEX_DECLARATIONS.includes(name)) {
      // An unbraced command name is an argument, not a declaration to heal.
      const at = whitespace(source, source[i] === "*" ? i + 1 : i);
      const argument = /^\\[a-zA-Z@]+/.exec(source.slice(at));
      if (argument) i = at + argument[0].length;
      continue;
    }
    // These primitives can change tokenization or consume an unbraced command
    // as data. Do not guess at their expansion or rewrite what follows them.
    if (TEX_PRIMITIVES.includes(name)) break;
    if (name === "begin") {
      const at = whitespace(source, i);
      const argument = group(source, at, "{", "}");
      if (argument?.value === "document") { documentStart = start; break; }
      if (argument && TIKZ_ENVIRONMENTS.includes(argument.value) && at === texTriviaEnd(source, i) &&
        isLiteralTikzPreamble(source, start, removals)) {
        const end = completeTikzEnvironment(source, argument.end, argument.value);
        if (end !== undefined && texTriviaEnd(source, end) === source.length) {
          documentStart = start;
          documentEnd = end;
        }
      }
      // Do not inspect literal/verbatim content or other environments.
      break;
    }
    if (name === "usepackage" || name === "RequirePackage") {
      let at = whitespace(source, i);
      if (source[at] === "[") {
        const options = group(source, at, "[", "]");
        if (!options) break;
        at = whitespace(source, options.end);
      }
      const argument = group(source, at, "{", "}");
      if (!argument) break;
      let end = argument.end;
      const releaseAt = whitespace(source, end);
      if (source[releaseAt] === "[") {
        const release = group(source, releaseAt, "[", "]");
        if (!release) break;
        end = release.end;
      }
      if (pgfplotsEnd === undefined && argument.value.split(",").some(pkg => pkg.trim() === "pgfplots")) {
        pgfplotsEnd = end;
      }
      i = end;
      continue;
    }
    if (name !== "documentclass" && name !== "documentstyle") continue;
    let at = whitespace(source, i);
    if (source[at] === "[") {
      const options = group(source, at, "[", "]");
      if (!options) break;
      at = whitespace(source, options.end);
    }
    const argument = group(source, at, "{", "}");
    if (!argument) break;
    let end = argument.end;
    const releaseAt = whitespace(source, end);
    if (source[releaseAt] === "[") {
      const release = group(source, releaseAt, "[", "]");
      if (!release) break;
      end = release.end;
    }
    removals.push({ start, end }); i = end;
  }
  // Blank class declarations in place first (1-for-1 length keeps all original
  // offsets valid), then insert backwards so source line numbers never drift.
  // No change to the caller's source, cache key, transcript, or raw-source fallback.
  let prepared = source;
  for (const { start, end } of removals) {
    prepared = prepared.slice(0, start) + source.slice(start, end).replace(/[^\r\n]/g, " ") + prepared.slice(end);
  }
  if (documentEnd !== undefined) {
    prepared = prepared.slice(0, documentEnd) + "\\end{document}" + prepared.slice(documentEnd);
  }
  if (documentStart !== undefined) {
    // Load AFTER authored package declarations, so e.g. amsmath[fleqn] or
    // mathtools keeps its options. Requiring an already loaded package with no
    // options is harmless. No extra newline means no diagnostic line drift.
    const opening = documentEnd === undefined ? "" : "\\begin{document}";
    prepared = prepared.slice(0, documentStart) + "\\usepackage{amsmath}" + opening + prepared.slice(documentStart);
    if (pgfplotsEnd !== undefined) {
      // Clear PGFPlots' default opaque white legend fill right after pgfplots
      // loads so legends stay legible in dark mode while letting subsequent
      // preamble or axis legend styles override fill explicitly.
      prepared = prepared.slice(0, pgfplotsEnd) + PGFPLOTS_LEGEND_DEFAULT + prepared.slice(pgfplotsEnd);
    }
  }
  return prepared;
}

// Be stricter only for the new wrapper. Unknown commands, standalone groups
// and other material before a diagram are not necessarily a preamble.
function isLiteralTikzPreamble(source: string, end: number, classDeclarations: Span[]): boolean {
  let classIndex = 0;
  let at = texTriviaEnd(source, 0);
  while (at < end) {
    const declaration = classDeclarations[classIndex];
    if (declaration?.start === at) {
      at = texTriviaEnd(source, declaration.end);
      classIndex++;
      continue;
    }
    const command = /^\\([a-zA-Z@]+)/.exec(source.slice(at));
    if (!command) return false;
    const name = command[1]!;
    const isPackage = name === "usepackage" || name === "RequirePackage";
    if (!isPackage && !TIKZ_PREAMBLE_COMMANDS.includes(name)) return false;
    at = texTriviaEnd(source, at + command[0].length);
    if (isPackage) {
      const optionsEnd = optionalGroupEnd(source, at);
      if (optionsEnd === undefined) return false;
      at = texTriviaEnd(source, optionsEnd);
    }
    const argument = group(source, at, "{", "}");
    if (!argument) return false;
    at = texTriviaEnd(source, argument.end);
  }
  return at === end;
}

function completeTikzEnvironment(source: string, at: number, name: string): number | undefined {
  const environments = [name];
  let depth = 0;
  // Recognize options after these diagram openings, not after arbitrary
  // commands or environments: square brackets in math may be literal.
  let optionsEnd = optionalGroupEnd(source, texTriviaEnd(source, at));
  if (optionsEnd === undefined) return;
  for (let i = at; i < source.length;) {
    const char = source[i];
    if (char === "%") { i = commentEnd(source, i); continue; }
    if (char === "{") { depth++; i++; continue; }
    if (char === "}") { if (--depth < 0) return; i++; continue; }
    if (char !== "\\") { i++; continue; }
    const start = i;
    const command = /^\\([a-zA-Z@]+|[^\r\n])/u.exec(source.slice(i));
    if (!command) { i++; continue; }
    i += command[0].length;
    const commandName = command[1]!;
    if (TEX_PRIMITIVES.includes(commandName)) return;
    if (commandName !== "begin" && commandName !== "end") continue;
    const argument = group(source, texTriviaEnd(source, i), "{", "}");
    if (!argument || !/^[a-zA-Z]+\*?$/.test(argument.value)) return;
    if (argument.value === "document" || VERBATIM_ENVIRONMENTS.includes(argument.value)) return;
    if (depth !== 0 || start < optionsEnd) continue;
    if (commandName === "begin") {
      environments.push(argument.value);
      if (TIKZ_OPTION_ENVIRONMENTS.includes(argument.value)) {
        optionsEnd = optionalGroupEnd(source, texTriviaEnd(source, argument.end));
        if (optionsEnd === undefined) return;
      }
    } else {
      if (environments.pop() !== argument.value) return;
      if (environments.length === 0) return argument.end;
    }
    i = argument.end;
  }
}

function optionalGroupEnd(source: string, at: number): number | undefined {
  return source[at] === "[" ? group(source, at, "[", "]")?.end : at;
}

function texTriviaEnd(source: string, at: number): number {
  while (at < source.length) {
    if (/[ \t\r\n]/.test(source[at]!)) at++;
    else if (source[at] === "%") at = commentEnd(source, at);
    else break;
  }
  return at;
}

function commentEnd(source: string, at: number): number {
  while (at < source.length && source[at] !== "\n" && source[at] !== "\r") at++;
  return at;
}
function whitespace(source: string, at: number): number {
  while (at < source.length) {
    if (/\s/.test(source[at]!)) at++;
    else if (source[at] === "%") at = commentEnd(source, at);
    else break;
  }
  return at;
}
function group(source: string, start: number, open: string, close: string): { value: string; end: number } | undefined {
  if (source[start] !== open) return;
  let depth = 1, braces = 0, value = "";
  for (let i = start + 1; i < source.length; i++) {
    const char = source[i]!;
    if (char === "%") { i = commentEnd(source, i) - 1; continue; }
    if (char === "\\") { value += char + (source[++i] ?? ""); continue; }
    // Braced option values may contain a literal closing square bracket.
    if (open === "[") {
      if (char === "{") braces++;
      if (char === "}") braces--;
    }
    if (braces === 0 && char === open) depth++;
    if (braces === 0 && char === close && --depth === 0) return { value, end: i + 1 };
    value += char;
  }
}
