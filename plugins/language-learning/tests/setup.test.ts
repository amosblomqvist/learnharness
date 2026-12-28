import assert from "node:assert/strict";
import { test } from "node:test";
import { activateSetup } from "../src/setup.ts";
import { mountKeyField } from "../src/speech/key-field.ts";
import { flush, newDocument, press, trackFocus } from "./repository/words-dom.ts";

// First-time setup: the sidebar button, the two dialogs and the API key row they share with the settings page.
function host(options: { languages?: string[]; hasKey?: boolean; saveFails?: string } = {}) {
  const document = newDocument();
  trackFocus(document);
  (globalThis as { document?: Document }).document = document;
  let languages = options.languages ?? [];
  const calls: [string, unknown][] = [];
  const actions = new Map<string, { name: string; icon?: string; run(): unknown }>();
  const placements = new Map<string, { actionId: string; location: string }>();
  const listeners = new Set<(event: { topic: string; data: unknown }) => void>();
  const dialogs: { title: string; node: HTMLElement; open: boolean; close(): void }[] = [];
  const status = () => ({ providers: [{ id: "elevenlabs", label: "ElevenLabs" }], provider: "elevenlabs", hasKey: options.hasKey ?? false, ready: false });
  const ctx = {
    signal: new AbortController().signal,
    call: async (method: string, input?: unknown) => {
      calls.push([method, input]);
      if (method === "get-settings") return { settings: { languages, regions: {} } };
      if (method === "save-repository-settings") { languages = (input as { languages: string[] }).languages; for (const listener of listeners) listener({ topic: "changed", data: {} }); return {}; }
      if (method === "get-status") return status();
      if (method === "save-key") { if (options.saveFails) throw new Error(options.saveFails); return status(); }
      throw new Error(`no ${method}`);
    },
    registerAction: (action: { id: string; name: string; run(): unknown }) => { actions.set(action.id, action); return () => { actions.delete(action.id); }; },
    placeAction: (placement: { id: string; actionId: string; location: string }) => { placements.set(placement.id, placement); return () => { placements.delete(placement.id); }; },
    onNotification: (listener: (event: { topic: string; data: unknown }) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    onResync: () => () => {},
    ui: {
      openDialog: (props: { title: string; content(container: HTMLElement, signal: AbortSignal): void; onClose?(): void }) => {
        const node = document.createElement("div"), scope = new AbortController();
        document.body.append(node);
        const dialog = { title: props.title, node, open: true, close: () => { dialog.open = false; scope.abort(); node.remove(); props.onClose?.(); } };
        dialogs.push(dialog);
        props.content(node, scope.signal);
        return { update() {}, dispose: () => { dialog.open = false; scope.abort(); node.remove(); } };
      },
      mountButton: (container: HTMLElement, props: { label: string; disabled?: boolean; onClick(): unknown }) => {
        const button = document.createElement("button");
        button.textContent = props.label;
        let current = props;
        const draw = () => { if (current.disabled) button.setAttribute("disabled", ""); else button.removeAttribute("disabled"); };
        button.addEventListener("click", () => { if (!current.disabled) void current.onClick(); });
        draw();
        container.append(button);
        return { update: (next: typeof props) => { current = next; draw(); }, dispose: () => button.remove() };
      },
    },
  };
  const stop = activateSetup(ctx as never);
  const click = async (node: Element) => { node.dispatchEvent(new document.defaultView!.Event("click", { bubbles: true })); await flush(); };
  const button = (root: Element, label: string) => [...root.querySelectorAll("button")].find(node => node.textContent === label)!;
  const pick = async (root: Element, name: string) => {
    const input = root.querySelector("input")!;
    input.value = name;
    input.dispatchEvent(new document.defaultView!.Event("input"));
    press(input, "Enter");
    await flush();
  };
  return { document, calls, actions, placements, dialogs, stop, click, button, pick,
    setLanguages: async (next: string[]) => { languages = next; for (const listener of listeners) listener({ topic: "changed", data: {} }); await flush(); },
    saved: () => calls.filter(([method]) => method.startsWith("save-")) };
}

test("the sidebar button is there only while no language is listed", async () => {
  const h = host();
  await flush();
  assert.deepEqual([...h.placements.values()].map(p => [p.actionId, p.location]), [["setup", "sidebar"]]);
  assert.equal(h.actions.get("setup")!.name, "Language Learning");
  assert.match(h.actions.get("setup")!.icon!, /^<svg /);
  await h.setLanguages(["es"]);
  assert.equal(h.placements.size + h.actions.size, 0);
  await h.setLanguages([]);
  assert.equal(h.placements.size, 1, "it returns when the last language is removed");
  h.stop();
  assert.equal(h.placements.size + h.actions.size, 0);
});

test("with a language already listed there is no button", async () => {
  const h = host({ languages: ["es"] });
  await flush();
  assert.equal(h.placements.size + h.actions.size, 0);
});

test("setup saves the languages with Save, then asks for the key, which Later leaves unset", async () => {
  const h = host();
  await flush();
  await h.actions.get("setup")!.run();
  await flush();
  const first = h.dialogs[0]!;
  assert.equal(first.title, "Language Learning");
  assert.ok(h.button(first.node, "Save").hasAttribute("disabled"), "nothing to save yet");
  await h.pick(first.node, "Spanish");
  assert.deepEqual(h.saved(), [], "picking saves nothing");
  await h.click(h.button(first.node, "Save"));
  assert.deepEqual(h.saved(), [["save-repository-settings", { languages: ["es"], regions: {} }]]);
  assert.equal(first.open, false);
  assert.equal(h.placements.size, 0);
  const second = h.dialogs[1]!;
  assert.equal(second.node.querySelector(".lh-key__name")!.textContent, "ElevenLabs API key");
  assert.equal(second.node.querySelector<HTMLElement>(".lh-key__editor")!.hidden, false, "the field is open");
  await h.click(h.button(second.node, "Later"));
  assert.equal(second.open, false);
  assert.equal(h.saved().length, 1);
});

test("the key dialog saves the key and closes; a refused key stays with its reason", async () => {
  for (const saveFails of [undefined, "That does not look like an ElevenLabs API key."]) {
    const h = host({ saveFails });
    await flush();
    await h.actions.get("setup")!.run();
    await flush();
    await h.pick(h.dialogs[0]!.node, "Spanish");
    await h.click(h.button(h.dialogs[0]!.node, "Save"));
    const dialog = h.dialogs[1]!;
    const input = dialog.node.querySelector<HTMLInputElement>(".lh-key__input")!;
    input.value = "  sk_test_key_value_0123456789  ";
    press(input, "Enter");
    await flush();
    assert.deepEqual(h.calls.filter(([method]) => method === "save-key"), [["save-key", { apiKey: "sk_test_key_value_0123456789" }]]);
    assert.equal(dialog.open, saveFails !== undefined);
    if (saveFails) assert.equal(dialog.node.querySelector(".lh-key__error")!.textContent, saveFails);
  }
});

test("a saved key is not asked for again, and closing the first dialog saves nothing", async () => {
  const h = host({ hasKey: true });
  await flush();
  await h.actions.get("setup")!.run();
  await flush();
  h.dialogs[0]!.close();
  assert.equal(h.saved().length, 0);
  assert.equal(h.placements.size, 1);
  await h.actions.get("setup")!.run();
  await flush();
  await h.pick(h.dialogs[1]!.node, "Spanish");
  await h.click(h.button(h.dialogs[1]!.node, "Save"));
  assert.equal(h.dialogs.length, 2);
});

test("the key row in the settings: masked and closed, opens to Save, Cancel and Delete; Escape closes only the row", async () => {
  const document = newDocument();
  trackFocus(document);
  const container = document.createElement("div");
  document.body.append(container);
  const done: string[] = [];
  const field = mountKeyField(container, { label: "ElevenLabs API key", masked: "…cdef · 51", signal: new AbortController().signal,
    save: async key => { done.push(key); }, remove: async () => { done.push("removed"); } });
  const at = <T extends HTMLElement>(selector: string) => container.querySelector<T>(selector)!;
  const click = async (selector: string) => { at(selector).dispatchEvent(new document.defaultView!.Event("click", { bubbles: true })); await flush(); };
  assert.equal(at(".lh-key__status").textContent, "…cdef · 51");
  assert.equal(at(".lh-key__editor").hidden, true);
  await click(".lh-key__toggle");
  assert.equal(at(".lh-key__editor").hidden, false);
  assert.equal(at<HTMLInputElement>(".lh-key__input").value, "", "the saved key is never filled in");
  assert.equal(document.activeElement, at(".lh-key__input"));
  assert.equal(at(".lh-key__delete").hidden, false);
  assert.equal(press(at(".lh-key__input"), "Escape").defaultPrevented, true);
  assert.equal(at(".lh-key__editor").hidden, true);
  await click(".lh-key__toggle");
  await click(".lh-key__delete");
  assert.deepEqual(done, ["removed"]);
  field.update({ label: "ElevenLabs API key" });
  assert.equal(at(".lh-key__status").textContent, "not set");
  assert.equal(at(".lh-key__delete").hidden, true);
  await click(".lh-key__cancel");
  assert.equal(at(".lh-key__editor").hidden, true);
});
