/** The speech provider's API key, shown the way the app shows its own keys (Settings → Keys): a quiet row with the masked
 * key that opens into a paste field with Save, Cancel and Delete. The settings page and the setup dialog both use it.
 * The field is only ever written: the saved key never comes back from the backend. */
import type { ListeningStatus } from "./backend.ts";
import { element } from "./dom.ts";

const ELEVENLABS_KEYS = "https://elevenlabs.io/app/settings/api-keys";

export function keyFieldState(status: ListeningStatus): KeyFieldState {
  const label = status.providers.find(provider => provider.id === status.provider)?.label ?? "Provider";
  return {
    label: `${label} API key`,
    ...(status.keyMasked ? { masked: status.keyMasked } : {}),
    ...(status.provider === "elevenlabs" ? { docsUrl: ELEVENLABS_KEYS } : {}),
  };
}

export interface KeyFieldState {
  label: string;
  /** The masked saved key, "…ab12 · 64"; undefined while none is saved. */
  masked?: string;
  /** Where to create a key. */
  docsUrl?: string;
}

export interface KeyFieldOptions extends KeyFieldState {
  /** A thrown error is shown under the row and the field stays open. */
  save(key: string): Promise<void>;
  remove?(): Promise<void>;
  /** The setup dialog: the field is open from the start while no key is saved. */
  setup?: boolean;
  signal: AbortSignal;
}

export function mountKeyField(container: HTMLElement, options: KeyFieldOptions): { update(state: KeyFieldState): void; focus(): void } {
  const document = container.ownerDocument;
  const { signal, setup } = options;
  const button = (className: string, text: string) => {
    const node = element(document, "button", className, text);
    node.type = "button";
    return node;
  };
  const link = () => {
    const node = element(document, "a", "lh-key__docs", "key ↗");
    node.target = "_blank";
    node.rel = "noreferrer";
    return node;
  };
  const root = element(document, "div", "lh-key");

  const row = element(document, "div", "lh-key__closed");
  const toggle = button("lh-key__toggle", "");
  const rowLink = link();
  const state = element(document, "span", "lh-key__status");
  state.id = `lh-key-status-${crypto.randomUUID()}`;
  toggle.setAttribute("aria-describedby", state.id);
  row.append(toggle, rowLink, state);

  const editor = element(document, "div", "lh-key__editor");
  const name = element(document, "span", "lh-key__name");
  const input = element(document, "input", "lh-key__input");
  input.type = "text";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.placeholder = "Paste key…";
  const save = button("lh-key__save", "Save");
  const cancel = button("lh-key__cancel", "Cancel");
  const remove = button("lh-key__delete", "Delete");
  const editorLink = link();
  editor.append(name, input, ...(setup ? [editorLink] : []), save, cancel, remove);

  const error = element(document, "p", "lh-key__error");
  error.setAttribute("role", "alert");
  root.append(row, editor, error);
  container.append(root);

  let current: KeyFieldState = options;
  let open = setup === true && !options.masked;
  let busy = false;
  const render = () => {
    row.hidden = open;
    editor.hidden = !open;
    toggle.textContent = current.label;
    toggle.setAttribute("aria-expanded", String(open));
    name.textContent = current.label;
    input.setAttribute("aria-label", current.label);
    state.textContent = current.masked ?? "not set";
    for (const node of [rowLink, editorLink]) {
      node.hidden = !current.docsUrl;
      if (current.docsUrl) node.href = current.docsUrl;
    }
    input.disabled = busy;
    cancel.disabled = busy;
    // With no key saved yet, the setup dialog has nothing to go back to.
    cancel.hidden = setup === true && !current.masked;
    remove.disabled = busy;
    save.disabled = busy || !input.value.trim();
    remove.hidden = !current.masked || !options.remove;
  };
  const show = (next: boolean) => {
    open = next;
    render();
    (next ? input : toggle).focus();
  };
  const run = async (operation: () => Promise<void>, done: () => void) => {
    if (busy) return;
    busy = true;
    error.textContent = "";
    render();
    let failed = false;
    try { await operation(); }
    catch (cause) { failed = true; if (!signal.aborted) error.textContent = cause instanceof Error && cause.message ? cause.message : "Couldn't save. Try again."; }
    busy = false;
    if (signal.aborted) return;
    render();
    if (failed) input.focus();
    else done();
  };
  const submit = () => {
    const key = input.value.trim();
    if (key) void run(() => options.save(key), () => { input.value = ""; show(false); });
  };

  toggle.addEventListener("click", () => show(true), { signal });
  input.addEventListener("input", render, { signal });
  input.addEventListener("keydown", event => { if (event.key === "Enter") { event.preventDefault(); submit(); } }, { signal });
  save.addEventListener("click", submit, { signal });
  cancel.addEventListener("click", () => show(false), { signal });
  remove.addEventListener("click", () => { void run(async () => { await options.remove!(); }, () => input.focus()); }, { signal });
  // Escape closes the open row and leaves the settings open. In the setup dialog it closes the dialog.
  editor.addEventListener("keydown", event => {
    if (event.key === "Escape" && !setup) { event.preventDefault(); show(false); }
  }, { signal });
  signal.addEventListener("abort", () => root.remove(), { once: true });
  render();

  return {
    update(next) { current = next; render(); },
    focus() { (open ? input : toggle).focus(); },
  };
}
