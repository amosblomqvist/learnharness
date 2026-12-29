/** A linkedom page and a fake host for the word page's DOM tests. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import type { PluginButtonProps, PluginDisclosureProps, PluginPopoverProps, PluginScrollAreaProps, PluginSelectProps, PluginWidgetOptions } from "learnharness-plugin-api";
import { mountWordsView, type WordsDeps, type WordsOverview } from "../../src/repository/page/words-view.ts";
import { createWordsControls, mountWordsToolbar } from "../../src/repository/page/words-toolbar.ts";
import { words } from "./page/words-fixtures.ts";

// linkedom (the app's DOM for tests) is loaded untyped: its declarations do not check under this plugin's settings.
const linkedom = createRequire(import.meta.url)("linkedom") as { parseHTML(html: string): { document: Document } };
export const newDocument = () => linkedom.parseHTML("<html><body></body></html>").document;
export const flush = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); };

/** Inputs use an input event; the settings tests' select needs an explicit option in linkedom. */
export function change(node: HTMLInputElement | HTMLSelectElement, value: string) {
  if (node.tagName === "SELECT") {
    const options = [...(node as HTMLSelectElement).options];
    for (const option of options) if (option.value !== value) option.selected = false;
    for (const option of options) if (option.value === value) option.selected = true;
  } else node.value = value;
  node.dispatchEvent(new node.ownerDocument.defaultView!.Event(node.tagName === "SELECT" ? "change" : "input"));
}
const selectProps = new WeakMap<HTMLButtonElement, PluginSelectProps>();
export function select(root: HTMLElement, name: string): HTMLButtonElement {
  return root.querySelector(`[data-control="${name}"] .host-select`) as HTMLButtonElement;
}
export function selectOptions(node: HTMLButtonElement): readonly string[] {
  return selectProps.get(node)!.options.map(option => option.label);
}
/** Propose a selection as the host menu would, not by mutating the controlled value. */
export function choose(node: HTMLButtonElement, value: string) {
  const props = selectProps.get(node)!;
  assert.ok(!props.disabled && props.options.some(option => option.value === value && !option.disabled), `enabled option: ${value}`);
  void props.onChange(value);
}
/** Keyboard focus for linkedom, which has none: `focus()` moves it and `document.activeElement` reads it, falling back
 * to the body once the focused node left the page, as a browser does. */
export function trackFocus(document: Document, onFocus?: (options?: FocusOptions) => void) {
  let focused: Element | null = null;
  // On each element kind the page focuses, so an earlier stub on one of them does not hide this one.
  for (const tag of ["div", "button", "select", "input", "textarea", "h3", "section", "aside", "body"]) {
    Object.defineProperty(Object.getPrototypeOf(document.createElement(tag)), "focus", { configurable: true, writable: true, value(this: Element, options?: FocusOptions) { focused = this; onFocus?.(options); } });
  }
  Object.defineProperty(document, "activeElement", { configurable: true, get: () => (focused && document.contains(focused) ? focused : document.body) });
  return () => document.activeElement;
}
/** A key press on `node`, bubbling. */
export function press(node: EventTarget & { ownerDocument?: Document | null }, key: string) {
  const document = (node as Node).ownerDocument ?? (node as unknown as Document);
  const event = new document.defaultView!.Event("keydown", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "key", { value: key });
  node.dispatchEvent(event);
  return event;
}

export const overview = (partial: Partial<WordsOverview> = {}): WordsOverview => ({
  status: { running: false, waitingForModels: false, lastError: null, lastRunAt: "2026-11-28T07:14:00Z" },
  languages: [{ code: "ar", name: "Arabic", dueToday: 0, chats: 1, items: 1, skipped: 0 }, { code: "de", name: "German", dueToday: 1, chats: 1, items: 1, skipped: 0 },
    { code: "ru", name: "Russian", dueToday: 0, chats: 1, items: 1, skipped: 0 }, { code: "zh", name: "Chinese", dueToday: 3, chats: 4, items: 7, skipped: 1 }],
  dueToday: 4, items: words(), recentLanguage: "zh", pronunciationsNeeded: 4, ...partial,
});

/** Like the host's button: the label is its accessible name only when it is icon-only, else its text. */
function mountButton(root: HTMLElement, first: PluginButtonProps, { signal }: PluginWidgetOptions) {
  let props = first;
  const node = root.ownerDocument.createElement("button");
  node.type = "button";
  node.className = "host-button";
  node.addEventListener("click", () => { if (!props.disabled) void props.onClick(); });
  const draw = () => {
    node.innerHTML = props.icon ?? "";
    if (!props.iconOnly) node.append(props.label);
    if (props.iconOnly) node.setAttribute("aria-label", props.label); else node.removeAttribute("aria-label");
    node.dataset.variant = props.variant ?? "default";
    node.dataset.size = props.size ?? "default";
    node.disabled = !!props.disabled;
  };
  draw();
  root.append(node);
  const dispose = () => { node.remove(); signal.removeEventListener("abort", dispose); };
  signal.addEventListener("abort", dispose, { once: true });
  return { update(next: Partial<PluginButtonProps>) { props = { ...props, ...next }; draw(); }, dispose };
}

function mountSelect(root: HTMLElement, props: PluginSelectProps, { signal }: PluginWidgetOptions) {
  const button = root.ownerDocument.createElement("button");
  button.type = "button";
  button.className = "host-select";
  button.setAttribute("aria-haspopup", "menu");
  const update = (patch: Partial<PluginSelectProps>) => {
    props = { ...props, ...patch };
    const selected = props.options.find(option => option.value === props.value);
    assert.ok(selected, `select has its controlled value: ${props.value}`);
    selectProps.set(button, props);
    button.value = props.value;
    button.textContent = selected.label;
    button.setAttribute("aria-label", props.label);
    button.disabled = !!props.disabled;
  };
  update({});
  root.append(button);
  const dispose = () => { button.remove(); selectProps.delete(button); signal.removeEventListener("abort", dispose); };
  signal.addEventListener("abort", dispose, { once: true });
  return { update, dispose, focus: () => button.focus() };
}

export function mountDisclosure(root: HTMLElement, props: PluginDisclosureProps, { signal }: PluginWidgetOptions) {
  const button = root.ownerDocument.createElement("button");
  button.type = "button";
  button.className = "host-disclosure";
  button.addEventListener("click", () => { if (!props.disabled) void props.onChange(!props.expanded); });
  const body = root.ownerDocument.createElement("div");
  const update = (patch: Partial<PluginDisclosureProps>) => {
    props = { ...props, ...patch };
    button.textContent = props.label;
    button.setAttribute("aria-expanded", String(props.expanded));
    button.disabled = !!props.disabled;
    if (!props.expanded) { body.replaceChildren(); body.remove(); return; }
    assert.notEqual(typeof props.content, "function", "the plugin supplies the disclosure's DOM");
    if (body.firstChild !== props.content) body.replaceChildren(props.content as HTMLElement);
    if (!root.contains(body)) root.append(body);
  };
  root.append(button);
  update({});
  const dispose = () => { root.replaceChildren(); signal.removeEventListener("abort", dispose); };
  signal.addEventListener("abort", dispose, { once: true });
  return { update, dispose, focus: () => button.focus() };
}

function mountScrollArea(root: HTMLElement, props: PluginScrollAreaProps, { signal }: PluginWidgetOptions) {
  const node = root.ownerDocument.createElement("div");
  node.className = "host-scroll-area";
  node.scrollTop = 0;
  const update = (patch: Partial<PluginScrollAreaProps>) => {
    if (patch.content && patch.content !== props.content) node.scrollTop = 0;
    props = { ...props, ...patch };
    assert.notEqual(typeof props.content, "function", "the panel supplies one DOM body");
    if (node.firstChild !== props.content) node.replaceChildren(props.content as HTMLElement);
    if (props.label) node.setAttribute("aria-label", props.label);
  };
  update({});
  root.append(node);
  const dispose = () => { node.remove(); signal.removeEventListener("abort", dispose); };
  signal.addEventListener("abort", dispose, { once: true });
  return { update, dispose, get scrollTop() { return node.scrollTop; }, set scrollTop(top: number) { node.scrollTop = top; } };
}

/** A host-owned, portalled popover with a separate signal for its content. */
function openPopover(anchor: HTMLElement, props: PluginPopoverProps, { signal }: PluginWidgetOptions) {
  const document = anchor.ownerDocument;
  const node = document.createElement("div");
  node.setAttribute("role", "dialog");
  node.setAttribute("aria-label", props.title);
  document.body.append(node);
  assert.equal(typeof props.content, "function");
  const content = props.content as Exclude<PluginPopoverProps["content"], HTMLElement>;
  // As the app does in development: it mounts the content twice, and the first mount's cleanup runs last.
  const first = new AbortController(), firstCleanup = content(node, first.signal);
  first.abort();
  node.replaceChildren();
  const lifetime = new AbortController();
  const cleanup = content(node, lifetime.signal);
  if (typeof firstCleanup === "function") firstCleanup();
  const dispose = () => {
    lifetime.abort();
    if (typeof cleanup === "function") cleanup();
    node.remove();
    signal.removeEventListener("abort", dispose);
  };
  signal.addEventListener("abort", dispose, { once: true });
  node.addEventListener("keydown", event => {
    if (event.defaultPrevented || (event as KeyboardEvent).key !== "Escape") return;
    event.preventDefault();
    void props.onClose?.();
    dispose();
    anchor.focus({ preventScroll: true });
  });
  node.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
  return { update() {}, dispose };
}

/** For tests that don't need to exercise Home's separate mount lifetimes. */
export function mountWordPage(container: HTMLElement, signal: AbortSignal, deps: ReturnType<typeof fakeDeps>) {
  const controls = createWordsControls();
  mountWordsToolbar(container, deps.ui, signal, controls);
  mountWordsView(container, signal, deps, controls);
}

export type Handler = (input: unknown) => unknown;
export function fakeDeps(_document: Document, handlers: Record<string, Handler>, extra: Partial<WordsDeps> = {}) {
  const listeners = new Set<(event: { topic: string; data?: unknown }) => void>();
  const resyncs = new Set<() => void>();
  const calls: { method: string; input: unknown }[] = [];
  const sessions: string[] = [];
  let settings = 0;
  const deps: WordsDeps = {
    call: async <T>(method: string, input?: unknown) => {
      calls.push({ method, input });
      const handler = handlers[method];
      if (!handler) throw new Error(`No handler ${method}`);
      return await handler(input) as T;
    },
    ui: { mountButton, mountSelect, mountDisclosure, mountScrollArea },
    app: { openSession: id => { sessions.push(id); }, openSettings: () => { settings++; } },
    onNotification: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    onResync: listener => { resyncs.add(listener); return () => { resyncs.delete(listener); }; },
    ...extra,
  };
  return Object.assign(deps, {
    ui: { openPopover, ...deps.ui },
    calls, sessions, settingsOpened: () => settings,
    notify(topic: string, data?: unknown) { for (const l of [...listeners]) l({ topic, data }); },
    resync() { for (const l of [...resyncs]) l(); },
  });
}
