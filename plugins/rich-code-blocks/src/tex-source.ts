/** Compilation-only compatibility for the engine's fixed standalone format.
 * Keep line breaks intact so TeX's input line numbers still identify the saved
 * source. This scans literal preamble commands, not expanded TeX/macros. */
const TIKZ_ENVIRONMENTS = ["tikzpicture", "tikzcd", "circuitikz"];
const VERBATIM_ENVIRONMENTS = ["verbatim", "verbatim*", "Verbatim", "lstlisting", "minted"];
const TEX_PRIMITIVES = ["catcode", "def", "gdef", "edef", "xdef", "let", "futurelet", "csname", "string", "verb", "begingroup", "bgroup"];
const TEX_DECLARATIONS = ["newcommand", "renewcommand", "providecommand", "DeclareRobustCommand"];
const NON_OPTIONAL_COMMANDS = [
  "in", "ni", "notin", "owns", "left", "right", "middle",
  "big", "Big", "bigg", "Bigg", "bigl", "bigr", "Bigl", "Bigr", "biggl", "biggr", "Biggl", "Biggr", "bigm", "Bigm", "biggm", "Biggm",
  "subset", "subseteq", "supset", "supseteq", "subsetneq", "supsetneq", "sqsubset", "sqsubseteq", "sqsupset", "sqsupseteq",
  "cup", "cap", "setminus", "smallsetminus", "vee", "wedge", "oplus", "ominus", "otimes", "oslash", "odot",
  "cdot", "times", "div", "pm", "mp", "le", "leq", "ge", "geq", "ne", "neq", "equiv", "sim", "simeq", "approx", "cong",
  "propto", "parallel", "perp", "mid", "nmid", "to", "rightarrow", "leftarrow", "leftrightarrow", "Rightarrow", "Leftarrow",
  "Leftrightarrow", "mapsto", "longmapsto", "implies", "iff", "forall", "exists", "nexists", "lim", "sum", "prod", "int", "iint", "iiint", "oint",
];

export function prepareTexSource(source: string): string {
  const removals: { start: number; end: number }[] = [];
  let depth = 0, brackets = 0;
  let documentStart: number | undefined;
  let documentEnd: number | undefined;
  let preambleValid = true;
  let afterCommand = false, commandHasArguments = false;
  let lastCommand = "";
  for (let i = 0; i < source.length;) {
    const char = source[i];
    if (char === "%") { i = commentEnd(source, i); continue; }
    if (char === "{") {
      if (depth === 0) commandHasArguments = true;
      depth++; i++; continue;
    }
    if (char === "}") { if (--depth < 0) break; i++; continue; }
    if (depth === 0 && char === "[") { commandHasArguments = true; brackets++; i++; continue; }
    if (depth === 0 && char === "]") { if (--brackets < 0) break; i++; continue; }
    if (depth === 0 && brackets === 0 && char === "=") {
      if (afterCommand) {
        const valueAt = whitespace(source, i + 1);
        if ((!commandHasArguments || lastCommand === "tikzstyle") && (source[valueAt] === "[" || source[valueAt] === "{")) {
          i = valueAt; continue;
        }
        if (!commandHasArguments) {
          const end = assignmentEnd(source, i + 1);
          if (end !== undefined) { i = end; continue; }
        }
      }
      preambleValid = false;
      i++; continue;
    }
    if (char !== "\\") {
      if (depth === 0 && brackets === 0 && !/\s/.test(char!)) {
        if (afterCommand && !commandHasArguments) {
          const end = assignmentEnd(source, i);
          if (end !== undefined) { i = end; continue; }
        }
        preambleValid = false;
      }
      i++; continue;
    }
    const start = i;
    const command = /^\\([a-zA-Z@]+|[^\r\n])/u.exec(source.slice(i));
    if (!command) { i++; continue; }
    i += command[0].length;
    if (depth !== 0 || brackets !== 0) continue;
    const name = command[1]!;
    afterCommand = true;
    commandHasArguments = false;
    lastCommand = name;
    if (TEX_DECLARATIONS.includes(name!)) {
      // An unbraced command name is an argument, not a declaration to heal.
      const starAt = whitespace(source, i);
      if (source[starAt] === "*") i = starAt + 1;
      const at = whitespace(source, i);
      const argument = /^\\[a-zA-Z@]+/.exec(source.slice(at));
      if (argument) i = at + argument[0].length;
      continue;
    }
    // These primitives can change tokenization or consume an unbraced command
    // as data. Do not guess at their expansion or rewrite what follows them.
    if (TEX_PRIMITIVES.includes(name!)) break;
    if (name === "begin") {
      const argument = group(source, whitespace(source, i), "{", "}");
      if (!argument) break;
      if (argument.value === "document") { documentStart = start; break; }
      if (TIKZ_ENVIRONMENTS.includes(argument.value) && preambleValid) {
        const end = completeTikzEnvironment(source, argument.end, argument.value);
        if (end !== undefined && onlyWhitespaceAndComments(source, end)) {
          documentStart = start;
          documentEnd = end;
        }
      }
      // Do not inspect literal/verbatim content or other environments.
      break;
    }
    if (name === "end") break;
    if (name !== "documentclass" && name !== "documentstyle") {
      // Starred commands are valid preamble syntax.
      const at = whitespace(source, i);
      if (source[at] === "*") { i = at + 1; continue; }
      continue;
    }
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
    removals.push({ start, end }); i = end; commandHasArguments = true;
  }
  // Work backwards: original offsets remain valid. No change to the caller's
  // source, cache key, transcript, or raw-source fallback.
  let prepared = source;
  if (documentEnd !== undefined) {
    prepared = prepared.slice(0, documentEnd) + "\\end{document}" + prepared.slice(documentEnd);
  }
  if (documentStart !== undefined) {
    // Load AFTER authored package declarations, so e.g. amsmath[fleqn] or
    // mathtools keeps its options. Requiring an already loaded package with no
    // options is harmless. No extra newline means no diagnostic line drift.
    const opening = documentEnd === undefined ? "" : "\\begin{document}";
    prepared = prepared.slice(0, documentStart) + "\\usepackage{amsmath}" + opening + prepared.slice(documentStart);
  }
  for (const { start, end } of removals.reverse()) {
    prepared = prepared.slice(0, start) + source.slice(start, end).replace(/[^\r\n]/g, " ") + prepared.slice(end);
  }
  return prepared;
}

function assignmentUnitEnd(source: string, from: number): number | undefined {
  let at = whitespace(source, from);
  const trueKeyword = /^true(?![a-zA-Z])/.exec(source.slice(at));
  if (trueKeyword) at = whitespace(source, at + trueKeyword[0].length);
  const match = /^(?:pt|em|ex|bp|dd|cc|sp|in|mm|cm|pc|mu|px|filll|fill|fil)(?![a-zA-Z])/.exec(source.slice(at));
  return match ? at + match[0].length : undefined;
}

function assignmentControlEnd(source: string, at: number): number | undefined {
  const control = /^\\([a-zA-Z@]+[0-9]*|[^\r\n])/u.exec(source.slice(at));
  if (!control) return;
  const base = control[1]!.replace(/[0-9]+$/, "");
  if (["begin", "end", "documentclass", "documentstyle"].includes(base) ||
    TEX_DECLARATIONS.includes(base) || TEX_PRIMITIVES.includes(base)) return;
  return at + control[0].length;
}

function assignmentOperandEnd(source: string, at: number): number | undefined {
  const controlEnd = assignmentControlEnd(source, at);
  if (controlEnd !== undefined) return controlEnd;
  const number = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)/.exec(source.slice(at));
  if (!number) return;
  const afterNumber = at + number[0].length;
  return assignmentUnitEnd(source, afterNumber) ?? afterNumber;
}

function assignmentEnd(source: string, at: number): number | undefined {
  const start = whitespace(source, at);
  if (source[start] === "\\") return assignmentControlEnd(source, start);
  let i = assignmentOperandEnd(source, start);
  if (i === undefined) return;
  for (;;) {
    const relationAt = whitespace(source, i);
    const relation = /^(?:plus|minus)\b/.exec(source.slice(relationAt));
    if (!relation) return i;
    const nextAt = whitespace(source, relationAt + relation[0].length);
    const next = assignmentOperandEnd(source, nextAt);
    if (next === undefined) return;
    i = next;
  }
}

function completeTikzEnvironment(source: string, at: number, name: string): number | undefined {
  const environments = [name];
  let depth = 0, brackets = 0;
  let optionalStart = true;
  for (let i = at; i < source.length;) {
    const char = source[i];
    if (char === "%") { i = commentEnd(source, i); continue; }
    if (char === "{") { depth++; optionalStart = false; i++; continue; }
    if (char === "}") { if (--depth < 0) return; optionalStart = false; i++; continue; }
    if (depth === 0 && char === "[") {
      if (brackets === 0 && optionalStart) { brackets = 1; optionalStart = false; }
      i++; continue;
    }
    if (depth === 0 && char === "]") {
      if (brackets > 0) brackets--;
      optionalStart = false; i++; continue;
    }
    if (char !== "\\") {
      if (depth === 0 && brackets === 0 && !/\s/.test(char!)) optionalStart = false;
      i++; continue;
    }
    const command = /^\\([a-zA-Z@]+|[^\r\n])/u.exec(source.slice(i));
    if (!command) { i++; continue; }
    i += command[0].length;
    const commandName = command[1]!;
    if (commandName === "verb") return;
    if (depth !== 0 || brackets !== 0) continue;
    if (TEX_PRIMITIVES.includes(commandName)) return;
    if (commandName !== "begin" && commandName !== "end") {
      optionalStart = !NON_OPTIONAL_COMMANDS.includes(commandName);
      continue;
    }
    const argument = group(source, whitespace(source, i), "{", "}");
    if (!argument) return;
    if (argument.value === "document" || VERBATIM_ENVIRONMENTS.includes(argument.value)) return;
    if (commandName === "begin") environments.push(argument.value);
    else {
      if (environments.pop() !== argument.value) return;
      if (environments.length === 0) return argument.end;
    }
    i = argument.end;
    optionalStart = true;
  }
}

function onlyWhitespaceAndComments(source: string, at: number): boolean {
  for (let i = at; i < source.length;) {
    if (/\s/.test(source[i]!)) { i++; continue; }
    if (source[i] === "%") { i = commentEnd(source, i); continue; }
    return false;
  }
  return true;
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
