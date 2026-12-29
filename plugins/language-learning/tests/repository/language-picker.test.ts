import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { allLanguages, languageError, searchLanguages } from "../../src/repository/sessions/languages.ts";
import { mountLanguagePicker, voiceNote } from "../../src/repository/language-picker.ts";
import { change, flush, newDocument } from "./words-dom.ts";
import { languagesError } from "../../src/repository/sessions/settings.ts";

it("lists every language the runtime can name, each one a code the languages setting accepts", () => {
  const list = allLanguages();
  assert.ok(list.length > 100, `${list.length} languages`);
  for (const { code } of list) assert.equal(languageError(code), undefined, code);
  assert.equal(languagesError(list.map(language => language.code)), undefined, "all of them together are a valid list");
  assert.deepEqual(list.find(language => language.code === "zh"), { code: "zh", name: "Chinese" });
  assert.ok(list.some(language => language.code === "yue"), "3-letter codes without a 2-letter one are listed");
  assert.ok(!list.some(language => ["spa", "und", "mul", "zxx"].includes(language.code)), "aliases and special codes are left out");
  const names = list.map(language => language.name);
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b, "en")), "sorted by name");
});

it("searches by name and code, best matches first, without the languages already picked", () => {
  const codes = (query: string, picked: string[] = []) => searchLanguages(query, picked).map(language => language.code);
  assert.equal(codes("chinese")[0], "zh", "a name that starts with the query comes first");
  assert.ok(codes("chinese").includes("wuu"), "Wu Chinese matches on a later word");
  assert.ok(codes("chinese").indexOf("zh") < codes("chinese").indexOf("wuu"));
  assert.equal(codes("ES")[0], "es", "an exact code comes first, in any case");
  assert.equal(codes("  span ")[0], "es", "spaces around the query are ignored");
  assert.ok(!codes("chinese", ["zh"]).includes("zh"), "a picked language is not offered again");
  assert.deepEqual(codes("qqqqq"), []);
  assert.equal(searchLanguages("", []).length, allLanguages().length, "an empty query lists everything");
  assert.equal(searchLanguages("", ["es"]).length, allLanguages().length - 1);
});

it("tells whether the voice model can speak a language only while speech is ready", () => {
  const model = { languages: ["en", "es", "zh"] };
  assert.equal(voiceNote({ ready: true, model }, "zh"), "speaks");
  assert.equal(voiceNote({ ready: true, model }, "yue"), "cannot");
  assert.equal(voiceNote({ ready: false, model }, "zh"), undefined, "speech not set up: nothing is shown");
  assert.equal(voiceNote({ ready: true }, "zh"), undefined, "no model snapshot: nothing is shown");
  assert.equal(voiceNote(undefined, "zh"), undefined, "the speech status could not be read");
});

// A chip of a language with regions shows a region select that saves regions.
function mountPicker(picked: string[], regions?: Record<string, string>) {
  const document = newDocument();
  const container = document.createElement("div");
  document.body.append(container);
  const saved: Record<string, string>[] = [];
  const ctx = { call: async () => { throw new Error("no speech"); }, onNotification: () => () => {} };
  const handle = mountLanguagePicker(container, ctx as never, {
    picked, ...(regions ? { regions } : {}), signal: new AbortController().signal,
    save: async () => {}, saveRegions: async next => { saved.push(next); },
  });
  const chip = (code: string) => [...container.querySelectorAll(".lr-languages__chip")].find(node => node.querySelector(".lr-languages__code")?.textContent === code)!;
  return { container, saved, chip, handle };
}

it("a chip of a language with regions shows a Region select, No region first, then the profile's regions, and saves the regions", async () => {
  const { saved, chip } = mountPicker(["pt", "de", "nl"]);
  const select = chip("pt").querySelector("select")!;
  assert.ok(select, "Portuguese has a select");
  assert.equal(chip("pt").querySelector("label")?.textContent, "Region");
  assert.equal((chip("pt").querySelector("label") as HTMLLabelElement).htmlFor, select.id);
  assert.deepEqual([...select.options].map(option => [option.value, option.textContent]), [["", "No region"], ["BR", "Brazil (pt-BR)"], ["PT", "Portugal (pt-PT)"]]);
  assert.equal(select.value, "", "no region yet");
  assert.equal(chip("de").querySelector("select"), null, "German has no regions");
  assert.equal(chip("nl").querySelector("select"), null, "a language outside the twelve has no regions");
  change(select, "BR");
  await flush();
  assert.deepEqual(saved, [{ pt: "BR" }]);
});

it("the select shows the saved region, and No region removes it while other languages keep theirs", async () => {
  const { saved, chip } = mountPicker(["pt", "es", "zh"], { pt: "PT", es: "MX" });
  assert.equal(chip("pt").querySelector("select")!.value, "PT");
  assert.equal(chip("es").querySelector("select")!.value, "MX");
  assert.deepEqual([...chip("zh").querySelector("select")!.options].map(option => option.textContent), ["No region", "Mainland China (zh-CN)", "Taiwan (zh-TW)"]);
  assert.deepEqual([...chip("es").querySelector("select")!.options].map(option => option.textContent), ["No region", "Spain (es-ES)", "Mexico (es-MX)"]);
  change(chip("pt").querySelector("select")!, "");
  await flush();
  assert.deepEqual(saved, [{ es: "MX" }]);
});

// Supported or Not tested on every chip and option, the line
// under the box, and the voice text that says what it checks.
it("a chip and an option read Supported for the twelve and Not tested for any other language, nothing is blocked, and the line under the box says what that means", async () => {
  const { container, chip } = mountPicker(["de", "nl"]);
  const support = (node: Element) => node.querySelector(".lr-languages__support")?.textContent;
  assert.equal(support(chip("de")), "Supported");
  assert.equal(support(chip("nl")), "Not tested");
  assert.equal(chip("nl").querySelector(".lr-languages__support")!.getAttribute("data-support"), "untested");
  const lines = [...container.querySelectorAll("p.lr-languages__hint")].map(node => node.textContent);
  assert.ok(lines.includes("Supported languages were tested in lessons and practice. A language marked Not tested still works, with the general rules only, so matching and judging may be less exact."), lines.join(" | "));
  const input = container.querySelector("input")!;
  change(input, "Swedish");
  await flush();
  const option = [...container.querySelectorAll(".lr-languages__option")].find(node => node.querySelector(".lr-languages__code")?.textContent === "sv")!;
  assert.equal(support(option), "Not tested");
  change(input, "Japan");
  await flush();
  const ja = [...container.querySelectorAll(".lr-languages__option")].find(node => node.querySelector(".lr-languages__code")?.textContent === "ja")!;
  assert.equal(support(ja), "Supported");
});

it("the voice mark says what it checks: The speech model supports German, or doesn't support it", async () => {
  const document = newDocument();
  const container = document.createElement("div");
  document.body.append(container);
  const ctx = { call: async () => ({ ready: true, model: { languages: ["de"] } }), onNotification: () => () => {} };
  mountLanguagePicker(container, ctx as never, { picked: ["de", "yue"], signal: new AbortController().signal, save: async () => {} });
  await flush();
  assert.deepEqual([...container.querySelectorAll(".lr-languages__voice")].map(node => node.textContent), ["The speech model supports German", "The speech model doesn't support Cantonese"]);
});

it("a voice notification wins over a late or failing initial status read", async t => {
  for (const fails of [false, true]) await t.test(fails ? "failed read" : "late snapshot", async () => {
    const container = newDocument().createElement("div");
    const scope = new AbortController();
    let resolve!: (value: unknown) => void, reject!: (error: Error) => void;
    const read = new Promise((ok, fail) => { resolve = ok; reject = fail; });
    let notify!: (event: { topic: string; data: unknown }) => void;
    const ctx = { call: () => read, onNotification: (listener: typeof notify) => { notify = listener; return () => {}; } };
    mountLanguagePicker(container, ctx as never, { picked: ["es"], signal: scope.signal, save: async () => {} });
    const voice = () => container.querySelector(".lr-languages__voice")?.textContent;
    notify({ topic: "status-changed", data: { ready: true, model: { languages: ["es"] } } });
    assert.equal(voice(), "The speech model supports Spanish");
    if (fails) reject(new Error("unavailable"));
    else resolve({ ready: true, model: { languages: [] } });
    await flush();
    assert.equal(voice(), "The speech model supports Spanish");
    scope.abort();
  });
});

// The picker's layout.
const css = readFileSync(new URL("../../src/repository/styles.css", import.meta.url), "utf8");
/** The one top-level rule of styles.css whose selector is exactly this, or "". */
const cssRule = (selector: string) => css.split("\n").find(line => line.startsWith(`${selector} {`)) ?? "";

it("a chip keeps the name, code and mark together, and gives the voice line and the region its own piece, so each can wrap to a line of its own", async () => {
  const document = newDocument();
  const container = document.createElement("div");
  document.body.append(container);
  const ctx = { call: async () => ({ ready: true, model: { languages: ["zh"] } }), onNotification: () => () => {} };
  mountLanguagePicker(container, ctx as never, { picked: ["zh", "de"], regions: { zh: "CN" }, signal: new AbortController().signal, save: async () => {}, saveRegions: async () => {} });
  await flush();
  const [zh, de] = [...container.querySelectorAll(".lr-languages__chip")];
  const parts = (chip: Element) => [...chip.children].map(child => child.className);
  assert.deepEqual(parts(zh!), ["lr-languages__head", "lr-languages__voice", "lr-languages__region-group", "lr-languages__remove"]);
  assert.deepEqual(parts(de!), ["lr-languages__head", "lr-languages__voice", "lr-languages__remove"]);
  assert.deepEqual([...zh!.querySelector(".lr-languages__head")!.children].map(child => child.className), ["lr-languages__name", "lr-languages__code", "lr-languages__support"]);
  assert.deepEqual([...zh!.querySelector(".lr-languages__region-group")!.children].map(child => child.tagName), ["LABEL", "SELECT"]);
});

it("a language's name never breaks inside a word, and a chip wraps its pieces onto more lines when it has too little room", () => {
  const name = cssRule(".lr-languages__name");
  assert.notEqual(name, "");
  assert.doesNotMatch(name, /overflow-wrap: anywhere/);
  assert.match(name, /white-space: nowrap;/);
  assert.doesNotMatch(css, /\.lr-languages__name[^{]*\{[^}]*overflow-wrap: anywhere/, "no rule breaks the name anywhere");
  assert.match(cssRule(".lr-languages__chip"), /flex-wrap: wrap;/);
  assert.match(cssRule(".lr-languages__head"), /display: inline-flex; flex-wrap: wrap;/, "the name, code and mark stay one piece, and the name keeps its line");
  assert.match(cssRule(".lr-languages__region-group"), /display: inline-flex;/);
});

it("at a narrow window the chips stack one under another at full width, and the region select stays inside its chip", () => {
  const narrow = /@media \(max-width: 640px\) \{([^\n]*)\}/.exec(css.split("\n").find(line => line.includes(".lr-languages__chip") && line.startsWith("@media")) ?? "")?.[1] ?? "";
  assert.match(narrow, /\.lr-languages__chip \{[^}]*width: 100%;/);
  assert.match(cssRule(".lr-languages__region"), /max-width: 100%;/);
  assert.match(cssRule(".lr-languages__region-group"), /max-width: 100%;/);
});

it("the region select is as wide as its longest option, and the search list lines its code column up across rows", () => {
  assert.doesNotMatch(cssRule(".lr-languages__region"), /max-width: 12rem/, "no fixed cap that cuts \"Mainland China (zh-CN)\"");
  assert.match(cssRule(".lr-languages__list"), /display: grid; grid-template-columns: minmax\(0, 1fr\) auto auto;/);
  assert.match(cssRule(".lr-languages__list[hidden]"), /display: none;/, "a hidden list stays hidden");
  assert.match(cssRule(".lr-languages__option"), /grid-column: 1 \/ -1; grid-template-columns: subgrid;/, "each row uses the list's columns");
});
