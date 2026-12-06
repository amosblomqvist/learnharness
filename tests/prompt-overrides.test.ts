/**
 * Tests for the prompt-override store (settings-storage wave, 2026-09-19):
 * src/store/prompt-overrides.ts — override file CRUD, the mirror-layout
 * path discipline (traversal guard), and the SOURCE-DERIVED segment list
 * (the loader mirrors teacher-agent.ts's composeInstructions discovery;
 * these tests pin that the mirror tracks the real src/agent/prompts tree).
 *
 * TEST-DIR ISOLATION (contract fix, interlude 2026-09-26): data/prompts
 * holds REAL user override files — this suite must never touch it (the
 * old after() wiped it as "disposable scratch", killing real overrides
 * and orphaning their ON switches). LH_DATA_DIR is the established
 * data-location seam (Electron contract, 2026-09-17; see
 * data-dir-seam.test.ts), evaluated at config.ts's MODULE LOAD — so it
 * must be set before the first import that (transitively) loads config.
 * Every app-module import below is dynamic for exactly that reason;
 * only node builtins and config-independent libs stay static. The seam
 * pins at the bottom assert the redirection, and after() snapshots that
 * the REAL repo data/prompts survived the suite untouched.
 *
 * This file OWNS the temp dir (parallel-test discipline: one fs owner
 * per file) — every override-writing test lives here, including the
 * route-level contract pins for the same interlude (delete-clears-switch,
 * orphaned-ON-heals-to-OFF).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { createFauxCore } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";

// ── the seam, BEFORE any config-loading import ──────────────────────────────
const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-prompt-overrides-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { PROMPTS_OVERRIDE_DIR } = await import("../config.ts");
const teacherAgent = await import("../src/agent/teacher-agent.ts");
const { allSegmentPaths, effectivePromptSegments } = await import("../src/agent/prompt-segments.ts");
const { isValidSegmentPath } = await import("../src/core/prompt-segments.ts");
const { promptOverrides } = await import("../src/store/prompt-overrides.ts");
const { resolveBuiltinStyle, listBuiltinStyles, DEFAULT_STYLE_ID } = await import("../src/agent/teaching-styles.ts");
const { parseTeachingStyleFile, TeachingStyleParseError } = await import("../src/core/teaching-styles.ts");
const { composeSideChatInstructions } = await import("../src/agent/side-chat.ts");
// Route-level pins drive the actual app/api handlers (framework-free
// Request/Response), isolated under the same temp LH_DATA_DIR.
const { PUT: putSettingsSection } = await import("../app/api/settings/[section]/route.ts");
const { PUT: putPromptText, DELETE: deletePromptText } = await import("../app/api/settings/prompts/[...segment]/route.ts");
const { GET: getPromptSegments } = await import("../app/api/settings/prompts/route.ts");
const { readSettingsRecord } = await import("../src/server/index.ts");

/** The REAL repo prompts dir this suite must never touch (read-only). */
const REPO_PROMPTS = path.resolve(import.meta.dirname, "../data/prompts");

/** Read-only recursive snapshot of a dir (sorted "rel|size" lines) — the
 *  survival pin compares before/after the whole suite. */
function snapshotDir(dir: string): string[] {
	if (!fs.existsSync(dir)) return [];
	const out: string[] = [];
	const walk = (rel: string) => {
		for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
			const child = rel ? `${rel}/${entry.name}` : entry.name;
			if (entry.isDirectory()) walk(child);
			else out.push(`${child}|${fs.statSync(path.join(dir, child)).size}`);
		}
	};
	walk("");
	return out;
}
const REAL_PROMPTS_BEFORE = snapshotDir(REPO_PROMPTS);

after(() => {
	// The suite's own scratch dies; the REAL user dir must be untouched.
	assert.deepEqual(
		snapshotDir(REPO_PROMPTS),
		REAL_PROMPTS_BEFORE,
		"real data/prompts survives npm test byte-for-byte (the old suite wiped it)",
	);
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

/** A scripted pi engine (pi-ai's faux provider) — the agent build needs an
 *  injected engine since BYOK removed the factory pins (owner, 2026-09-22). */
function fauxEngine(): PiEngine {
	const faux = createFauxCore({});
	return { model: faux.getModel(), streamFn: faux.streamSimple };
}

/** PUT /api/settings/<section> with a fabricated params context. */
function putSection(section: string, body: unknown): Promise<Response> {
	return putSettingsSection(
		new Request(`http://test/api/settings/${section}`, {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		}),
		{ params: Promise.resolve({ section }) },
	);
}

/** DELETE /api/settings/prompts/<segment...> with a fabricated params context. */
function deleteSegment(segment: string[]): Promise<Response> {
	return deletePromptText(new Request("http://test/api/settings/prompts", { method: "DELETE" }), {
		params: Promise.resolve({ segment }),
	});
}

describe("isValidSegmentPath (the mirror-layout discipline)", () => {
	it("accepts the shared base and numeric fragments, rejects everything else", () => {
		assert.equal(isValidSegmentPath("system-prompt.md"), true);
		assert.equal(isValidSegmentPath("teacher/20-teaching.md"), true);
		assert.equal(isValidSegmentPath("prober/10-probe-doctrine.md"), true);
		// the shared/ fragments dir (sources v1): composed by BOTH agents,
		// overridable like any other segment
		assert.equal(isValidSegmentPath("shared/10-personality.md"), true);
		for (const bad of [
			"", // empty
			"README.md", // no agent dir
			"teacher/README.md", // not numeric-prefixed
			"teacher/20-teaching.txt", // not .md
			"../system-prompt.md", // traversal
			"agent/../teacher/20-teaching.md", // traversal
			"/etc/passwd", // absolute
			"teacher", // bare dir
			"teacher/", // bare dir
			"teacher/sub/10-x.md", // nested (not the mirror layout)
			"prober\\10-x.md", // backslash
		]) {
			assert.equal(isValidSegmentPath(bad), false, bad);
		}
	});
});

describe("the override store", () => {
	it("listOverrides is empty with no dir, then lists written mirrors sorted", () => {
		fs.rmSync(PROMPTS_OVERRIDE_DIR, { recursive: true, force: true });
		assert.deepEqual(promptOverrides.listOverrides(), []);
		promptOverrides.writeOverride("teacher/20-teaching.md", "custom teaching");
		promptOverrides.writeOverride("system-prompt.md", "custom base");
		assert.deepEqual(promptOverrides.listOverrides(), ["system-prompt.md", "teacher/20-teaching.md"]);
	});

	it("readOverride round-trips; delete removes idempotently; invalid paths no-op", () => {
		promptOverrides.writeOverride("prober/30-probe-done.md", "custom probe-done");
		assert.equal(promptOverrides.readOverride("prober/30-probe-done.md"), "custom probe-done");
		promptOverrides.deleteOverride("prober/30-probe-done.md");
		assert.equal(promptOverrides.readOverride("prober/30-probe-done.md"), null);
		promptOverrides.deleteOverride("prober/30-probe-done.md"); // again: no throw
		// traversal junk never reaches disk
		promptOverrides.writeOverride("../evil.md", "nope");
		assert.equal(fs.existsSync(path.join(PROMPTS_OVERRIDE_DIR, "..", "evil.md")), false);
	});

	it("switches are NOT the store's concern — files alone never enable", () => {
		promptOverrides.writeOverride("system-prompt.md", "custom base");
		const off = effectivePromptSegments("teacher", {}) // no switches
			.find((s) => s.path === "system-prompt.md");
		assert.ok(off);
		assert.equal(off.overrideText, "custom base"); // file exists...
		assert.equal(off.enabled, false); // ...but no switch → source default
		promptOverrides.deleteOverride("system-prompt.md"); // leave clean for the sibling tests
	});
});

describe("the source-derived segment list", () => {
	it("mirrors composeInstructions' discovery: base first, numeric fragments sorted, per agent", () => {
		const prober = effectivePromptSegments("prober", {});
		const teacher = effectivePromptSegments("teacher", {});
		// The shared base composes both prompts, SAME path.
		assert.equal(prober[0]?.path, "system-prompt.md");
		assert.equal(teacher[0]?.path, "system-prompt.md");
		assert.equal(prober[0].shared, true);
		assert.equal(teacher[0].shared, true);
		assert.equal(prober[0].sourceText.length > 0, true, "base prompt text loads");
		// Fragments track the REAL source tree (numeric order, right agent dir),
		// the agent's OWN fragments between the base and the shared/ appendix —
		// the exact order composeInstructions loads them in (reorder, 2026-09-27:
		// job and method lead, mechanics trail).
		assert.deepEqual(
			prober.map((s) => s.path),
			[
				"system-prompt.md",
				"prober/10-probe-doctrine.md",
				"shared/10-voice.md",
				"shared/15-accuracy.md",
				"shared/16-mental-model.md",
				"shared/20-question-tools.md",
				"shared/25-confidence.md",
				"shared/30-learner-files.md",
				"shared/35-side-conversations.md",
				"shared/40-formatting.md",
			],
		);
		// Teacher: teaching styles own the method and teacher/ fragments are
		// fixed session mechanics — neither is an editable segment.
		assert.equal(teacher.some((s) => s.path.startsWith("teacher/")), false);
		assert.equal(allSegmentPaths().some((p) => p.startsWith("teacher/") || p.startsWith("styles/")), false);
		assert.equal(
			teacher.every((s) => s.path === "system-prompt.md" || s.path.startsWith("shared/")),
			true,
		);
		// the shared fragments compose for BOTH agents, same path key.
		assert.equal(teacher.some((s) => s.path === "shared/30-learner-files.md" && s.shared), true);
		assert.equal(prober.some((s) => s.path === "shared/30-learner-files.md" && s.shared), true);
		// Voice + accuracy moved BACK to shared/ fragments (owner round 13,
		// 2026-10-05): one law across every agent — including practice, whose
		// near-copy had drifted stale ("You have no research tool here").
		assert.equal(prober.some((s) => s.path === "shared/10-voice.md" && s.shared), true);
		assert.equal(teacher.some((s) => s.path === "shared/10-voice.md" && s.shared), true);
		assert.equal(prober.some((s) => s.path === "shared/15-accuracy.md" && s.shared), true);
		// Tool MECHANICS are shared; question METHODOLOGY is phase-owned.
		assert.equal(prober.some((s) => s.path.startsWith("teacher/")), false);
		assert.equal(teacher.some((s) => s.path.startsWith("prober/")), false);
		// README and other non-numeric files never load.
		assert.equal(allSegmentPaths().some((p) => p.includes("README")), false);
	});

	it("effective segments: switch+file → override; either missing → source text", () => {
		promptOverrides.writeOverride("prober/10-probe-doctrine.md", "MY WAY");
		try {
			const switches = { "prober/10-probe-doctrine.md": true, "system-prompt.md": false };
			const prober = effectivePromptSegments("prober", switches);
			const doctrine = prober.find((s) => s.path === "prober/10-probe-doctrine.md");
			assert.ok(doctrine);
			assert.equal(doctrine.overrideText, "MY WAY");
			assert.equal(doctrine.enabled, true);
			// base: switch OFF with file ABSENT → source, disabled
			const base = prober.find((s) => s.path === "system-prompt.md");
			assert.ok(base);
			assert.equal(base.overrideText, null);
			assert.equal(base.enabled, false);
			// a switch for a segment with NO override file never enables it
			const weird = effectivePromptSegments("prober", { "shared/10-voice.md": true });
			const voice = weird.find((s) => s.path === "shared/10-voice.md");
			assert.ok(voice);
			assert.equal(voice.enabled, false);
			assert.equal(voice.overrideText, null);
		} finally {
			promptOverrides.deleteOverride("prober/10-probe-doctrine.md");
		}
	});

	it("adapts to source changes by construction: the list is computed, not stored", () => {
		// If a fragment vanishes upstream, its switch/override simply stop
		// composing — nothing here can go stale. Pinned by absence:
		const before = allSegmentPaths().length;
		assert.equal(before > 5, true, "base + prober fragments + teacher fragments");
	});
});

// ─── composeInstructions honors overrides (P2 reconciliation, 2026-09-19) ────
// This file OWNS the (isolated) PROMPTS_OVERRIDE_DIR (parallel-test
// discipline), so every override-writing composition test lives here.

describe("composeInstructions: override honoring + the byte-identical source path", () => {
	const { composeInstructions, createTeacherAgent } = teacherAgent;

	it("switches-less composition equals the plain loader (teacher: Socratic style, then mechanics)", () => {
		// The plain loader, rebuilt inline: base + the agent's own
		// fragments + the shared/ appendix (the 2026-09-27 reorder),
		// trimmed, empties dropped, joined with the separator. Teacher's
		// "own fragments" are the Socratic style fragments followed by the
		// teacher/ session mechanics — the pre-styles order, with
		// 38-session-contract.md now between 30-question-principles and 40-jobs.
		const oldLoader = (kind: "prober" | "teacher") => {
			const fragmentsOf = (dir: string) =>
				fs
					.readdirSync(dir)
					.filter((f) => /^\d+-[\w.-]+\.md$/.test(f))
					.sort()
					.map((f) => fs.readFileSync(path.join(dir, f), "utf-8").trim())
					.filter(Boolean);
			const base = fs.readFileSync("src/agent/system-prompt.md", "utf-8").trim();
			return [
				base,
				...(kind === "teacher" ? fragmentsOf("src/agent/prompts/styles/socratic") : []),
				...fragmentsOf(`src/agent/prompts/${kind}`),
				...fragmentsOf("src/agent/prompts/shared"),
			].join("\n\n---\n\n");
		};
		assert.equal(composeInstructions("teacher"), oldLoader("teacher"));
		assert.equal(composeInstructions("prober"), oldLoader("prober"));
		const teacher = composeInstructions("teacher");
		const principles = teacher.indexOf(fs.readFileSync("src/agent/prompts/styles/socratic/30-question-principles.md", "utf-8").trim());
		const contract = teacher.indexOf(fs.readFileSync("src/agent/prompts/teacher/38-session-contract.md", "utf-8").trim());
		const jobs = teacher.indexOf(fs.readFileSync("src/agent/prompts/teacher/40-jobs.md", "utf-8").trim());
		assert.ok(principles >= 0 && principles < contract && contract < jobs, "session contract sits between the method and the mechanics");
	});

	it("teacher and practice carry the widget-spec guidance; the prober does not; none mentions a demo tool", () => {
		for (const kind of ["teacher", "practice"] as const) assert.match(composeInstructions(kind), /`widget-spec`/, kind);
		assert.doesNotMatch(composeInstructions("prober"), /widget-spec/);
		for (const kind of ["teacher", "practice", "prober"] as const) assert.doesNotMatch(composeInstructions(kind), /\bdemos?\b/i, kind);
		for (const id of ["guided-lesson", "worked-examples"]) {
			assert.doesNotMatch(composeInstructions("teacher", {}, { styleBody: resolveBuiltinStyle(id, {})!.body }), /\bdemos?\b/i, id);
		}
	});

	it("an enabled override swaps in; switch off or file absent composes source", () => {
		promptOverrides.writeOverride("prober/10-probe-doctrine.md", "CUSTOM PROBE DOCTRINE");
		try {
			const source = fs.readFileSync("src/agent/prompts/prober/10-probe-doctrine.md", "utf-8").trim();
			const on = composeInstructions("prober", { "prober/10-probe-doctrine.md": true });
			assert.ok(on.includes("CUSTOM PROBE DOCTRINE"), "override composes when switch on");
			assert.ok(!on.includes(source), "source text is replaced");
			// switch off → source default (the file stays on disk)
			assert.ok(composeInstructions("prober", {}).includes(source), "source composes when switch off");
		} finally {
			promptOverrides.deleteOverride("prober/10-probe-doctrine.md");
		}
		// switch on for a segment with NO file → source (enabled needs both)
		assert.equal(composeInstructions("prober", { "prober/10-probe-doctrine.md": true }), composeInstructions("prober"));
	});

	it("teacher/* and style fragment overrides no longer compose, even switched on with a file", () => {
		const paths = ["teacher/20-teaching.md", "teacher/40-jobs.md", "teacher/38-session-contract.md"];
		for (const p of paths) promptOverrides.writeOverride(p, `IGNORED OVERRIDE ${p}`);
		try {
			const switches = Object.fromEntries(paths.map((p) => [p, true]));
			const composed = composeInstructions("teacher", switches);
			assert.equal(composed, composeInstructions("teacher"));
			assert.doesNotMatch(composed, /IGNORED OVERRIDE/);
			assert.ok(composed.includes("# Teach — one step at a time"), "the Socratic source still composes");
		} finally {
			for (const p of paths) promptOverrides.deleteOverride(p);
		}
	});

	it("the system-prompt.md override reaches the teacher through a base: true style", () => {
		promptOverrides.writeOverride("system-prompt.md", "CUSTOM BASE FOR STYLES");
		try {
			const switches = { "system-prompt.md": true };
			for (const id of ["socratic", "guided-lesson", "worked-examples"]) {
				const style = resolveBuiltinStyle(id, switches);
				assert.ok(style);
				assert.ok(style.body.startsWith("CUSTOM BASE FOR STYLES\n\n---\n\n"), id);
				const composed = composeInstructions("teacher", switches, { styleBody: style.body });
				assert.ok(composed.startsWith("CUSTOM BASE FOR STYLES"), id);
			}
			assert.ok(composeInstructions("teacher", switches).startsWith("CUSTOM BASE FOR STYLES"), "default style honors it too");
		} finally {
			promptOverrides.deleteOverride("system-prompt.md");
		}
	});

	it("shared/ fragments are overridable — one edit swaps the doctrine in BOTH agents", () => {
		promptOverrides.writeOverride("shared/30-learner-files.md", "MY SHARED FILES DOCTRINE");
		try {
			const switches = { "shared/30-learner-files.md": true };
			for (const kind of ["teacher", "prober"] as const) {
				const composed = composeInstructions(kind, switches);
				assert.ok(composed.includes("MY SHARED FILES DOCTRINE"), `${kind} composes the override`);
				assert.ok(!composed.includes("## Learner files"), `${kind} source fragment is replaced`);
			}
			// switches-less: both keep the source fragment (the cached path)
			assert.ok(composeInstructions("teacher").includes("## Learner files"));
		} finally {
			promptOverrides.deleteOverride("shared/30-learner-files.md");
		}
	});

	it("promptSwitches threads through agent construction into the system prompt", () => {
		promptOverrides.writeOverride("system-prompt.md", "TOTALLY CUSTOM BASE");
		try {
			// BYOK (owner, 2026-09-22): no factory pins — the agent build needs
			// an injected engine; a scripted faux one stands in (the prompt is
			// what's under test here, not the model).
			const engine = fauxEngine();
			const agent = createTeacherAgent(undefined, { engine, promptSwitches: { "system-prompt.md": true } });
			assert.ok(agent.state.systemPrompt.includes("TOTALLY CUSTOM BASE"));
			const source = createTeacherAgent(undefined, { engine });
			assert.ok(!source.state.systemPrompt.includes("TOTALLY CUSTOM BASE"), "no switches → cached source");
		} finally {
			promptOverrides.deleteOverride("system-prompt.md");
		}
	});
});

// ─── the orphan-heal contract (interlude, 2026-09-26) ────────────────────────
// The orphan-400 trap: an ON switch whose file dies orphaned the record;
// every agent-section write then 400'd while the disabled toggle couldn't
// reach the OFF escape hatch — a user stuck unable to write settings.
// Fix: the delete route clears the switch by construction, AND the write
// path heals any orphan that still arises (disk wipes outside the app).

describe("delete clears the switch — the record and file agree by construction", () => {
	const SEGMENT = "prober/10-probe-doctrine.md";

	it("DELETE removes the file AND clears the on-switch in one operation", async () => {
		promptOverrides.writeOverride(SEGMENT, "custom teaching");
		const on = await putSection("agent", { prompts: { [SEGMENT]: true } });
		assert.equal(on.status, 200, "ON with a real file is valid");
		assert.equal(readSettingsRecord()?.agent?.prompts?.[SEGMENT], true, "switch landed in the record");

		const res = await deleteSegment(["prober", "10-probe-doctrine.md"]);
		assert.equal(res.status, 200);
		const body = (await res.json()) as { deleted: boolean; switchCleared: boolean };
		assert.deepEqual(body, { path: SEGMENT, deleted: true, switchCleared: true }, "the response names what happened");

		assert.equal(readSettingsRecord()?.agent?.prompts?.[SEGMENT], undefined, "the switch is GONE from the record");
		assert.equal(promptOverrides.readOverride(SEGMENT), null, "the file is gone");
		// And the trap's step 4 — flipping any tool toggle afterwards —
		// just works (nothing orphaned to mirror):
		const followUp = await putSection("agent", { tools: { research: false } });
		assert.equal(followUp.status, 200, "a subsequent agent write succeeds");
		assert.equal(readSettingsRecord()?.agent?.tools?.research, false);
	});

	it("DELETE is idempotent for file and switch — nothing to clear, still 200", async () => {
		const res = await deleteSegment(["prober", "10-probe-doctrine.md"]);
		assert.equal(res.status, 200);
		const body = (await res.json()) as { switchCleared: boolean };
		assert.equal(body.switchCleared, false, "no switch was present — nothing cleared");
	});
});

describe("an orphaned ON heals to OFF on write — never a 400 (the invariant: a user can never get stuck)", () => {
	const SEGMENT = "prober/10-probe-doctrine.md";

	it("the exact repro: file wiped at disk level → UI mirrors the orphan and flips a tool toggle → the write SUCCEEDS and heals", async () => {
		promptOverrides.writeOverride(SEGMENT, "custom teaching");
		const on = await putSection("agent", { prompts: { [SEGMENT]: true } });
		assert.equal(on.status, 200);

		// The disk-level wipe — OUTSIDE the app (the delete route now clears
		// the switch, so this is the only way an orphan still arises).
		fs.rmSync(path.join(PROMPTS_OVERRIDE_DIR, "prober", "10-probe-doctrine.md"));

		// The exact trap shape: the client mirrors the record's orphaned ON
		// while writing an unrelated tool toggle. Today (pre-fix) → 400 forever.
		const res = await putSection("agent", { tools: { research: false }, prompts: { [SEGMENT]: true } });
		assert.equal(res.status, 200, "the write heals instead of 400-ing — the user is never stuck");

		const record = readSettingsRecord();
		assert.equal(record?.agent?.prompts?.[SEGMENT], undefined, "the orphaned ON landed as OFF (key dropped)");
		assert.equal(record?.agent?.tools?.research, false, "the rest of the write landed — nothing was silently dropped");

		// And the SECOND write (the "400 forever" of the trap) succeeds too:
		const again = await putSection("agent", { tools: { research: false }, prompts: { [SEGMENT]: true } });
		assert.equal(again.status, 200, "repeated writes keep succeeding");
	});

	it("an ON for a segment that left the source tree heals the same way", async () => {
		promptOverrides.writeOverride(SEGMENT, "custom teaching");
		// A vanished-fragment orphan: the switch keys a path that is no
		// longer a current source segment (simulate by keying junk that the
		// store never guarded — the record is the only place it exists).
		const on = await putSection("agent", { prompts: { "teacher/99-vanished.md": true, [SEGMENT]: true } });
		assert.equal(on.status, 200, "vanished-fragment ON heals too, not a 400");
		assert.equal(readSettingsRecord()?.agent?.prompts?.["teacher/99-vanished.md"], undefined, "the vanished key healed to OFF");
		promptOverrides.deleteOverride(SEGMENT);
	});

	it("a VALID ON (file present) stays valid — no heal, no 400", async () => {
		promptOverrides.writeOverride(SEGMENT, "custom teaching");
		try {
			const res = await putSection("agent", { prompts: { [SEGMENT]: true } });
			assert.equal(res.status, 200);
			const record = (await res.json()) as { settings: { agent?: { prompts?: Record<string, boolean> } } };
			assert.equal(record.settings.agent?.prompts?.[SEGMENT], true, "a real ON+file write keeps the switch on");
		} finally {
			promptOverrides.deleteOverride(SEGMENT);
		}
	});
});

describe("Practice settings API and effective prompt loading", () => {
	it("GET exposes the actual source-discovered Practice fragments and shared subset", async () => {
		const response = await getPromptSegments();
		assert.equal(response.status, 200);
		const view = await response.json();
		for (const kind of ["teacher", "prober", "practice"] as const) {
			assert.deepEqual(view[kind], effectivePromptSegments(kind, readSettingsRecord()?.agent?.prompts ?? {}));
		}
		assert.deepEqual(view.practice.map((s: { path: string }) => s.path), [
			"practice/00-base.md", "practice/10-doctrine.md", "practice/20-widgets.md",
			"shared/10-voice.md", "shared/15-accuracy.md", "shared/16-mental-model.md", "shared/35-side-conversations.md", "shared/40-formatting.md",
		]);
		assert.ok(!view.practice.some((s: { path: string }) => s.path === "system-prompt.md"));
	});

	for (const segment of ["practice/00-base.md", "practice/10-doctrine.md"]) {
		it(`${segment}: save, enable, disable, re-enable and delete recover defaults without changing other agents`, async () => {
			const defaults = Object.fromEntries((["teacher", "prober", "practice"] as const).map((kind) => [kind, teacherAgent.composeInstructions(kind)]));
			const text = `SYNTHETIC PRACTICE OVERRIDE ${segment}`;
			const context = { params: Promise.resolve({ segment: segment.split("/") }) };
			const saved = await putPromptText(new Request("http://test/api/settings/prompts", {
				method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }),
			}), context);
			assert.equal(saved.status, 200);
			const loaded = () => teacherAgent.composeInstructions("practice", readSettingsRecord()?.agent?.prompts ?? {});
			assert.equal((await putSection("agent", { prompts: {} })).status, 200);
			assert.equal(loaded(), defaults.practice, "saving text alone does not enable it");
			for (const on of [true, false, true]) {
				assert.equal((await putSection("agent", { tools: { research: false }, prompts: on ? { [segment]: true } : {} })).status, 200);
				const view = await (await getPromptSegments()).json();
				const row = view.practice.find((s: { path: string }) => s.path === segment);
				assert.equal(row.enabled, on);
				assert.equal(row.overrideText, text);
				const expected = effectivePromptSegments("practice", {}).map((s) => (on && s.path === segment ? text : s.sourceText).trim()).filter(Boolean).join("\n\n---\n\n");
				assert.equal(loaded(), expected, "actual composed instructions replace exactly one source fragment");
				for (const kind of ["teacher", "prober"] as const) {
					assert.equal(teacherAgent.composeInstructions(kind, readSettingsRecord()?.agent?.prompts ?? {}), defaults[kind]);
				}
			}
			assert.equal((await deleteSegment(segment.split("/"))).status, 200);
			assert.equal(readSettingsRecord()?.agent?.prompts?.[segment], undefined);
			assert.equal(readSettingsRecord()?.agent?.tools?.research, false, "unrelated settings preserved");
			assert.equal(loaded(), defaults.practice);
			const view = await (await getPromptSegments()).json();
			const row = view.practice.find((s: { path: string }) => s.path === segment);
			assert.equal(row.enabled, false);
			assert.equal(row.overrideText, null);
			assert.equal(teacherAgent.composeInstructions("practice", { [segment]: true }), defaults.practice, "missing file cannot enable an override");
		});
	}

	it("shared edits reach exactly their runtime members, never adding the teaching base to Practice", () => {
		const defaults = Object.fromEntries((["teacher", "prober", "practice"] as const).map((kind) => [kind, teacherAgent.composeInstructions(kind)]));
		for (const segment of ["system-prompt.md", "shared/10-voice.md", "shared/20-question-tools.md"]) {
			const text = `SYNTHETIC SHARED OVERRIDE ${segment}`;
			promptOverrides.writeOverride(segment, text);
			try {
				for (const kind of ["teacher", "prober", "practice"] as const) {
					const member = effectivePromptSegments(kind, {}).some((s) => s.path === segment);
					const composed = teacherAgent.composeInstructions(kind, { [segment]: true });
					assert.equal(composed.includes(text), member);
					if (!member) assert.equal(composed, defaults[kind]);
				}
			} finally { promptOverrides.deleteOverride(segment); }
		}
	});
});

describe("teacher paths are no longer editable segments (routes)", () => {
	it("PUT text for a teacher/* path is a 400, like any non-current segment", async () => {
		const res = await putPromptText(new Request("http://test/api/settings/prompts", {
			method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "x" }),
		}), { params: Promise.resolve({ segment: ["teacher", "20-teaching.md"] }) });
		assert.equal(res.status, 400);
		assert.equal(promptOverrides.readOverride("teacher/20-teaching.md"), null);
	});

	it("a teacher/* ON switch with a legacy file heals to OFF on write; GET lists no teacher/* rows", async () => {
		promptOverrides.writeOverride("teacher/20-teaching.md", "legacy override");
		try {
			const res = await putSection("agent", { prompts: { "teacher/20-teaching.md": true } });
			assert.equal(res.status, 200);
			assert.equal(readSettingsRecord()?.agent?.prompts?.["teacher/20-teaching.md"], undefined);
			const view = await (await getPromptSegments()).json();
			assert.equal(view.teacher.some((s: { path: string }) => s.path.startsWith("teacher/")), false);
			assert.equal(view.teacher[0].path, "system-prompt.md");
		} finally {
			promptOverrides.deleteOverride("teacher/20-teaching.md");
		}
	});
});

describe("built-in teaching styles", () => {
	const { composeInstructions } = teacherAgent;
	const fragmentsOf = (dir: string) =>
		fs.readdirSync(dir).filter((f) => /^\d+-[\w.-]+\.md$/.test(f)).sort()
			.map((f) => fs.readFileSync(path.join(dir, f), "utf-8").trim()).filter(Boolean);
	const sharedTexts = () => fragmentsOf("src/agent/prompts/shared");
	const baseText = () => fs.readFileSync("src/agent/system-prompt.md", "utf-8").trim();

	it("lists the three built-ins in order with parsed metadata", () => {
		assert.equal(DEFAULT_STYLE_ID, "socratic");
		assert.deepEqual(listBuiltinStyles(), [
			{ id: "socratic", name: "Socratic", description: "Discover each step yourself: predict, then learn, then check. The original LearnHarness method.", icon: "Lightbulb" },
			{ id: "guided-lesson", name: "Guided lesson", description: "Explanation and an example first, then a question to check it landed. Nothing is asked before it has been taught.", icon: "BookOpen" },
			{ id: "worked-examples", name: "Worked examples", description: "Learn by studying fully solved examples, then complete examples with more and more steps left for you.", icon: "Calculator" },
		]);
		// every built-in directory is listed, nothing else
		assert.deepEqual(fs.readdirSync("src/agent/prompts/styles").sort(), ["guided-lesson", "socratic", "worked-examples"]);
		assert.equal(resolveBuiltinStyle("nope"), null);
	});

	it("socratic = base + its fragments (empty body dropped)", () => {
		const style = resolveBuiltinStyle("socratic");
		assert.ok(style);
		assert.equal(style.body, [baseText(), ...fragmentsOf("src/agent/prompts/styles/socratic")].join("\n\n---\n\n"));
	});

	for (const id of ["guided-lesson", "worked-examples"]) {
		it(`${id} composes base + style body + session contract + mechanics + shared`, () => {
			const style = resolveBuiltinStyle(id);
			assert.ok(style);
			const body = parseTeachingStyleFile(fs.readFileSync(`src/agent/prompts/styles/${id}/style.md`, "utf-8")).body;
			assert.ok(body.length > 0);
			assert.equal(style.body, [baseText(), body].join("\n\n---\n\n"));
			const composed = composeInstructions("teacher", undefined, { styleBody: style.body });
			assert.equal(composed, [baseText(), body, ...fragmentsOf("src/agent/prompts/teacher"), ...sharedTexts()].join("\n\n---\n\n"));
			assert.ok(fragmentsOf("src/agent/prompts/teacher")[0]!.startsWith("# Session contract"));
			assert.ok(!composed.includes("# Teach — one step at a time"), "no Socratic doctrine leaks in");
		});
	}

	it("teachingStyleBody threads into the teacher only", () => {
		const engine = fauxEngine();
		const style = resolveBuiltinStyle("guided-lesson")!;
		const teacher = teacherAgent.createTeacherAgent(undefined, { engine, teachingStyleBody: style.body });
		assert.equal(teacher.state.systemPrompt, composeInstructions("teacher", undefined, { styleBody: style.body }));
		const prober = teacherAgent.createProberAgent({ chatId: undefined } as never, { engine, teachingStyleBody: style.body });
		assert.equal(prober.state.systemPrompt, composeInstructions("prober"));
		const practice = teacherAgent.createPracticeAgent({} as never, { engine, tools: {}, teachingStyleBody: style.body });
		assert.equal(practice.state.systemPrompt, composeInstructions("practice"));
	});
});

describe("teaching-style frontmatter parser", () => {
	const ok = "---\nname: X\ndescription: Does: things\nicon: Brain\n---\n\nBody text\n";

	it("parses metadata, splits at the first colon, defaults base to false, trims the body", () => {
		assert.deepEqual(parseTeachingStyleFile(ok), { name: "X", description: "Does: things", icon: "Brain", base: false, body: "Body text" });
		assert.equal(parseTeachingStyleFile(ok.replace("icon: Brain", "icon: Brain\nbase: true")).base, true);
		assert.equal(parseTeachingStyleFile(ok.replace("Body text\n", "")).body, "");
		assert.equal(parseTeachingStyleFile(ok.replace(/\n/g, "\r\n")).name, "X", "CRLF tolerated");
	});

	for (const [label, text] of [
		["missing name", ok.replace("name: X\n", "")],
		["empty name", ok.replace("name: X", "name:   ")],
		["missing description", ok.replace("description: Does: things\n", "")],
		["bad icon", ok.replace("icon: Brain", "icon: Rocket")],
		["missing icon", ok.replace("icon: Brain\n", "")],
		["bad base", ok.replace("icon: Brain", "icon: Brain\nbase: yes")],
		["unknown key", ok.replace("icon: Brain", "icon: Brain\ncolor: red")],
		["duplicate key", ok.replace("icon: Brain", "icon: Brain\nname: Y")],
		["no colon", ok.replace("icon: Brain", "icon: Brain\njunk")],
		["no frontmatter", "name: X\n"],
		["unclosed frontmatter", "---\nname: X\n"],
	] as const) {
		it(`rejects ${label}`, () => {
			assert.throws(() => parseTeachingStyleFile(text), TeachingStyleParseError);
		});
	}
});

describe("personal instructions compose last", () => {
	const PERSONAL = () => path.join(PROMPTS_OVERRIDE_DIR, "personal.md");
	const plugin = () => ({ instructions: ["PLUGIN INSTRUCTION"], tools: [] });
	const builders = {
		prober: (engine: PiEngine) => teacherAgent.createProberAgent({ chatId: "personal-chat" } as never, { engine, chatId: "personal-chat", pluginContributions: plugin }),
		teacher: (engine: PiEngine) => teacherAgent.createTeacherAgent(undefined, { engine, chatId: "personal-chat", pluginContributions: plugin }),
		practice: (engine: PiEngine) => teacherAgent.createPracticeAgent({ chatId: "personal-chat", chatStore: { getChat: () => null } } as never, { engine, chatId: "personal-chat", pluginContributions: plugin }),
	};

	it("is appended after plugin instructions for every agent and the side chat, and read fresh", () => {
		const engine = fauxEngine();
		fs.mkdirSync(PROMPTS_OVERRIDE_DIR, { recursive: true });
		fs.writeFileSync(PERSONAL(), "\n  Call me Sam.  \n");
		try {
			for (const [kind, build] of Object.entries(builders)) {
				const prompt = build(engine).state.systemPrompt;
				assert.ok(prompt.endsWith("PLUGIN INSTRUCTION\n\n---\n\nCall me Sam."), kind);
			}
			assert.ok(composeSideChatInstructions().endsWith("\n\n---\n\nCall me Sam."), "side chat");
			fs.writeFileSync(PERSONAL(), "Call me Alex.");
			assert.ok(builders.teacher(engine).state.systemPrompt.endsWith("---\n\nCall me Alex."), "not cached");
		} finally {
			fs.rmSync(PERSONAL(), { force: true });
		}
	});

	for (const [label, setup] of [
		["missing", () => fs.rmSync(PERSONAL(), { force: true })],
		["blank", () => { fs.mkdirSync(PROMPTS_OVERRIDE_DIR, { recursive: true }); fs.writeFileSync(PERSONAL(), "  \n\t\n"); }],
	] as const) {
		it(`is absent when the file is ${label}`, () => {
			const engine = fauxEngine();
			setup();
			try {
				for (const [kind, build] of Object.entries(builders)) {
					assert.ok(build(engine).state.systemPrompt.endsWith("PLUGIN INSTRUCTION"), kind);
				}
				const side = composeSideChatInstructions();
				assert.ok(side.endsWith(fs.readFileSync("src/agent/prompts/side-chat/90-style.md", "utf-8").trim()), "side chat ends with its style");
			} finally {
				fs.rmSync(PERSONAL(), { force: true });
			}
		});
	}
});

describe("test isolation (the suite must never touch real user data)", () => {
	it("every write this suite makes lands under the LH_DATA_DIR seam, not the repo data dir", () => {
		assert.ok(
			PROMPTS_OVERRIDE_DIR.startsWith(TMP_DATA),
			`PROMPTS_OVERRIDE_DIR (${PROMPTS_OVERRIDE_DIR}) must live under the temp seam (${TMP_DATA})`,
		);
		assert.notEqual(
			PROMPTS_OVERRIDE_DIR,
			REPO_PROMPTS,
			"the seam must NOT resolve to the repo's real data/prompts",
		);
		// The suite proves it writes here:
		promptOverrides.writeOverride("system-prompt.md", "isolation probe");
		assert.equal(
			fs.existsSync(path.join(TMP_DATA, "prompts", "system-prompt.md")),
			true,
			"the write landed under the temp dir",
		);
		promptOverrides.deleteOverride("system-prompt.md");
	});
});
