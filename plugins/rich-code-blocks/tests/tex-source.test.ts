import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import zlib from "node:zlib";
import { prepareTexSource } from "../src/tex-source.ts";

const body = String.raw`\begin{document}\begin{tikzpicture}\node {$F_{\text{applied}}$};\end{tikzpicture}\end{document}`;
const amsmath = String.raw`\usepackage{amsmath}`;
const circuitikzFonts = String.raw`\ctikzset{tripoles/op amp/font=\normalsize,tripoles/fd op amp/font=\normalsize,tripoles/en amp/font=\normalsize,tripoles/gm amp/font=\normalsize,tripoles/inst amp/font=\normalsize,tripoles/fd inst amp/font=\normalsize,tripoles/inst amp ra/font=\normalsize,bipoles/ecapacitor/font=\scriptsize}`;

/** One file from the engine's pinned package archive (plain ustar, short names). */
function bundledTexFile(name: string): string {
  const tar = zlib.gunzipSync(fs.readFileSync(new URL("../node_modules/isomorphic-tikzjax/tex/tex_files.tar.gz", import.meta.url)));
  const field = (at: number, length: number) => tar.subarray(at, at + length).toString("latin1").replace(/\0[\s\S]*$/, "");
  for (let at = 0; at + 512 <= tar.length;) {
    const file = field(at, 100);
    if (!file) break;
    const size = Number.parseInt(field(at + 124, 12).trim(), 8);
    if (file.replace(/^\.\//, "") === name) return tar.subarray(at + 512, at + 512 + size).toString("latin1");
    at += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error(`${name} is not in the bundled TeX archive.`);
}

test("compilation supplies amsmath after authored packages, preserving original source and package options", () => {
  for (const preamble of ["", String.raw`\usepackage{tikz}`, String.raw`\usepackage[fleqn]{amsmath}`, String.raw`\usepackage{tikz,amsmath}`, String.raw`\usepackage{mathtools}`]) {
    const source = preamble + "\n" + body;
    assert.equal(prepareTexSource(source), preamble + "\n" + amsmath + body);
    assert.equal(source, preamble + "\n" + body);
  }
});

test("redundant standalone/article class and legacy style declarations are blanked only in the compilation preamble", () => {
  for (const declaration of [String.raw`\documentclass{standalone}`, String.raw`\documentclass[12pt]{article}`, String.raw`\documentclass{article}[2020/01/01]`, String.raw`\documentstyle[tikz]{article}`,
    "\\documentclass % wrapper\n [key={]}] % options\r\n {standalone}"]) {
    const source = declaration + "\n" + body;
    assert.equal(prepareTexSource(source), declaration.replace(/[^\r\n]/g, " ") + "\n" + amsmath + body);
    assert.equal(prepareTexSource(source).split(/\r\n|[\r\n]/).length, source.split(/\r\n|[\r\n]/).length);
  }
  const source = String.raw`\documentclass{standalone}\documentstyle{article}` + body;
  assert.equal(prepareTexSource(source), " ".repeat(source.length - body.length) + amsmath + body);
});

test("comments, escaped commands, grouped macro bodies and the actual document body are not rewritten", () => {
  const preamble = String.raw`% \documentclass{article} \begin{document}
\newcommand{\sample}{\documentclass{book}\begin{document}}
\newcommand{\example}[1][\documentclass{book}\begin{document}]{#1}
\renewcommand*\documentclass[1]{#1}
\\documentclass{report}
\usepackage{tikz} % \documentstyle{article}
`;
  const document = String.raw`\begin{document}\verb|\documentclass{article}|\end{document}`;
  assert.equal(prepareTexSource(preamble + document), preamble + amsmath + document);
  const commented = "% no document\n% \\begin{document}\n";
  assert.equal(prepareTexSource(commented), commented);
  const escapedPercent = String.raw`\%` + body;
  assert.equal(prepareTexSource(escapedPercent), String.raw`\%` + amsmath + body);
});

test("circuitikz diagrams get symbols in shipped fonts right after the declaration that loads it, without line drift", () => {
  for (const [preamble, declaration] of [[String.raw`\usepackage{circuitikz}`], [String.raw`\usepackage[american,siunitx]{circuitikz}`], [String.raw`\usepackage[siunitx]{circuitikz}`],
    [String.raw`\usepackage{tikz, circuitikz}`], [String.raw`\usepackage{amsmath,circuitikz}`], [String.raw`\usepackage{circuitikz,amsmath}`],
    ["\\usepackage % circuits\n[american]\n{tikz,% list\n circuitikz}"], [String.raw`\RequirePackage{circuitikz}`],
    // LaTeX reads a release date as part of the declaration.
    [String.raw`\usepackage{circuitikz}[2020/01/01]`], ["\\usepackage{circuitikz} % release\n[2020/01/01]"],
    // A later author setting follows the defaults; a comment after the declaration stays on its line.
    [String.raw`\usepackage{circuitikz}\ctikzset{tripoles/op amp/font=\small}`, String.raw`\usepackage{circuitikz}`],
    [String.raw`\usepackage{circuitikz} % circuits`, String.raw`\usepackage{circuitikz}`],
    [String.raw`\usepackage{tikz}` + "\n" + String.raw`\usepackage[siunitx]{circuitikz}` + "\n" + String.raw`\usepackage{siunitx}`, String.raw`\usepackage{tikz}` + "\n" + String.raw`\usepackage[siunitx]{circuitikz}`]]) {
    const at = (declaration ?? preamble!).length;
    const source = preamble + "\n" + body;
    const prepared = prepareTexSource(source);
    assert.equal(prepared, source.slice(0, at) + circuitikzFonts + source.slice(at, -body.length) + amsmath + body);
    assert.equal(prepared.split(/\r\n|[\r\n]/).length, source.split(/\r\n|[\r\n]/).length);
    assert.equal(source, preamble + "\n" + body);
  }
  // Removed class declarations keep their length around the inserted fonts.
  for (const preamble of [String.raw`\documentclass{standalone}\usepackage{circuitikz}`, String.raw`\usepackage{circuitikz}\documentclass{standalone}`]) {
    const blanked = preamble.replace(String.raw`\documentclass{standalone}`, " ".repeat(26));
    assert.equal(prepareTexSource(preamble + "\n" + body), blanked.replace(String.raw`\usepackage{circuitikz}`, "$&" + circuitikzFonts) + "\n" + amsmath + body);
  }
  // The package's own declaration directly before the document start comes first.
  assert.equal(prepareTexSource(String.raw`\usepackage{circuitikz}` + body), String.raw`\usepackage{circuitikz}` + circuitikzFonts + amsmath + body);
  // Only the declaration that actually loads the package gets the fonts.
  const twice = String.raw`\usepackage{circuitikz}` + "\n" + String.raw`\ctikzset{bipoles/ecapacitor/font=\tiny}\usepackage[siunitx]{circuitikz}` + "\n";
  assert.equal(prepareTexSource(twice + body), twice.replace("}\n", "}" + circuitikzFonts + "\n") + amsmath + body);
  const nested = String.raw`\usepackage[a=[x]]{circuitikz}` + "\n";
  assert.equal(prepareTexSource(nested + body), nested.replace("}\n", "}" + circuitikzFonts + "\n") + amsmath + body);
  for (const preamble of [String.raw`\usepackage{tikz}`, String.raw`\usepackage{circuitikz-0.9.6}`, String.raw`\usepackage{circuitikzgit}`,
    String.raw`% \usepackage{circuitikz}`, String.raw`\newcommand{\circuits}{\usepackage{circuitikz}}`, String.raw`\usepackage[circuitikz]{tikz}`, String.raw`\usepackage{circuitikz-extra}`]) {
    assert.equal(prepareTexSource(preamble + "\n" + body), preamble + "\n" + amsmath + body);
  }
  // No preamble scan past the document start: a package loaded there gets nothing.
  assert.equal(prepareTexSource(body.replace("\\begin{tikzpicture}", "\\usepackage{circuitikz}\\begin{tikzpicture}")),
    amsmath + body.replace("\\begin{tikzpicture}", "\\usepackage{circuitikz}\\begin{tikzpicture}"));
});

test("circuitikz fonts also reach preambles where a token-changing primitive ends the scan, but only before it", () => {
  // The scan stops at \def, \let...: amsmath is not supplied, the circuitikz fonts already are.
  for (const rest of [String.raw`\def\gain{10}`, String.raw`\let\oldR\R`, String.raw`\catcode` + "`\\@=11", String.raw`\newcommand{\R}{1k}\def\Rf{10k}`]) {
    const preamble = String.raw`\usepackage[american]{circuitikz}` + "\n" + rest + "\n";
    assert.equal(prepareTexSource(preamble + body), preamble.replace("}\n", "}" + circuitikzFonts + "\n") + body);
  }
  // A declaration after the scan stopped is not inspected.
  const late = String.raw`\def\gain{10}` + "\n" + String.raw`\usepackage{circuitikz}` + "\n" + body;
  assert.equal(prepareTexSource(late), late);
});

test("the circuitikz font override covers exactly the bundled font keys that default to bold math", () => {
  const defines = bundledTexFile("pgfcirc.defines.tex");
  assert.match(bundledTexFile("circuitikz.sty"), /\\def\\pgfcircversion\{1\.0\}/);
  const injected = [...circuitikzFonts.matchAll(/(?:\{|,)([^,=]+\/font)=/g)].map(match => match[1]!).sort();
  // The LaTeX branch of the package's font macros (the first definition of each).
  const latexFonts = new Map<string, string>();
  for (const [, name, value] of defines.matchAll(/\\long\\def\\pgf@circ@font@([a-z]+)\{(.*)\}/g)) if (!latexFonts.has(name!)) latexFonts.set(name!, value!);
  const defaults = [...defines.matchAll(/\\ctikzset\{([^{}]+\/font[a-z0-9]*)\/\.initial=\\pgf@circ@font@([a-z]+)\}/g)];
  assert.equal(defaults.length, 12);
  assert.ok(defaults.every(([, , font]) => latexFonts.has(font!)));
  const boldMath = defaults.filter(([, , font]) => latexFonts.get(font!)!.includes("\\boldmath")).map(([, key]) => key).sort();
  assert.deepEqual(boldMath, injected);
  const symbolFont = /\\ctikzset\{amplifiers\/symbol font\/\.code=\{%([\s\S]*?)\}\}/.exec(defines)?.[1] ?? "";
  const amplifiers = [...symbolFont.matchAll(/tripoles\/([^/]+)\/font=#1/g)].map(match => `tripoles/${match[1]}/font`).sort();
  assert.equal(amplifiers.length, 7);
  assert.deepEqual(amplifiers, injected.filter(key => key.startsWith("tripoles/")));
  assert.equal(latexFonts.get("tenbm"), String.raw`\fontsize{10}{12}\selectfont\boldmath`);
  assert.equal(latexFonts.get("sixbm"), String.raw`\fontsize{6}{7}\selectfont\boldmath`);
  assert.match(defines, /\\ctikzset\{bipoles\/ecapacitor\/font\/\.initial=\\pgf@circ@font@sixbm\}/);
  // Shipped replacements: \normalsize for the 10 pt amplifiers, \scriptsize (7 pt) for the 6 pt capacitor mark.
  assert.ok(circuitikzFonts.endsWith(String.raw`,bipoles/ecapacitor/font=\scriptsize}`));
  // The ohmmeter's Omega is bold math with no font key, so no setting reaches it.
  const shapes = ["pgfcircbipoles.tex", "pgfcirctripoles.tex", "pgfcircmonopoles.tex", "pgfcircmultipoles.tex", "pgfcircquadpoles.tex"].map(bundledTexFile).join("\n");
  assert.deepEqual(shapes.match(/.*\\boldmath.*/g)?.map(line => line.trim()), [String.raw`\pgfnode{circle}{center}{\boldmath$\Omega$}{}{}`]);
});

test("malformed declarations and token-changing primitives are left for honest TeX diagnostics", () => {
  for (const source of [String.raw`\documentclass[12pt{article}` + body, String.raw`\documentclass{article` + body,
    String.raw`\catcode` + body, String.raw`\def\wrapper{\documentclass{article}}` + body,
    String.raw`\let\wrapper\documentclass{article}` + body, String.raw`\string\documentclass{article}` + body,
    String.raw`\begin{verbatim}\documentclass{article}` + body, "{" + body]) {
    assert.equal(prepareTexSource(source), source);
  }
});
