import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import type { PluginPromptPart } from "learnharness-plugin-api";
import { COMPOSITION, phasePrompt } from "../src/prompts/compose.ts";
import { pieceFiles } from "../src/prompts/pieces.ts";
import { PROFILES, REGION_LINE, profileBlock, profileOf } from "../src/repository/sessions/language-profiles.ts";
import { languageKinds } from "../src/repository/sessions/kinds.ts";

/** Snapshot of every piece file: the text of its block, byte for byte. Replacing a text means replacing its file and its hash here. */
const HASHES: Record<string, string> = {
  "base.md": "75481040ed1bb1e67b6132fcf7b2515f945e21aca9a3aa18d947ea97e7fd0255",
  "formatting.md": "c4e9d0b4030ede0301d615725d2d474a52efd776cbca86bb1a2b0ad6d032879a",
  "practice-base.md": "f879733417270695856557c56d4146250c5156d4eec4545c8535c1f80354636c",
  "practice-session.md": "6678b7c56d182b56cc2b36fc5a861960efe02f089c675513930cf8b04b019084",
  "prober.md": "5ecff68b0c44b82ec74a6eb16c33ff43cd18cc550768513e9c8c96ea9c7dddd1",
  "question-tools.md": "5df38b488d04c4b71b08b149683f9dd85bca4a4cf554c199897862a6e01257c4",
  "teacher-grammar.md": "1f98722e1175c7eedf2e29fd5749487ae8e2917b2d7f17f813840ee290ab89bf",
  "teacher-method.md": "60b6a1a114920ebdae0b19cff270a0c0d1ce7f35a0485c5ddfba01007afb3fe1",
  "teacher-questions.md": "7bf756f992b6547cbcae4ce2d798c3db531058bca4970f2199220f19520152c6",
  "teacher-teaching.md": "541c7037befc0f08d31c98eae26e03c3bb3777ed3baf32a602f561d3b25f8d26",
  "thinking.md": "214792f401468eff2a11832879ed548e9d8dbcedfbe4f4c55806c9305e2d1257",
  "voice.md": "e3d2828aef327befde0f494123254f5c9f16ac10efe256f3baa2d5cfaa53b62c",
};

const SHARED_HOST = ["shared/15-accuracy.md", "shared/25-confidence.md", "shared/30-learner-files.md", "shared/35-side-conversations.md"];
/** The order of the pieces, one name per slot (host pieces by path). */
const ORDER = {
  prober: ["base", "voice", "shared/15-accuracy.md", "thinking", "question-tools", "shared/25-confidence.md", "shared/30-learner-files.md",
    "shared/35-side-conversations.md", "formatting", "language", "prober"],
  teacher: ["base", "voice", "shared/15-accuracy.md", "thinking", "question-tools", "shared/25-confidence.md", "shared/30-learner-files.md",
    "shared/35-side-conversations.md", "formatting", "language", "teacher-method", "teacher/10-planning.md", "teacher-teaching", "teacher-grammar", "teacher-questions",
    "teacher/40-jobs.md", "teacher/50-demos.md", "teacher/55-images.md"],
  practice: ["practice-base", "voice", "shared/15-accuracy.md", "thinking", "shared/30-learner-files.md", "shared/35-side-conversations.md", "formatting", "language", "practice-session"],
};

it("keeps every piece file equal to its pinned hash", () => {
  const files = pieceFiles();
  assert.deepEqual(Object.keys(files).sort(), Object.keys(HASHES).sort());
  for (const [name, text] of Object.entries(files)) assert.equal(createHash("sha256").update(text, "utf8").digest("hex"), HASHES[name], name);
});

it("composes each phase in its expected order, with the host pieces it names", () => {
  for (const phase of ["prober", "teacher", "practice"] as const)
    assert.deepEqual(COMPOSITION[phase].map(slot => "segment" in slot ? slot.segment : "piece" in slot ? slot.piece : "language"), ORDER[phase], phase);
  const segments = (parts: PluginPromptPart[]) => parts.flatMap(part => "segment" in part ? [part.segment] : []);
  assert.deepEqual(segments(phasePrompt("prober", "Chinese")), SHARED_HOST);
  assert.deepEqual(segments(phasePrompt("teacher", "Chinese")), [...SHARED_HOST, "teacher/10-planning.md", "teacher/40-jobs.md", "teacher/50-demos.md", "teacher/55-images.md"]);
  assert.deepEqual(segments(phasePrompt("practice", "Chinese")), ["shared/15-accuracy.md", "shared/30-learner-files.md", "shared/35-side-conversations.md"]);
});

it("fills in the language and the grammar piece, and leaves no placeholder", () => {
  const files = pieceFiles();
  const texts = (parts: PluginPromptPart[]) => parts.flatMap(part => "text" in part ? [part.text] : []);
  const fill = (name: string) => files[name]!.replaceAll("{language}", "Chinese");
  assert.deepEqual(texts(phasePrompt("prober", "Chinese")), ["base", "voice", "thinking", "question-tools", "formatting", "prober"].map(n => fill(`${n}.md`)));
  assert.deepEqual(texts(phasePrompt("practice", "Chinese")), ["practice-base", "voice", "thinking", "formatting", "practice-session"].map(n => fill(`${n}.md`)));
  assert.equal(texts(phasePrompt("teacher", "Chinese"))[7], fill("teacher-grammar.md"));
  assert.match(texts(phasePrompt("prober", "Chinese"))[0]!, /The learner is learning Chinese\./);
  for (const phase of ["prober", "teacher", "practice"] as const) {
    const all = texts(phasePrompt(phase, "Chinese")).join("\n");
    assert.doesNotMatch(all, /\{language\}|‹/, phase);
    assert.ok(!all.includes("⚑"), `${phase} has no draft marker`);
  }
});

it("refuses a missing piece file", () => {
  const files = pieceFiles();
  const { ["teacher-grammar.md"]: _, ...withoutGrammar } = files;
  assert.throws(() => phasePrompt("teacher", "Chinese", undefined, withoutGrammar), /teacher-grammar\.md/);
  const { ["prober.md"]: __, ...withoutProber } = files;
  assert.throws(() => phasePrompt("prober", "Chinese", undefined, withoutProber), /prober\.md/);
});

it("uses the host's planning piece in place of the plugin's own, and never offers the prober the word checklist", () => {
  const teacher = phasePrompt("teacher", "Chinese");
  assert.equal(teacher.filter(part => "segment" in part && part.segment === "teacher/10-planning.md").length, 1);
  assert.ok(!teacher.some(part => "text" in part && part.text.includes("The nodes are stages")), "no stage plan");
  const prober = phasePrompt("prober", "Chinese").flatMap(part => "text" in part ? [part.text] : []).join("\n");
  assert.ok(!prober.includes("word_checklist"), "prober");
});

it("names no known_items tool in any composed prompt", () => {
  for (const phase of ["prober", "teacher", "practice"] as const) {
    const all = phasePrompt(phase, "Chinese").flatMap(part => "text" in part ? [part.text] : []).join("\n");
    assert.doesNotMatch(all, /known_items/, phase);
  }
});

/** Each profile's block, byte for byte. Replacing a block means replacing it in
 * language-profiles.ts and its hash here. */
const PROFILE_HASHES: Record<string, string> = {
  zh: "cfa99273bcbfcc38219d8141e0f2f2041a423c22f1e06630a63e0d65d8035d68",
  de: "c3f288083ab53f8f2ca1e60ce98e7cc2e5970d40090be161e081ee44edbd8661",
  es: "7db61a55621a3cbea741b9f6052435830299e14d23bffd482fff227c3fcd4bea",
  fr: "8b512503409aedb04d3e5817814a0da64400b643a542eb682964ca5b86e36dac",
  it: "ae640762dc93411be354d191700b4e29b34ac93a307f745578d29f3fc799ee4f",
  pt: "7276c9f2f3b75da98ca74d08f723719b59b435be2f85b37b29d3ded35b425a33",
  ru: "35b9fc071ee5a345c6d922ef62485f673746cf12c41c583b5c15653abf23e722",
  tr: "a754ba1af97ea7d0bebb5b9cd7bac1bc6554fd689284eeac45bafc1137d9d43b",
  ar: "80d447a34d3ec5aa38f89e5bb6bb391f85e6d87ef2d5cd35dd55a4183b21a3f3",
  hi: "d33329c5816ff453ddafafeb936bed6c48b03949c7a896ae0a443c012ac6399b",
  ja: "6ddca0eefe87963fc5ea91347c2f876070a1c2da4722c71e00a6f7d5923e719c",
  ko: "9fa7b3555da0a333b66c8f22e40e3696c8261d50f19e3486994d1d7adb835d49",
};

it("keeps every profile block equal to its pinned hash", () => {
  assert.deepEqual(Object.keys(PROFILES).sort(), Object.keys(PROFILE_HASHES).sort());
  for (const [code, profile] of Object.entries(PROFILES)) assert.equal(createHash("sha256").update(profile.block, "utf8").digest("hex"), PROFILE_HASHES[code], code);
});

it("a supported language's block follows the formatting piece in every phase, with its name filled in", () => {
  const files = pieceFiles();
  const de = profileOf("de")!;
  const block = de.block.replaceAll("{language}", "German");
  for (const phase of ["prober", "teacher", "practice"] as const) {
    const parts = phasePrompt(phase, "German", profileBlock(de), files);
    const at = parts.findIndex(part => "text" in part && part.text === files["formatting.md"]!.replaceAll("{language}", "German"));
    assert.ok(at >= 0, phase);
    assert.deepEqual(parts[at + 1], { text: block }, phase);
    assert.equal(parts.length, COMPOSITION[phase].length, phase);
  }
  assert.match(block, /^## German: notation and spelling\n- Pronunciation: IPA, such as Straße \(ˈʃtʁaːsə\)\./);
});

it("a language outside the twelve gets the general text only: no block, and the same parts as with no profile", () => {
  assert.equal(profileOf("nl"), null);
  const [lesson, practice] = languageKinds("p", "nl");
  const prompts = { ...lesson!.prompts, ...practice!.prompts } as Record<"prober" | "teacher" | "practice", PluginPromptPart[]>;
  for (const phase of ["prober", "teacher", "practice"] as const) {
    const parts = prompts[phase];
    assert.deepEqual(parts, phasePrompt(phase, "Dutch"), phase);
    assert.equal(parts.length, COMPOSITION[phase].length - 1, phase);
    assert.ok(!parts.some(part => "text" in part && part.text.includes("notation and spelling")), phase);
  }
});

it("the session kinds carry their language's block: German has it, Dutch has none", () => {
  const texts = (code: string) => languageKinds("p", code).flatMap(kind => Object.values(kind.prompts ?? {}).flat())
    .flatMap(part => typeof part === "object" && "text" in part ? [part.text] : []);
  const block = profileOf("de")!.block.replaceAll("{language}", "German");
  assert.equal(texts("de").filter(text => text === block).length, 3, "prober, teacher and practice");
  assert.ok(!texts("nl").some(text => text.includes("notation and spelling")));
});

it("the general texts carry no example from one language: the examples live in the profiles", () => {
  const files = pieceFiles();
  assert.ok(!files["formatting.md"]!.includes("Chinese"), "formatting");
  assert.ok(!files["formatting.md"]!.includes("simplified characters"), "formatting");
  for (const name of ["question-tools.md", "practice-session.md"]) for (const example of ["German ae", "Turkish", "Hindi nukta", "Italian accent", "kana for a kanji"])
    assert.ok(!files[name]!.includes(example), `${name}: ${example}`);
});

it("keeps the region line and Taiwan's note equal to the pinned text", () => {
  assert.equal(createHash("sha256").update(REGION_LINE, "utf8").digest("hex"), "244b85bee1062ba14db111a73eaec11d803a16366043dfecf32f0f42ed9cc7e7");
  assert.equal(profileOf("zh")!.regions.find(region => region.code === "TW")?.note, "Write traditional characters.");
});
