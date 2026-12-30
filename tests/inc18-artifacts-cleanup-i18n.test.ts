/** Artifacts block cleanup i18n guards (increment 18).
 *  THE guarantees:
 *   1. all 40 remaining artifacts leaves are byte-exact in both catalogs — tables
 *      GENERATED programmatically from live messages/{en,ru}.json at generation time;
 *   2. strict key parity between en.json and ru.json for the entire artifacts block;
 *   3. no leaf copies EN, placeholder sets match, terminal-punctuation families match;
 *   4. deleted keys (10 per Q1 ruling) are ABSENT from both catalogs;
 *   5. new wire-sites present: image-card kindImage/downloadImage/openFullscreen*,
 *      plugin-worker-card taskDetails, tool-call-card running, steer-card family
 *      including CLDR plural compositions via template-literal idiom;
 *   6. documented EN-only classes stay PRESENT where applicable (completeWord state-token);
 *   7. isolation law honored: LH_DATA_DIR points at scratch dir BEFORE any import
 *      reaching store/settings → config (machine record carries general.locale=ru).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { translateIn } from "../src/core/i18n.ts";
import en from "../messages/en.json";
import ru from "../messages/ru.json";
import { ARTIFACTS_LEAVES } from "./inc18-artifacts-cleanup-i18n.tables.ts";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-inc18-data-"));
process.env.LH_DATA_DIR = DATA;
process.env.LH_AUTH_FILE = path.join(DATA, "auth.json");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

type Catalog = Record<string, unknown>;

test("every locked EN/RU pair is byte-exact in its catalog", () => {
	assert.equal(Object.keys(ARTIFACTS_LEAVES).length, 40, "leaf-table size drifted");
	for (const [p, pair] of Object.entries(ARTIFACTS_LEAVES)) {
		assert.equal(translateIn(en, `artifacts.${p}`), pair[0], `en.json artifacts.${p} drifted`);
		assert.equal(translateIn(ru, `artifacts.${p}`), pair[1], `ru.json artifacts.${p} drifted`);
	}
});

test("deleted keys are absent from BOTH catalogs", () => {
	const DELETED = ["kindInteractiveDemo","kindInteractiveDemoLower","inputHeading","outputHeading","demoCompletedNotDisplayed","invertDemoBrightness","downloadDemoAsHtml","downloadAsHtml","demoThrewError","resultFormattingFailed"];
	for (const cat of [en, ru]) {
		const art = (cat as Catalog).artifacts as Catalog;
		for (const key of DELETED) {
			assert.ok(!Object.hasOwn(art, key), `${key} still present in ${cat === en ? "en" : "ru"} .json`);
		}
	}
});

test("strict key parity between en.json and ru.json for artifacts block", () => {
	const leafPaths = (cat: Catalog): string[] => {
		const out: string[] = [];
		const walk = (o: Record<string, unknown>, p: string) => {
			for (const [k, v] of Object.entries(o)) {
				if (typeof v === "string") out.push(p + k);
				else walk(v as Record<string, unknown>, p + k + ".");
			}
		};
		walk(cat.artifacts as Record<string, unknown>, "");
		return out.sort();
	};
	assert.deepEqual(leafPaths(ru), leafPaths(en), "artifacts leaf-path parity drifted");
	assert.equal(leafPaths(en).length, 40, "expected exactly 40 artifact leaves after deletion");
});

test("no leaf copies EN, placeholder sets match, terminal-punctuation families match", () => {
	const ph = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort().join(",");
	for (const [p, pair] of Object.entries(ARTIFACTS_LEAVES)) {
		const [e, r] = pair;
		assert.notEqual(r, e, `artifacts.${p} RU copies EN`);
		assert.equal(ph(r), ph(e), `artifacts.${p} placeholder sets differ`);
		assert.equal(r.endsWith("."), e.endsWith("."), `artifacts.${p} terminal punctuation differs`);
	}
});

// ── wire-site CONTROL-FLOW SHAPES (process lesson: pin call shapes, not just literals) ──

const readSrc = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8");

test("image-card wires kindImage/downloadImage/openImageFullscreen/openFullscreen through t()", () => {
	const src = readSrc("components/artifacts/image-card.tsx");
	assert.ok(src.includes('import { useT } from "@/components/i18n";'), "useT import missing");
	assert.ok(/export function ImagePresentation[\s\S]*?const t = useT\(\);/.test(src), "ImagePresentation lacks its own useT() hook");
	assert.ok(src.includes("{t(\"artifacts.kindImage\")}"), "kindImage label not wired");
	assert.ok(src.includes("aria-label={t(\"artifacts.downloadImage\")}"), "download aria-label not wired");
	assert.ok(src.includes("title={t(\"artifacts.downloadImage\")}"), "download title not wired");
	assert.ok(src.includes("aria-label={t(\"artifacts.openImageFullscreen\")}"), "open-image aria-label not wired");
	assert.ok(src.includes("title={t(\"artifacts.openFullscreen\")}"), "open-fullscreen title not wired");
	assert.ok(!/>Image<\/span>/.test(src), "raw 'Image' JSX text survived");
	assert.ok(!/"Download image"/.test(src), "raw download-image attribute survived");
});

test("plugin-worker-card and tool-call-card wire taskDetails/running through t()", () => {
	const pwc = readSrc("components/artifacts/plugin-worker-card.tsx");
	assert.ok(pwc.includes('import { useT } from "@/components/i18n";'), "worker-card useT import missing");
	assert.ok(/export function PluginWorkerCard[\s\S]*?const t = useT\(\);/.test(pwc), "PluginWorkerCard lacks useT() hook");
	// Rebase: upstream wrapped the disclosure in TranscriptSummary (chevron child).
	assert.ok(pwc.includes('<TranscriptSummary>{t("artifacts.taskDetails")} <TranscriptChevron /></TranscriptSummary>'), "taskDetails summary not wired");
	assert.ok(!/>Task details</.test(pwc), "raw 'Task details' JSX text survived");

	const tcc = readSrc("components/artifacts/tool-call-card.tsx");
	assert.ok(tcc.includes('import { useT } from "@/components/i18n";'), "tool-call-card useT import missing");
	assert.ok(/export function ToolCallCard[\s\S]*?const t = useT\(\);/.test(tcc), "ToolCallCard lacks useT() hook");
	// Rebase: upstream swapped the chip class to the transcript-quiet token.
	assert.ok(tcc.includes('<div className="text-(--lh-transcript-quiet) italic">{t("artifacts.running")}</div>'), "running chip not wired");
	assert.ok(!/>running\u2026</.test(tcc), "raw running ellipsis JSX text survived");
});

test("steer-card wires its whole family incl. CLDR template-literal idiom", () => {
	const src = readSrc("components/artifacts/steer-card.tsx");
	assert.ok(src.includes('import { useAppLocale, useT } from "@/components/i18n";'), "i18n imports missing");
	assert.ok(src.includes('import { pluralForm } from "@/src/core";'), "pluralForm barrel import missing");
	assert.ok(/export function SubagentSteerCard[\s\S]*?const t = useT\(\);/.test(src), "SubagentSteerCard lacks useT() hook");
	assert.ok(src.includes("<p className=\"font-medium\">{t(\"artifacts.backgroundJobRecoveryFailed\")}</p>"), "recovery-failure heading not wired");
	assert.ok(src.includes("{t(\"artifacts.subAgentNotDisplayed\")}"), "sub-agent-not-displayed body not wired");
	assert.ok(/function AbortedBadge[\s\S]*?const t = useT\(\);/.test(src), "AbortedBadge lacks useT() hook");
	assert.ok(src.includes("<span>{t(\"artifacts.abortedByLearner\")}</span>"), "aborted-by-learner chip not wired");
	// PdfCompleteBadge: plain leaf + CLDR composition through the house idiom.
	assert.ok(/function PdfCompleteBadge[\s\S]*?const locale = useAppLocale\(\);/.test(src), "PdfCompleteBadge lacks locale hook");
	assert.ok(src.includes("<span>{t(\"artifacts.readingComplete\")}</span>"), "reading-complete span not wired");
	assert.ok(src.includes("t(`artifacts.pdfBadgeReadPages.${pluralForm(locale, readPages.length)}`, { count: readPages.length })"), "pdf pages CLDR idiom shape drifted");
	assert.ok(!/page\{readPages\.length === 1 \? "" : "s"\}/.test(src), "old English page-plural concatenation survived");
	// ResearchCompleteBadge: kind + complete word + sources CLDR composition.
	assert.ok(/function ResearchCompleteBadge[\s\S]*?const locale = useAppLocale\(\);/.test(src), "ResearchCompleteBadge lacks locale hook");
	assert.ok(src.includes("<span className=\"font-medium uppercase tracking-wide\">{t(\"artifacts.researchKind\")}</span>"), "research kind label not wired");
	assert.ok(src.includes("<span>{t(\"artifacts.completeWord\")}</span>"), "complete word not wired");
	assert.ok(src.includes("t(`artifacts.researchSourcesCount.${pluralForm(locale, result.sources.length)}`, { count: result.sources.length })"), "sources CLDR idiom shape drifted");
	assert.ok(!/>\{result\.sources\.length\} sources</.test(src), "old raw sources count survived");
});

test("side-chat replyState keeps its state-token 'complete' EN-only (P1 documented class)", () => {
	const src = readSrc("src/core/side-chat.ts");
	assert.ok(src.includes("message.error !== undefined ? \"failed\" : \"complete\""), "replyState token chain drifted — state tokens must stay raw protocol values");
	const start = src.indexOf("function replyState");
	assert.ok(start >= 0, "replyState not found");
	const body = src.slice(start, src.indexOf("\n}", start));
	assert.ok(!/\b(useT|clientTranslate|translateEn|serverTranslate|pluralForm)\b/.test(body), "replyState must NOT acquire a translate seam");
});

test("Q4 write-time bake chain: server injection → runner deps → demo-builder opts", () => {
	const ch = readSrc("src/server/chat-handler.ts");
	assert.ok(ch.includes("defaultDemoTitle: () => serverTranslate(serverLocale(), \"demoCard.interactiveDemo\"),"), "chat-handler injection shape drifted (must read serverLocale() DYNAMICALLY per call)");

	const runner = readSrc("src/agent/subagents/runner.ts");
	assert.ok(runner.includes("defaultDemoTitle?: () => string;"), "JobRunnerDeps field missing");
	assert.ok(runner.includes("deps.defaultDemoTitle?.() ?? \"Interactive demo\""), "runner fallback resolution shape drifted");
	assert.ok(runner.includes("defaultTitle: fallbackTitle,"), "runner does not forward defaultTitle into runDemoBuilder options");

	const db = readSrc("src/agent/subagents/demo-builder.ts");
	assert.ok(db.includes("defaultTitle?: string;"), "DemoBuilderOptions field missing");
	assert.ok(db.includes("input.title.trim() || opts.defaultTitle || \"Interactive demo\""), "demo-builder fallback chain drifted (opts.defaultTitle must sit between input title and EN safety-net)");

	// The injected key resolves in BOTH catalogs (not the raw-key passthrough).
	for (const [name, cat] of [["en", en], ["ru", ru]] as const) {
		const v = translateIn(cat, "demoCard.interactiveDemo");
		assert.notEqual(v, "demoCard.interactiveDemo", `demoCard.interactiveDemo unresolved in ${name}.json`);
	}
	assert.equal(translateIn(en, "demoCard.interactiveDemo"), "Interactive demo", "EN mirror of demoCard.interactiveDemo drifted");
});
