import { Compartment, EditorState } from "@codemirror/state";
import { drawSelection, EditorView, keymap, lineNumbers } from "@codemirror/view";
import { standardKeymap, history, historyKeymap, indentMore, insertNewlineAndIndent } from "@codemirror/commands";
import { bracketMatching, indentUnit, LanguageDescription, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { oneDarkHighlightStyle } from "@codemirror/theme-one-dark";
import type { PluginI18n, PluginQuestionAnswerState, PluginQuestionEditorHandle, PluginQuestionEditorProps, PluginProblemEditorHandle, PluginProblemEditorProps } from "learnharness-plugin-api";
import { isReady, normalizeLineEndings, type CodingPayload, type CodingQuestionPayload } from "./contract.ts";
import { supportsSyntaxDiagnostics, syntaxDiagnosticsExtension } from "./diagnostics.ts";
import { createTranslator } from "./i18n.ts";

export function findLanguage(name: string): LanguageDescription | null {
  return LanguageDescription.matchLanguageName(languages, name.trim(), false);
}

function codeFromAnswer(answer: PluginQuestionAnswerState, i18n?: Partial<PluginI18n> | null): string {
  if (answer.status === "empty") return "";
  if (typeof answer.value !== "string") throw new Error(createTranslator(i18n).t("editor.answerRequired"));
  return normalizeLineEndings(answer.value);
}

/** Every editor is owned by one host mount; no global editor or plugin draft store. */
function createCodeView(container: HTMLElement, language: string, code: string, active: boolean, onChange?: (code: string) => void, i18n?: Partial<PluginI18n> | null) {
  const tr = createTranslator(i18n);
  const document = container.ownerDocument;
  const frame = document.createElement("div");
  frame.className = "lh-coding-question";
  const header = document.createElement("div");
  header.className = "lh-coding-question__header";
  const label = document.createElement("span");
  label.textContent = language;
  const status = document.createElement("span");
  status.setAttribute("role", "status");
  header.append(label, status);
  frame.append(header);
  container.append(frame);

  let disposed = false;
  let applyingControlledUpdate = false;
  let statusKey: "editor.plainText" | "editor.loadingHighlighting" | null = null;
  let diagnosticsEnabled = false;
  const editable = new Compartment();
  const contentAttrs = new Compartment();
  const languageSupport = new Compartment();
  const diagnostics = new Compartment();
  const ariaLabel = () => tr.t(onChange ? "editor.ariaAnswer" : "editor.ariaSubmitted");
  const reservedKeys = new Set(["Tab", "Shift-Tab", "Enter", "Shift-Enter", "Mod-Enter", "Escape"]);
  const view = new EditorView({
    parent: frame,
    state: EditorState.create({
      doc: normalizeLineEndings(code),
      extensions: [
        lineNumbers(),
        history(),
        drawSelection(),
        bracketMatching(),
        EditorState.tabSize.of(4),
        indentUnit.of("    "),
        syntaxHighlighting(oneDarkHighlightStyle),
        contentAttrs.of(EditorView.contentAttributes.of({ "aria-label": ariaLabel() })),
        editable.of([EditorState.readOnly.of(!active), EditorView.editable.of(active)]),
        languageSupport.of([]),
        diagnostics.of([]),
        keymap.of([...standardKeymap, ...historyKeymap].filter(binding => ![binding.key, binding.mac, binding.win, binding.linux].some(key => key !== undefined && reservedKeys.has(key)))),
        EditorView.updateListener.of(update => {
          if (update.docChanged && !disposed && !applyingControlledUpdate && onChange) onChange(update.state.doc.toString());
        }),
      ],
    }),
  });

  const setStatus = (key: typeof statusKey) => {
    statusKey = key;
    status.textContent = key ? tr.t(key) : "";
  };
  const unsubscribeLocale = tr.onChange(() => {
    if (disposed) return;
    if (statusKey) status.textContent = tr.t(statusKey);
    view.dispatch({
      effects: [
        contentAttrs.reconfigure(EditorView.contentAttributes.of({ "aria-label": ariaLabel() })),
        ...(diagnosticsEnabled ? [diagnostics.reconfigure(syntaxDiagnosticsExtension(() => tr.t("diagnostics.syntaxProblem")))] : []),
      ],
    });
  });

  const languageDescription = findLanguage(language);
  if (!languageDescription) setStatus("editor.plainText");
  else {
    setStatus("editor.loadingHighlighting");
    void languageDescription.load().then(support => {
      if (disposed) return;
      // Catalog support may include tag insertion, completion keymaps or other
      // editing helpers. Install only its language/parser, never those extras.
      diagnosticsEnabled = Boolean(onChange && supportsSyntaxDiagnostics(languageDescription.name));
      view.dispatch({ effects: [
        languageSupport.reconfigure(support.language),
        ...(diagnosticsEnabled ? [diagnostics.reconfigure(syntaxDiagnosticsExtension(() => tr.t("diagnostics.syntaxProblem")))] : []),
      ] });
      setStatus(null);
    }).catch(() => {
      if (!disposed) setStatus("editor.plainText");
    });
  }

  return {
    frame, view,
    update(code: string, nextActive: boolean) {
      if (disposed) return;
      const nextCode = normalizeLineEndings(code);
      const codeChanged = view.state.doc.toString() !== nextCode;
      const activeChanged = active !== nextActive;
      if (!codeChanged && !activeChanged) return;
      applyingControlledUpdate = true;
      try {
        view.dispatch({
          ...(codeChanged ? { changes: { from: 0, to: view.state.doc.length, insert: nextCode } } : {}),
          ...(activeChanged ? { effects: editable.reconfigure([EditorState.readOnly.of(!nextActive), EditorView.editable.of(nextActive)]) } : {}),
        });
        active = nextActive;
      } finally { applyingControlledUpdate = false; }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribeLocale();
      view.destroy();
      frame.remove();
    },
  };
}

/** The manifest stylesheet can load after the frontend module. Check only
 * our frame, whose content box changes when the stylesheet adds its border. */
function waitForEditorStyles(frame: HTMLElement, win: Window, signal: AbortSignal) {
  const styled = () => win.getComputedStyle(frame).getPropertyValue("--lh-coding-editor-ready").trim() === "1";
  if (styled() || signal.aborted) return;
  return new Promise<void>(resolve => {
    const observer = new ResizeObserver(() => { if (styled()) finish(); });
    const finish = () => {
      observer.disconnect();
      signal.removeEventListener("abort", finish);
      resolve();
    };
    signal.addEventListener("abort", finish, { once: true });
    observer.observe(frame);
  });
}

/** FontFaceSet readiness itself is not cancellable. On disposal, release the
 * waiting measurement and leave only an inert callback on the font promise. */
function waitForEditorFonts(fonts: FontFaceSet | undefined, signal: AbortSignal) {
  if (!fonts || signal.aborted) return;
  return new Promise<void>(resolve => {
    const settled = () => finish?.();
    let finish: (() => void) | undefined = () => {
      finish = undefined;
      signal.removeEventListener("abort", settled);
      resolve();
    };
    signal.addEventListener("abort", settled, { once: true });
    void fonts.ready.then(settled, settled);
  });
}

/** Measure only the posed code. A clipped, noninteractive probe in our own
 * editor inherits CodeMirror's font, tab stops, line padding and gutter CSS.
 * Neither virtualized live lines nor the live line count are inputs. */
async function preferredStarterWidth({ frame, view }: ReturnType<typeof createCodeView>, starter: string, signal: AbortSignal) {
  const doc = frame.ownerDocument, win = doc.defaultView;
  if (!starter || signal.aborted || !frame.isConnected || !win) return;
  await waitForEditorStyles(frame, win, signal);
  if (signal.aborted) return;
  await waitForEditorFonts(doc.fonts, signal);
  if (signal.aborted || !frame.isConnected) return;
  const node = (className: string) => {
    const el = doc.createElement("div");
    el.className = className;
    return el;
  };
  const clip = node("");
  clip.setAttribute("aria-hidden", "true");
  clip.style.cssText = "position:absolute;inset:0 auto auto 0;width:0;height:0;overflow:hidden;visibility:hidden;pointer-events:none";
  const scroller = node("cm-scroller");
  scroller.style.cssText = "width:max-content;height:auto;max-height:none;min-height:0;overflow:visible";
  const gutters = node("cm-gutters cm-gutters-before");
  const numbers = node("cm-gutter cm-lineNumbers");
  const spacer = node("cm-gutterElement");
  // CodeMirror reserves the highest same-digit number as its gutter spacer.
  spacer.textContent = "9".repeat(String(starter.split("\n").length).length);
  numbers.append(spacer); gutters.append(numbers);
  const content = node("cm-content");
  content.style.tabSize = String(view.state.tabSize);
  const line = node("cm-line");
  line.textContent = starter;
  content.append(line); scroller.append(gutters, content); clip.append(scroller);
  view.dom.append(clip);
  try {
    const width = scroller.getBoundingClientRect().width;
    if (width <= 0) return;
    const css = win.getComputedStyle(frame);
    return Math.ceil(width + (parseFloat(css.borderLeftWidth) || 0) + (parseFloat(css.borderRightWidth) || 0));
  } finally { clip.remove(); }
}

type CodeEditorProps = Pick<PluginQuestionEditorProps, "answer" | "active" | "signal" | "onChange"> & {
  readonly input: { payload: Pick<CodingPayload, "language" | "starterCode"> };
};

function mountCodeEditor(container: HTMLElement, props: CodeEditorProps, i18n?: Partial<PluginI18n> | null): PluginQuestionEditorHandle {
  let disposed = false;
  let active = props.active;
  let widthMeasurement: AbortController | undefined;
  const starter = normalizeLineEndings(props.input.payload.starterCode ?? "");
  const initialCode = props.answer.status === "empty" ? starter : codeFromAnswer(props.answer, i18n);
  const publish = (code: string) => {
    if (!disposed && !props.signal.aborted) props.onChange({ status: isReady(code) ? "ready" : "unready", value: code });
  };
  const editor = createCodeView(container, props.input.payload.language, initialCode, active, code => {
    if (active) publish(code);
  }, i18n);
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    widthMeasurement?.abort();
    props.signal.removeEventListener("abort", dispose);
    editor.dispose();
  };
  if (props.signal.aborted) dispose();
  else {
    props.signal.addEventListener("abort", dispose, { once: true });
    publish(initialCode);
  }
  return {
    update(next) {
      if (disposed) return;
      active = next.active;
      editor.update(codeFromAnswer(next.answer, i18n), active);
    },
    focus() { if (!disposed && active) editor.view.focus(); },
    getPreferredContentWidth() {
      if (disposed || !starter) return;
      widthMeasurement ??= new AbortController();
      return preferredStarterWidth(editor, starter, widthMeasurement.signal);
    },
    handleKeyDown(key) {
      if (disposed || !active || props.signal.aborted) return "pass";
      if (key === "Tab") { indentMore(editor.view); return "handled"; }
      if (key === "Enter" || key === "Shift+Enter") { insertNewlineAndIndent(editor.view); return "handled"; }
      return "pass";
    },
    dispose,
  };
}

export function mountAnswerEditor(container: HTMLElement, props: PluginQuestionEditorProps<CodingQuestionPayload>, i18n?: Partial<PluginI18n> | null): PluginQuestionEditorHandle {
  return mountCodeEditor(container, props, i18n);
}

/** Adapt only the public controlled-state vocabulary; no fabricated question identity. */
export function mountSubmissionEditor(container: HTMLElement, props: PluginProblemEditorProps<CodingPayload>, i18n?: Partial<PluginI18n> | null): PluginProblemEditorHandle {
  const handle = mountCodeEditor(container, {
    input: props.input, signal: props.signal, active: props.active,
    answer: props.submission, onChange: props.onChange,
  }, i18n);
  return {
    ...handle,
    update(next) { handle.update({ answer: next.submission, active: next.active }); },
  };
}

export function mountAnswered(container: HTMLElement, props: {
  readonly input: { payload: Pick<CodingPayload, "language"> };
  readonly signal: AbortSignal;
  readonly answer: string;
}, i18n?: Partial<PluginI18n> | null): () => void {
  const editor = createCodeView(container, props.input.payload.language, props.answer, false, undefined, i18n);
  const dispose = () => {
    props.signal.removeEventListener("abort", dispose);
    editor.dispose();
  };
  if (props.signal.aborted) dispose();
  else props.signal.addEventListener("abort", dispose, { once: true });
  return dispose;
}
