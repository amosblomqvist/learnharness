/**
 * THE GRAPH-CONTEXT MARKER (owner, 2026-10-04 late): a session started
 * with map picks gets its context as a SEPARATE custom message BEFORE
 * the learner's first user message — the picked propositions plus the
 * reasoning chains among them (formatChainLine lines), no more seed
 * text glued into the opening prompt. The model reads the marker's
 * content (toLlmMessages flattens it to a user message like every
 * marker); `details` feeds the transcript's collapsible
 * GraphContextCard (render-practice pins live in the render suite).
 *
 * The route pin drives POST /api/chats under an isolated LH_DATA_DIR
 * (the birth-stamp discipline): picks ride the CREATION, the marker
 * lands as message[0], and the chains derive from the live graph
 * snapshot.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

// ── the seam, BEFORE any config-loading import ──────────────────────────────
const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-graph-context-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { newGraphContextMessage } = await import("../src/core/native-messages.ts");
const { toLlmMessages } = await import("../src/core/native-messages.ts");
import type { LhMessage } from "../src/core/native-messages.ts";
const { projectView } = await import("../src/core/view.ts");
const { POST } = await import("../app/api/chats/route.ts");
const { GET: readMap } = await import("../app/api/graph/route.ts");
const { previewGraphPicks } = await import("../src/core/chains.ts");
const { initialPromptOwed } = await import("../components/chat.tsx");
const { chatStore } = await import("../src/store/chats.ts");
const { graphStore } = await import("../src/store/graph.ts");

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

const PICKS = [
	{ id: "n_a", name: "Modus ponens", statement: "If P implies Q and P holds, Q holds." },
	{ id: "n_b", name: "Soundness", statement: "A valid argument from true premises has a true conclusion." },
];

const createdAt = "2026-12-29T00:00:00.000Z";
function seed(id: string, name: string, statement = name, source = "src_test") {
	const pick = { id, name, statement };
	graphStore.appendNode({ ...pick, aliases: [], createdAt, provenance: [{ chatId: source, messageId: "" }] });
	return pick;
}

function assertChain(id: string, premises: string[], conclusion: string, source = "src_test") {
	graphStore.appendChain({ id, premises, conclusion, createdAt, provenance: [{ chatId: source, messageId: "" }] });
}

function startWith(propositions: unknown, kind = "practice") {
	return POST(new Request("http://test/api/chats", {
		method: "POST",
		body: JSON.stringify({ title: "Graph review", kind, graphContext: { propositions } }),
	}));
}

async function markerFor(picks: typeof PICKS, kind?: string) {
	const response = await startWith(picks, kind);
	assert.equal(response.status, 200);
	const { id } = await response.json();
	const marker = chatStore.getChat(id)!.messages[0]!;
	const [wire] = toLlmMessages([marker]);
	const content = (wire!.content as { text: string }[])[0]!.text;
	const details = (marker as ReturnType<typeof newGraphContextMessage>).details as { propositions: typeof PICKS; chains: string[] };
	return { ...details, content };
}

// ── the pure marker ─────────────────────────────────────────────────────────

describe("newGraphContextMessage", () => {
	it("frames the context for the model: propositions listed, chains appended", () => {
		const m = newGraphContextMessage(PICKS, ["Modus ponens → Soundness"]);
		assert.equal(m.customType, "graph-context");
		assert.match(m.content, /\[Session context\] — picked from the learner's knowledge map/);
		// IDS FIRST (owner round 9): every pick carries its id — the problem
		// tool's target field references these; names alone no longer.
		assert.ok(m.content.includes(`- [${PICKS[0]!.id}] Modus ponens: If P implies Q and P holds, Q holds.`));
		assert.ok(m.content.includes("Reasoning chains among them"));
		assert.ok(m.content.includes("- Modus ponens → Soundness"));
		// the UI payload is the structured pick, not the flattened text
		assert.deepEqual(m.details, { propositions: PICKS, chains: ["Modus ponens → Soundness"] });
	});

	it("no chains: the chains section stays out entirely", () => {
		const m = newGraphContextMessage(PICKS, []);
		assert.ok(!m.content.includes("Reasoning chains"));
		assert.deepEqual(m.details, { propositions: PICKS, chains: [] });
	});

	it("toLlmMessages flattens it to a user message (the model's face)", () => {
		const m = newGraphContextMessage(PICKS, ["Modus ponens → Soundness"]);
		const wire = toLlmMessages([m as unknown as LhMessage] as never);
		assert.equal(wire.length, 1);
		assert.equal(wire[0]!.role, "user");
		assert.ok(String((wire[0]!.content as { text?: string }[])[0]!.text).includes("[Session context]"));
	});

	it("projectView: a user-side data part — never a text bubble", () => {
		const m = newGraphContextMessage(PICKS, []);
		const view = projectView([m as unknown as LhMessage] as never);
		assert.equal(view.length, 1);
		assert.equal(view[0]!.role, "user");
		const part = view[0]!.parts[0] as { type: string; data: unknown };
		assert.equal(part.type, "data-graph-context");
		assert.deepEqual(part.data, m.details);
	});
});

// ── the first-send gate (the dead first turn, owner report 2026-10-04) ──────

describe("initialPromptOwed", () => {
	it("a marker-only record still owes the prompt — scaffolding is not conversation", () => {
		const marker = newGraphContextMessage(PICKS, []);
		assert.equal(initialPromptOwed([marker as never], "drill me on logic"), true);
	});

	it("once a user or assistant message exists, the prompt is spent", () => {
		const marker = newGraphContextMessage(PICKS, []);
		const user = { role: "user" } as never;
		assert.equal(initialPromptOwed([marker as never, user], "drill me"), false);
		assert.equal(initialPromptOwed([{ role: "assistant" } as never], "drill me"), false);
	});

	it("no prompt → nothing owed (the empty-draft case)", () => {
		assert.equal(initialPromptOwed([], undefined), false);
	});
});

// ── the route (picks ride the creation) ─────────────────────────────────────

describe("POST /api/chats — graphContext becomes message[0]", () => {
	it("shows one IPv4 argument from three sources in the map, saved card and provider input", async () => {
		const picks = [
			seed("n_dst", "Remote subnet"), seed("n_route", "Route via gateway"), seed("n_frame", "Gateway MAC"),
		];
		assertChain("arg_hop", ["n_dst", "n_route"], "n_frame");
		for (const source of ["src_notes", "src_review"]) {
			for (const p of picks) seed(p.id, "Alias " + p.name, "Reworded statement", source);
			assertChain("arg_hop", ["n_route", "n_dst"], "n_frame", source);
		}
		// A longer argument also exists. The map simplifies it without losing it.
		const extra = seed("n_extra", "Additional fact");
		assertChain("arg_long", ["n_route", "n_dst", "n_extra"], "n_frame");
		const snapshot = await (await readMap()).json();
		const displayed = snapshot.chains.filter((c: { conclusion: string }) => c.conclusion === "n_frame");
		assert.equal(displayed.length, 1);
		assert.equal(displayed[0].provenance.length, 3);
		for (const kind of ["practice", "teach"]) {
			const marker = await markerFor([...picks, extra], kind);
			assert.deepEqual(marker.propositions, [...picks, extra]);
			assert.deepEqual(marker.chains.filter((c) => c.includes("→")), ["Remote subnet, Route via gateway → Gateway MAC"]);
			assert.equal(marker.content.match(/→ Gateway MAC/g)?.length, 1);
			assert.doesNotMatch(marker.content, /Alias|Reworded/);
		}
	});

	it("keeps independent arguments with identical labels distinct by node id", async () => {
		const left = seed("n_l", "Address", "Link layer");
		const right = seed("n_r", "Address", "Network layer");
		const result = seed("n_result", "Result");
		assertChain("arg_left", [left.id], result.id);
		assertChain("arg_right", [right.id], result.id);
		const { chains, content } = await markerFor([left, right, result]);
		assert.equal(new Set(chains).size, 2);
		for (const id of ["n_l", "n_r"]) {
			const line = chains.find((line) => line.includes(id));
			assert.ok(line && content.includes(line));
		}
	});

	it("does not confuse a single label with a list of premises or another arrow", async () => {
		const x = seed("n_x", "X");
		const y = seed("n_y", "Y");
		const xy = seed("n_xy", "X, Y");
		const arrow = seed("n_arrow", "X → Y");
		const goal = seed("n_goal", "Goal");
		assertChain("arg_both", [x.id, y.id], goal.id);
		assertChain("arg_one", [xy.id], goal.id);
		assertChain("arg_arrow", [arrow.id], goal.id);
		const { chains, content } = await markerFor([x, y, xy, arrow, goal]);
		assert.equal(new Set(chains).size, 3);
		assert.ok(chains.includes("X, Y → Goal"));
		assert.ok(chains.includes('"X, Y" → Goal'));
		assert.ok(content.includes('"X → Y" → Goal'));
	});

	it("preserves complete arguments when another route to a conclusion is outside the selection", async () => {
		const a = seed("n_origin", "Origin");
		const b = seed("n_other", "Other");
		const extra = seed("n_extra_route", "Extra route");
		const goal = seed("n_outcome", "Outcome");
		for (const { id } of [a, b, extra]) assertChain("arg_" + id, [id], goal.id);
		const { chains, content } = await markerFor([a, b, goal]);
		assert.deepEqual(chains, ["Origin → Outcome", "Other → Outcome"]);
		assert.match(content, /Another argument for Outcome has premises outside the selection/);
		assert.doesNotMatch(content, /Extra route/);
	});

	it("checks the previewed relationships, including omitted premises, without rejecting unrelated edits", async () => {
		const a = seed("n_prev_a", "Alpha");
		const b = seed("n_prev_b", "Beta");
		const c = seed("n_prev_c", "Gamma");
		const preview = async () => {
			const snapshot = await (await readMap()).json();
			return previewGraphPicks([a.id, b.id], snapshot.propositions, snapshot.chains).picks;
		};
		const original = await preview();
		seed("n_unrelated", "Unrelated");
		const first = await markerFor(original);
		assert.deepEqual(first.propositions, [a, b], "preview metadata never rides the saved card");
		const count = chatStore.listChats().length;
		assertChain("arg_ab", [a.id], b.id);
		assert.equal((await startWith(original)).status, 409);
		const beforeExternal = await preview();
		assertChain("arg_cb", [c.id], b.id);
		assert.equal((await startWith(beforeExternal)).status, 409);
		assert.equal(chatStore.listChats().length, count);
		assert.deepEqual((await markerFor(await preview())).chains, ["Alpha → Beta"]);
	});

	it("requires a fresh selection if a picked node disappears or changes before sending", async () => {
		const pick = seed("n_current", "Current label");
		const before = chatStore.listChats().length;
		for (const stale of [{ ...pick, id: "n_missing" }, { ...pick, name: "Old" }, { ...pick, statement: "Old" }]) {
			const response = await startWith([stale]);
			assert.equal(response.status, 409);
			assert.equal((await response.json()).code, "graph-selection-stale");
		}
		assert.equal(chatStore.listChats().length, before, "no empty chats created");
	});

	it("writes the marker before any user message; chains derive from the live graph", async () => {
		// Seed the map: two picked nodes joined by one chain.
		const node = (id: string, name: string, statement: string) => ({
			id, name, statement, aliases: [] as string[], createdAt: "2026-10-01T00:00:00.000Z", provenance: [],
		});
		graphStore.appendNode(node("n_a", "Modus ponens", "If P implies Q and P holds, Q holds."));
		graphStore.appendNode(node("n_b", "Soundness", "A valid argument from true premises has a true conclusion."));
		graphStore.appendChain({
			id: "arg_1", premises: ["n_a"], conclusion: "n_b",
			provenance: [], createdAt: "2026-10-01T00:00:00.000Z",
		});

		const res = await POST(new Request("http://test/api/chats", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				title: "drill me on logic",
				kind: "practice",
				graphContext: { propositions: PICKS },
			}),
		}));
		assert.equal(res.status, 200);
		const { id } = (await res.json()) as { id: string };

		const record = chatStore.getChat(id)!;
		assert.equal(record.messages.length, 1, "the marker is message[0], alone until the first turn");
		const m = record.messages[0] as { role: string; customType: string; content: string };
		assert.equal(m.role, "custom");
		assert.equal(m.customType, "graph-context");
		assert.ok(m.content.includes("- [n_a] Modus ponens: If P implies Q and P holds, Q holds."));
		// the chain AMONG the picks rides the marker (formatChainLine shape — names)
		assert.ok(m.content.includes("- Modus ponens → Soundness"));
	});

	it("allows all 64 nodes, rejects 65 before creation and never drops the last premise", async () => {
		const picks = Array.from({ length: 65 }, (_, i) => seed("n_bulk" + i, "Node " + i));
		assertChain("arg_bulk", [picks[64]!.id], picks[0]!.id);
		const before = chatStore.listChats().length;
		for (const kind of ["practice", "teach", "lang:drill"]) {
			const response = await startWith(picks, kind);
			assert.equal(response.status, 400);
			const body = await response.json();
			assert.equal(body.code, "graph-selection-too-large");
			assert.match(body.error, /64/);
		}
		assert.equal(chatStore.listChats().length, before);
		const adjusted = picks.filter((_, i) => i !== 1);
		const marker = await markerFor(adjusted);
		assert.deepEqual(marker.propositions, adjusted);
		assert.ok(marker.chains.includes("Node 64 → Node 0"));
	});

	it("marks omitted premises for standalone and connected nodes without giving away unselected content", async () => {
		const a = seed("n_part_a", "First");
		const b = seed("n_part_b", "Hidden", "Unselected statement");
		const c = seed("n_part_c", "Middle");
		const d = seed("n_part_d", "Last");
		assertChain("arg_partial", [a.id, b.id], c.id);
		assertChain("arg_next", [c.id], d.id);
		for (const picks of [[a, c], [a, c, d]]) {
			const { content, chains } = await markerFor(picks);
			assert.match(content, /Middle \(premises outside selection\)/);
			assert.doesNotMatch(content, /Hidden|Unselected statement|n_part_b|First → Middle|Middle \(no premises\)/);
			assert.ok(chains.includes("First (no premises)"));
			assert.ok(chains.some((c) => c.includes("Middle (premises outside selection)")));
		}
		const complete = await markerFor([a, b, c, d]);
		assert.doesNotMatch(complete.content, /outside selection/);
		assert.ok(complete.chains.includes("First, Hidden → Middle"));
	});

	it("rejects malformed or repeated selections as a whole, before saving a chat", async () => {
		const a = seed("n_check", "Check");
		const before = chatStore.listChats().length;
		for (const raw of ["junk", null, [a, 42], [a, { id: a.id }], [a, a], [{ ...a, id: "" }]]) {
			const response = await startWith(raw);
			assert.equal(response.status, 400);
			assert.equal((await response.json()).code, "graph-selection-invalid");
		}
		assert.equal(chatStore.listChats().length, before);
	});

	it("no picks → no marker, an empty record as before", async () => {
		for (const body of [{ title: "t" }, { title: "t", graphContext: { propositions: [] } }]) {
			const res = await POST(new Request("http://test/api/chats", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			}));
			const { id } = (await res.json()) as { id: string };
			assert.equal(chatStore.getChat(id)!.messages.length, 0);
		}
	});
});
