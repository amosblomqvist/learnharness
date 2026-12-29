import assert from "node:assert/strict";
import { test } from "node:test";
import type { PluginSettingsSchema } from "learnharness-plugin-api";
import { mountSettings } from "../../src/speech/settings-view.ts";
import { flush, newDocument, press, trackFocus } from "../repository/words-dom.ts";
import { popovers } from "./voice-rows.ts";

// The Text-to-speech settings' "Voice per language" section.
const diego = { voiceId: "voice-diego", name: "Diego", labels: { gender: "male" } };
const lucia = { voiceId: "voice-lucia", name: "Lucía" };
const roger = { voiceId: "voice-roger", name: "Roger - Laid-Back, Casual", labels: { gender: "male", age: "middle_aged", accent: "american", description: "classy" } };

function page(options: { languages: string[]; languageVoices?: Record<string, { voiceId: string; name?: string }>; voices?: { voiceId: string; name?: string }[] }) {
  const document = newDocument();
  trackFocus(document);
  const popover = popovers(document);
  const container = document.createElement("div");
  document.body.append(container);
  const calls: [string, unknown][] = [];
  const listeners = new Set<(event: { topic: string; data: unknown }) => void>();
  let languages = options.languages;
  let languageVoices = options.languageVoices;
  let hasKey = true, keyEpoch = "first", keyRevision = 1, voices = options.voices ?? [diego, lucia] as { voiceId: string; name?: string }[];
  let held: Promise<void> | undefined;
  const status = () => ({
    providers: [{ id: "elevenlabs", label: "ElevenLabs" }], provider: "elevenlabs", hasKey, keyRevision, keyEpoch, voiceId: "voice-1", modelId: "m", ready: true,
    dialogue: { modelId: "eleven_v4", voices: [], showQuestions: "start", pauseSeconds: 0.4, showSpeaker: true, ready: false },
    ...(languageVoices ? { languageVoices } : {}), voicesReadable: true,
  });
  const handlers: Record<string, (input: unknown) => unknown> = {
    "get-status": () => status(),
    "list-models": () => ({ models: [], dialogueModels: [], status: status() }),
    "list-voices": async () => { const answer = { voices, status: status() }; await held; return answer; },
    "get-settings": () => ({ settings: { languages } }),
    "set-language-voice": async input => { const { language, voiceId } = input as { language: string; voiceId: string }; languageVoices = { ...languageVoices, [language]: [diego, lucia].find(voice => voice.voiceId === voiceId)! }; const answer = status(); await held; return answer; },
    "remove-language-voice": input => { const { [(input as { language: string }).language]: _, ...rest } = languageVoices ?? {}; languageVoices = Object.keys(rest).length ? rest : undefined; return status(); },
  };
  const schemas = new Map<HTMLElement, PluginSettingsSchema>();
  const ctx = {
    call: async (method: string, input?: unknown) => { calls.push([method, input]); const handler = handlers[method]; if (!handler) throw new Error(`no ${method}`); return handler(input); },
    ui: { openPopover: popover.openPopover, mountSettingsRows: (slot: HTMLElement, schema: PluginSettingsSchema) => { schemas.set(slot, schema); return { update: (next: PluginSettingsSchema) => { schemas.set(slot, next); } }; } },
    onNotification: (listener: (event: { topic: string; data: unknown }) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    signal: new AbortController().signal,
  };
  mountSettings(container, new AbortController().signal, ctx as never);
  const section = () => container.querySelector<HTMLElement>("[data-testid=listening-settings-languages]");
  const rows = () => [...(section()?.querySelectorAll<HTMLElement>(".lh-row") ?? [])].map(popover.read);
  const row = (key: string) => popover.read(container.querySelector<HTMLElement>(`[data-plugin-setting=${key}]`)!);
  return { container, calls, section, rows, row, popover, document, setLanguages: (next: string[]) => { languages = next; }, notify: (topic: string) => { for (const listener of listeners) listener({ topic, data: {} }); },
    replaceKey: (next: { hasKey: boolean; voices: typeof voices }) => { hasKey = next.hasKey; voices = next.voices; keyRevision++; for (const listener of listeners) listener({ topic: "status-changed", data: status() }); },
    /** The backend started again: its count begins anew. */
    restart: (next: { hasKey?: boolean; voices: typeof voices }) => { hasKey = next.hasKey ?? hasKey; voices = next.voices; keyEpoch = "second"; keyRevision = 0; for (const listener of listeners) listener({ topic: "status-changed", data: status() }); },
    /** The next voice lists and voice choices wait until the returned function is called. */
    holdVoices: () => { let release!: () => void; held = new Promise<void>(resolve => { release = resolve; }); return () => { held = undefined; release(); }; } };
}

test("Voice per language sits inside Listening questions, with the hint and one row per listed language, the listening voice by default", async () => {
  const p = page({ languages: ["de", "fr"] });
  await flush();
  const section = p.section()!;
  assert.ok(section, "the section is shown");
  assert.equal(section.parentElement?.getAttribute("data-testid"), "listening-settings-listening");
  assert.equal(section.querySelector("h4")?.textContent, "Voice per language");
  assert.equal(section.querySelector("p")?.textContent, "A language with no voice of its own uses the listening voice.");
  assert.deepEqual(p.rows().map(row => [row.label, row.value]), [["German voice", ""], ["French voice", ""]]);
  assert.deepEqual(p.rows()[0]!.options(), [["", "Same as the listening voice"], ["voice-diego", "Diego", "male"], ["voice-lucia", "Lucía"]]);
  assert.equal(p.rows()[0]!.description, "No German voice yet: the listening voice speaks German.");
  assert.equal(p.row("voice").description, "Speaks every language that has no voice of its own below.");
});

test("choosing a language's voice saves it, Same as the listening voice removes it, and a saved voice of a language no longer listed keeps its row", async () => {
  const p = page({ languages: ["de"], languageVoices: { es: lucia } });
  await flush();
  assert.deepEqual(p.rows().map(row => [row.label, row.value]), [["German voice", ""], ["Spanish voice", "voice-lucia"]]);
  assert.equal(p.rows()[1]!.description, undefined, "no status line once a voice is set");
  await p.rows()[0]!.onChange("voice-diego");
  await flush();
  assert.deepEqual(p.calls.filter(([method]) => method.endsWith("language-voice")), [["set-language-voice", { language: "de", voiceId: "voice-diego" }]]);
  assert.equal(p.rows()[0]!.value, "voice-diego");
  await p.rows()[1]!.onChange("");
  await flush();
  assert.deepEqual(p.calls.filter(([method]) => method.endsWith("language-voice")).at(-1), ["remove-language-voice", { language: "es" }]);
  assert.deepEqual(p.rows().map(row => row.label), ["German voice"], "Spanish is not in the list and has no voice any more");
});

test("the rows follow the repository's languages list, and the section is hidden while there is none", async () => {
  const p = page({ languages: [] });
  await flush();
  assert.equal(p.section()!.hidden, true);
  p.setLanguages(["ja"]);
  p.notify("changed");
  await flush();
  assert.equal(p.section()!.hidden, false);
  assert.deepEqual(p.rows().map(row => row.label), ["Japanese voice"]);
});

test("a key replaced elsewhere reloads the lists, and a reply from before it is dropped", async () => {
  const p = page({ languages: ["de"] });
  await flush();
  const listed = () => p.calls.filter(([method]) => method === "list-voices").length;
  assert.equal(listed(), 1);
  // Replaced in another window: still a saved key, so only the revision tells.
  p.replaceKey({ hasKey: true, voices: [lucia] });
  await flush();
  assert.equal(listed(), 2);
  assert.deepEqual(p.rows()[0]!.options().map(option => option[0]), ["", "voice-lucia"]);
  // A list still on its way when the key is removed must not bring the old status back.
  const release = p.holdVoices();
  p.replaceKey({ hasKey: true, voices: [diego] });
  await flush();
  p.replaceKey({ hasKey: false, voices: [] });
  await flush();
  release();
  await flush();
  assert.equal(p.container.querySelector(".lh-key__status")!.textContent, "not set");
  assert.equal(p.rows()[0]!.disabled, true);
  // A restarted backend counts from the start again; its status is still the newer one.
  p.restart({ voices: [lucia] });
  await flush();
  assert.equal(p.rows()[0]!.disabled, true, "no key, so no list");
  p.replaceKey({ hasKey: true, voices: [lucia] });
  await flush();
  assert.deepEqual(p.rows()[0]!.options().map(option => option[0]), ["", "voice-lucia"]);
});

test("a reply from before the backend restarted is dropped, however high its revision", async () => {
  const p = page({ languages: ["de"] });
  await flush();
  const release = p.holdVoices();
  const choosing = p.rows()[0]!.onChange("voice-diego");
  await flush();
  p.restart({ hasKey: false, voices: [] });
  await flush();
  const asked = p.calls.length;
  release();
  await choosing;
  await flush();
  assert.equal(p.container.querySelector(".lh-key__status")!.textContent, "not set");
  assert.equal(p.calls.length, asked, "no list is asked for with no key");
});

test("a voice shows its name, and under it gender, age and accent separated by commas", async () => {
  const p = page({ languages: [], voices: [roger, diego] });
  await flush();
  assert.deepEqual(p.row("voice").options().slice(0, 2), [["voice-roger", "Roger", "male, middle aged, american"], ["voice-diego", "Diego", "male"]]);
});

test("the voice list takes the arrow keys, starting at the chosen voice", async () => {
  const p = page({ languages: ["de"], languageVoices: { de: diego } });
  await flush();
  press(p.rows()[0]!.trigger, "ArrowDown");
  await flush();
  const list = p.popover.shown()!.querySelector(".lh-voices")!;
  const focused = () => (p.document.activeElement as HTMLElement).dataset.value;
  assert.equal(focused(), "voice-diego");
  press(list, "ArrowDown");
  assert.equal(focused(), "voice-lucia");
  press(list, "Home");
  assert.equal(focused(), "");
});

test("Escape and Tab close the voice list and give focus back to its button; the list opens on the chosen voice", async () => {
  const p = page({ languages: ["de"], languageVoices: { de: diego } });
  await flush();
  const trigger = p.rows()[0]!.trigger;
  for (const key of ["Escape", "Tab"]) {
    press(trigger, "ArrowDown");
    await flush();
    const list = p.popover.shown()!.querySelector<HTMLElement>(".lh-voices")!;
    // As the host does when it has shown the popover: its first button gets focus.
    const first = list.querySelector<HTMLElement>(".lh-voice-option")!;
    first.focus();
    first.dispatchEvent(new p.document.defaultView!.Event("focusin", { bubbles: true }));
    await flush();
    assert.equal((p.document.activeElement as HTMLElement).dataset.value, "voice-diego");
    assert.equal(press(list, key).defaultPrevented, true, "the host leaves this key alone");
    assert.equal(p.document.activeElement, trigger);
    assert.equal(list.isConnected, false);
  }
});
