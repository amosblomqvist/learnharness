import test from "node:test";
import assert from "node:assert/strict";
import { prepareTexSource } from "../src/tex-source.ts";

const body = String.raw`\begin{document}\begin{tikzpicture}\node {$F_{\text{applied}}$};\end{tikzpicture}\end{document}`;
const amsmath = String.raw`\usepackage{amsmath}`;

test("compilation supplies amsmath after authored packages, preserving original source and package options", () => {
  for (const preamble of ["", String.raw`\usepackage{tikz}`, String.raw`\usepackage[fleqn]{amsmath}`, String.raw`\usepackage{tikz,amsmath}`, String.raw`\usepackage{mathtools}`]) {
    const source = preamble + "\n" + body;
    assert.equal(prepareTexSource(source), preamble + "\n" + amsmath + body);
    assert.equal(source, preamble + "\n" + body);
  }
});

test("a single complete top-level TikZ environment without a document gets a compilation wrapper", () => {
  const preamble = String.raw`\usepackage{tikz}` + "\n" + String.raw`\usepackage{pgfplots}` + "\n" + String.raw`\pgfplotsset{compat=1.16}` + "\n";
  for (const environment of [
    String.raw`\begin{tikzpicture}\draw (0,0)--(1,1);\end{tikzpicture}`,
    String.raw`\begin{tikzcd}A \arrow[r] & B\end{tikzcd}`,
    String.raw`\begin{circuitikz}\draw (0,0) to[R] (2,0);\end{circuitikz}`,
  ]) {
    const source = preamble + environment;
    const prepared = prepareTexSource(source);
    assert.equal(prepared, preamble + amsmath + "\\begin{document}" + environment + "\\end{document}");
    assert.equal(source, preamble + environment);
    assert.equal(prepared.split(/\r\n|[\r\n]/).length, source.split(/\r\n|[\r\n]/).length);
  }
  const nested = String.raw`\begin{tikzpicture}\begin{axis}[xlabel={$x$}]\addplot{x^2};\end{axis}\end{tikzpicture}`;
  assert.equal(prepareTexSource(nested), amsmath + "\\begin{document}" + nested + "\\end{document}");
  const declaration = String.raw`\documentclass[12pt]{standalone}`;
  const classed = declaration + "\n" + String.raw`\begin{tikzpicture}\end{tikzpicture}`;
  assert.equal(prepareTexSource(classed), " ".repeat(declaration.length) + "\n" + amsmath + "\\begin{document}" + String.raw`\begin{tikzpicture}\end{tikzpicture}` + "\\end{document}");
});

test("literal preamble and commented-out markers keep their original bytes and line breaks", () => {
  const preamble = [String.raw`% \begin{document}`, String.raw`\usepackage[fleqn]{amsmath}`,
    String.raw`\usepackage{tikz} \usetikzlibrary{arrows.meta}`, String.raw`\tikzset{thick/.style={line width=1pt}}`, ""].join("\r\n");
  const environment = [String.raw`\begin{tikzpicture}[thick]`, String.raw`% \end{tikzpicture}`,
    String.raw`\draw[-Latex] (0,0)--(1,1);`, String.raw`\end{tikzpicture}`].join("\r\n");
  const tail = " % " + String.raw`\begin{tikzpicture}` + "\r\n";
  assert.equal(prepareTexSource(preamble + environment + tail),
    preamble + amsmath + "\\begin{document}" + environment + "\\end{document}" + tail);
});

test("unmatched literal brackets in math and text do not hide an environment close", () => {
  const tikzcd = String.raw`\usepackage{tikz-cd}` + "\n" + String.raw`\begin{tikzcd} A \arrow[r] & (0,1] \end{tikzcd}`;
  assert.equal(prepareTexSource(tikzcd), String.raw`\usepackage{tikz-cd}` + "\n" + amsmath + "\\begin{document}" + String.raw`\begin{tikzcd} A \arrow[r] & (0,1] \end{tikzcd}` + "\\end{document}");
  for (const body of [
    String.raw`\begin{tikzpicture}$f[x$\end{tikzpicture}`,
    String.raw`\begin{tikzcd}x \in [0,1) \arrow[r] & B\end{tikzcd}`,
    String.raw`\begin{tikzcd}\sin[0,1) \arrow[r] & B\end{tikzcd}`,
    String.raw`\begin{tikzcd}\begin{matrix}[0,1)\end{matrix} \arrow[r] & B\end{tikzcd}`,
    String.raw`\begin{tikzcd}\left[0,1\right) \arrow[r] & B\end{tikzcd}`,
    String.raw`\begin{tikzcd}\bigl[0,1\bigr) & B\end{tikzcd}`,
  ]) {
    assert.equal(prepareTexSource(body), amsmath + "\\begin{document}" + body + "\\end{document}");
  }
});

test("a literal document environment keeps its authored wrapper and is not wrapped again", () => {
  const source = String.raw`\usepackage{tikz}` + "\n" + String.raw`\begin{document}\begin{tikzpicture}\end{tikzpicture}\begin{tikzcd}A & B\end{tikzcd}\end{document}`;
  assert.equal(prepareTexSource(source), String.raw`\usepackage{tikz}` + "\n" + amsmath + String.raw`\begin{document}\begin{tikzpicture}\end{tikzpicture}\begin{tikzcd}A & B\end{tikzcd}\end{document}`);
});

test("multiple, malformed, verbatim and primitive top-level blocks are left unchanged", () => {
  const environment = String.raw`\begin{tikzpicture}\draw (0,0)--(1,1);\end{tikzpicture}`;
  for (const source of [
    environment + "\n" + environment,
    environment + "\n\\end{document}",
    String.raw`\usepackage{tikz}`,
    String.raw`\begin{tikzpicture}\draw (0,0)--(1,1);`,
    String.raw`\begin{tikzpicture}\end{tikzcd}`,
    String.raw`\begin{tikzpicture}\begin{axis}\end{tikzcd}\end{tikzpicture}`,
    String.raw`\begin{figure}\begin{tikzpicture}\end{tikzpicture}\end{figure}`,
    String.raw`\end{document}` + environment,
    String.raw`\def\wrapper{}` + environment,
    String.raw`\usepackage{tikz} \parindent=0pt` + environment,
    String.raw`\usepackage{tikz} \textbf{Intro}` + environment,
    String.raw`\usepackage{tikz} {Intro}` + environment,
    String.raw`\usepackage{tikz} 0pt` + environment,
    String.raw`\usepackage` + environment,
    String.raw`\begin{tikzpicture}\def\foo{bar}\end{tikzpicture}`,
    String.raw`\begin{tikzpicture}\verb|\end{tikzpicture}|\end{tikzpicture}`,
    String.raw`\begin{verbatim}` + environment + String.raw`\end{verbatim}`,
    String.raw`\begin{tikzpicture}\begin{verbatim}text\end{verbatim}\end{tikzpicture}`,
    "hello\n" + environment,
    environment + "\ntext",
    environment + String.raw`\caption{Sketch}`,
    "\\usepackage{tikz\n" + environment,
    String.raw`\begin{tikzpicture}\node {\end{tikzpicture}`,
    String.raw`\begin{tikzpicture}[red\end{tikzpicture}`,
  ]) assert.equal(prepareTexSource(source), source);
});

test("a classed block with trailing content gets only the existing class normalization", () => {
  const declaration = String.raw`\documentclass{article}`;
  const body = String.raw`\begin{tikzpicture}\end{tikzpicture}\caption{Sketch}`;
  assert.equal(prepareTexSource(declaration + "\n" + body), " ".repeat(declaration.length) + "\n" + body);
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

test("malformed declarations and token-changing primitives are left for honest TeX diagnostics", () => {
  for (const source of [String.raw`\documentclass[12pt{article}` + body, String.raw`\documentclass{article` + body,
    String.raw`\catcode` + body, String.raw`\def\wrapper{\documentclass{article}}` + body,
    String.raw`\let\wrapper\documentclass{article}` + body, String.raw`\string\documentclass{article}` + body,
    String.raw`\begin{verbatim}\documentclass{article}` + body, "{" + body]) {
    assert.equal(prepareTexSource(source), source);
  }
});
