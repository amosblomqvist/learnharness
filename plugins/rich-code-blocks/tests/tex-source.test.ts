import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import zlib from "node:zlib";
import { prepareTexSource } from "../src/tex-source.ts";

const body = String.raw`\begin{document}\begin{tikzpicture}\node {$F_{\text{applied}}$};\end{tikzpicture}\end{document}`;
const amsmath = String.raw`\usepackage{amsmath}`;
const amplifierFonts = String.raw`\ctikzset{tripoles/op amp/font=\normalsize,tripoles/fd op amp/font=\normalsize,tripoles/en amp/font=\normalsize,tripoles/gm amp/font=\normalsize,tripoles/inst amp/font=\normalsize,tripoles/fd inst amp/font=\normalsize,tripoles/inst amp ra/font=\normalsize}`;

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

test("circuitikz diagrams get amplifier symbols in a shipped font beside amsmath, without line drift", () => {
  for (const preamble of [String.raw`\usepackage{circuitikz}`, String.raw`\usepackage[american,siunitx]{circuitikz}`, String.raw`\usepackage{tikz, circuitikz}`,
    "\\usepackage % circuits\n[american]\n{tikz,% list\n circuitikz}", String.raw`\RequirePackage{circuitikz}`,
    String.raw`\documentclass{standalone}\usepackage{circuitikz}`]) {
    const source = preamble + "\n" + body;
    const prepared = prepareTexSource(source);
    assert.ok(prepared.endsWith("\n" + amsmath + amplifierFonts + body), prepared);
    assert.equal(prepared.split(/\r\n|[\r\n]/).length, source.split(/\r\n|[\r\n]/).length);
    assert.equal(source, preamble + "\n" + body);
  }
  for (const preamble of [String.raw`\usepackage{tikz}`, String.raw`\usepackage{circuitikz-0.9.6}`, String.raw`\usepackage{circuitikzgit}`,
    String.raw`% \usepackage{circuitikz}`, String.raw`\newcommand{\circuits}{\usepackage{circuitikz}}`, String.raw`\usepackage[circuitikz]{tikz}`]) {
    assert.equal(prepareTexSource(preamble + "\n" + body), preamble + "\n" + amsmath + body);
  }
  // No preamble scan past the document start: a package loaded there gets nothing.
  assert.equal(prepareTexSource(body.replace("\\begin{tikzpicture}", "\\usepackage{circuitikz}\\begin{tikzpicture}")),
    amsmath + body.replace("\\begin{tikzpicture}", "\\usepackage{circuitikz}\\begin{tikzpicture}"));
});

test("the amplifier override covers exactly the bundled circuitikz tripoles that default to 10 pt bold math", () => {
  const defines = bundledTexFile("pgfcirc.defines.tex");
  assert.match(bundledTexFile("circuitikz.sty"), /\\def\\pgfcircversion\{1\.0\}/);
  const injected = [...amplifierFonts.matchAll(/tripoles\/([^/]+)\/font=\\normalsize/g)].map(match => match[1]).sort();
  const boldMath = [...defines.matchAll(/\\ctikzset\{tripoles\/([^/]+)\/font\/\.initial=\\pgf@circ@font@tenbm\}/g)].map(match => match[1]).sort();
  const symbolFont = /\\ctikzset\{amplifiers\/symbol font\/\.code=\{%([\s\S]*?)\}\}/.exec(defines)?.[1] ?? "";
  const amplifiers = [...symbolFont.matchAll(/tripoles\/([^/]+)\/font=#1/g)].map(match => match[1]).sort();
  assert.equal(injected.length, 7);
  assert.deepEqual(boldMath, injected);
  assert.deepEqual(amplifiers, injected);
  assert.match(defines, /\\long\\def\\pgf@circ@font@tenbm\{\\fontsize\{10\}\{12\}\\selectfont\\boldmath\}/);
});

test("malformed declarations and token-changing primitives are left for honest TeX diagnostics", () => {
  for (const source of [String.raw`\documentclass[12pt{article}` + body, String.raw`\documentclass{article` + body,
    String.raw`\catcode` + body, String.raw`\def\wrapper{\documentclass{article}}` + body,
    String.raw`\let\wrapper\documentclass{article}` + body, String.raw`\string\documentclass{article}` + body,
    String.raw`\begin{verbatim}\documentclass{article}` + body, "{" + body]) {
    assert.equal(prepareTexSource(source), source);
  }
});
