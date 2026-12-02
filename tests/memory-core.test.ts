import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	applyMemoryOps,
	buildMemorySnapshot,
	describeMemoryResults,
	emptyMemory,
	isMemoryEmpty,
	isProjectMemoryEmpty,
	MEMORY_PROFILE_ID,
	memoryLimits,
	memoryOverview,
	memoryTokens,
	parseMemory,
	projectMemoryTopics,
	projectTopicCount,
	readMemory,
	renderMemoryIndex,
	renderMemoryTopic,
	totalMemoryTokens,
	withoutProjectTopics,
	type MemoryActor,
	type MemoryLimits,
	type MemoryOp,
	type MemoryOpResult,
	type MemoryState,
} from "../src/core/memory.ts";
import { DEFAULT_PROJECT_ID } from "../src/core/contracts/projects.ts";

const T0 = "2026-12-01T00:00:00.000Z";
const T1 = "2026-12-02T00:00:00.000Z";
const D = DEFAULT_PROJECT_ID;

/** Deterministic ids: t_1, e_2, … in mint order. */
function apply(state: MemoryState, ops: MemoryOp[], actor: MemoryActor = "intake", limits: MemoryLimits = memoryLimits(), now = T1, projectId = D) {
	let n = 0;
	const seen = new Set(state.topics.flatMap((topic) => [topic.id, ...topic.entries.map((entry) => entry.id)]));
	return applyMemoryOps(state, ops, {
		actor, projectId, limits, now, chatId: "chat_1",
		newId: () => { do n++; while (seen.has(`t_${n}`) || seen.has(`e_${n}`)); return String(n); },
	});
}

/** The same, in another project. */
const applyIn = (projectId: string, state: MemoryState, ops: MemoryOp[], actor: MemoryActor = "intake", limits: MemoryLimits = memoryLimits()) =>
	apply(state, ops, actor, limits, T1, projectId);

const errorOf = (result: MemoryOpResult | undefined): string => (result && !result.ok ? result.error : "");

function seeded(): MemoryState {
	return apply(emptyMemory(T0), [
		{ op: "add_entry", topic: "profile", text: "Third-year EE undergraduate" },
		{ op: "create_topic", name: "Linear Algebra", description: "Solid at computation, weak geometric intuition" },
		{ op: "add_entry", topic: "Linear Algebra", text: "Computes eigenvalues fluently" },
	]).state;
}

describe("emptyMemory / parseMemory", () => {
	it("starts with only an empty Profile", () => {
		const state = emptyMemory(T0);
		assert.equal(state.topics.length, 1);
		assert.equal(state.topics[0]!.id, MEMORY_PROFILE_ID);
		assert.equal(isMemoryEmpty(state), true);
		assert.deepEqual(parseMemory(JSON.parse(JSON.stringify(state))), state);
	});

	it("round-trips a populated memory", () => {
		const state = seeded();
		assert.deepEqual(parseMemory(JSON.parse(JSON.stringify(state))), state);
	});

	it("refuses invalid or newer data instead of repairing it", () => {
		const good = seeded();
		const cases: unknown[] = [
			null,
			[],
			{ ...good, version: 2 },
			{ ...good, topics: good.topics.slice(1) }, // Profile must lead
			{ ...good, topics: [...good.topics, good.topics[1]] }, // duplicate topic id
			{ ...good, sessions: [] },
			{ ...good, sessions: { chat_1: { lastMessageId: 3 } } },
			{ ...good, topics: [{ ...good.topics[0], entries: [{ id: "e", text: "x" }] }] },
			{ ...good, topics: [{ ...good.topics[0], entries: [{ ...good.topics[0]!.entries[0], source: { actor: "nobody" } }] }] },
			{ ...good, topics: [good.topics[0], { ...good.topics[1], projectId: "../escape" }] }, // not a project id
			{ ...good, topics: [good.topics[0], { ...good.topics[1], projectId: 7 }] },
			{ ...good, topics: [{ ...good.topics[0], projectId: "physics" }, good.topics[1]] }, // the Profile belongs to every project
		];
		for (const raw of cases) assert.throws(() => parseMemory(raw), /invalid or newer/);
	});

	it("reads a topic's project; an absent one is the default project", () => {
		const good = seeded();
		const withProject = { ...good, topics: [good.topics[0], { ...good.topics[1], projectId: "physics" }] };
		assert.deepEqual(parseMemory(JSON.parse(JSON.stringify(withProject))), withProject);
		assert.equal(good.topics[1]!.projectId, undefined);
		assert.deepEqual(projectMemoryTopics(good, D).map((t) => t.name), ["Profile", "Linear Algebra"]);
	});
});

describe("applyMemoryOps", () => {
	it("applies in order, so a later operation can use a topic created earlier by name", () => {
		const { state, results, changed } = apply(emptyMemory(T0), [
			{ op: "create_topic", name: " Goals ", description: "Grad-school entrance exam, Dec 2027" },
			{ op: "add_entry", topic: "goals", text: "Sits the maths paper in December 2027" },
		]);
		assert.equal(changed, true);
		assert.deepEqual(results.map((r) => r.ok), [true, true]);
		const goals = state.topics[1]!;
		assert.equal(goals.name, "Goals");
		assert.equal(goals.entries.length, 1);
		assert.deepEqual(goals.entries[0]!.source, { actor: "intake", chatId: "chat_1" });
		assert.equal(goals.entries[0]!.userEdited, undefined);
		assert.equal(goals.updatedAt, T1);
	});

	it("never mutates its input", () => {
		const before = seeded();
		const copy = structuredClone(before);
		apply(before, [{ op: "delete_topic", topic: "Linear Algebra" }, { op: "add_entry", topic: "profile", text: "x" }]);
		assert.deepEqual(before, copy);
	});

	it("rejects one operation without stopping the rest, with a reason the model can act on", () => {
		const { state, results } = apply(seeded(), [
			{ op: "add_entry", topic: "Probability", text: "Confuses P(A|B) with P(B|A)" },
			{ op: "add_entry", topic: "profile", text: "Reads English comfortably" },
		]);
		assert.equal(results[0]!.ok, false);
		assert.match((results[0] as { error: string }).error, /No topic "Probability"\. Create it first/);
		assert.equal(results[1]!.ok, true);
		assert.equal(state.topics[0]!.entries.length, 2);
		assert.match(describeMemoryResults(results), /^1 of 2 operation\(s\) applied\.\n1\. REJECTED add_entry: /);
	});

	it("protects the Profile topic itself", () => {
		const { results, changed } = apply(seeded(), [
			{ op: "delete_topic", topic: "profile" },
			{ op: "update_topic", topic: "Profile", name: "Me" },
		]);
		assert.equal(changed, false);
		assert.deepEqual(results.map((r) => r.ok), [false, false]);
	});

	it("refuses duplicate topic names, including the reserved Profile", () => {
		const { results } = apply(seeded(), [
			{ op: "create_topic", name: "linear algebra", description: "again" },
			{ op: "create_topic", name: "PROFILE", description: "again" },
			{ op: "update_topic", topic: "Linear Algebra", name: "Profile" },
		]);
		assert.deepEqual(results.map((r) => r.ok), [false, false, false]);
	});

	it("renames and redescribes a topic, and lets a topic keep its own name", () => {
		const { state, results } = apply(seeded(), [
			{ op: "update_topic", topic: "Linear Algebra", name: "Linear Algebra", description: "Updated" },
		]);
		assert.equal(results[0]!.ok, true);
		assert.equal(state.topics[1]!.description, "Updated");
	});

	it("updates text in place and moves an entry between topics", () => {
		const base = seeded();
		const entryId = base.topics[1]!.entries[0]!.id;
		const { state, results } = apply(base, [
			{ op: "update_entry", entry: entryId, text: "Computes 2×2 eigenvalues fluently" },
			{ op: "update_entry", entry: entryId, topic: "profile" },
		]);
		assert.deepEqual(results.map((r) => r.ok), [true, true]);
		assert.equal(state.topics[1]!.entries.length, 0);
		assert.equal(state.topics[0]!.entries.at(-1)!.text, "Computes 2×2 eigenvalues fluently");
		assert.equal(state.topics[0]!.entries.at(-1)!.createdAt, base.topics[1]!.entries[0]!.createdAt);
	});

	it("rejects an update that changes nothing, and unknown ids", () => {
		const base = seeded();
		const entryId = base.topics[1]!.entries[0]!.id;
		const { results } = apply(base, [
			{ op: "update_entry", entry: entryId },
			{ op: "update_entry", entry: "e_missing", text: "x" },
			{ op: "delete_entry", entry: "e_missing" },
			{ op: "delete_topic", topic: "Nope" },
			{ op: "add_entry", text: "no topic" },
		]);
		assert.deepEqual(results.map((r) => r.ok), [false, false, false, false, false]);
	});

	it("reports an unknown op name instead of throwing", () => {
		const { results } = apply(seeded(), [{ op: "rename" } as unknown as MemoryOp]);
		assert.equal(results[0]!.ok, false);
		assert.match((results[0] as { error: string }).error, /Unknown operation "rename"/);
	});
});

describe("learner-written entries", () => {
	it("marks what the learner adds or edits", () => {
		const base = seeded();
		const { state } = apply(base, [
			{ op: "add_entry", topic: "profile", text: "Prefers examples before definitions" },
			{ op: "update_entry", entry: base.topics[1]!.entries[0]!.id, text: "Edited by me" },
		], "user");
		assert.equal(state.topics[0]!.entries.at(-1)!.userEdited, true);
		assert.equal(state.topics[1]!.entries[0]!.userEdited, true);
		// The original writer stays on record.
		assert.equal(state.topics[1]!.entries[0]!.source.actor, "intake");
	});

	it("the worker can neither change nor delete them, nor delete their topic", () => {
		const base = seeded();
		const entryId = base.topics[1]!.entries[0]!.id;
		const edited = apply(base, [{ op: "update_entry", entry: entryId, text: "Mine" }], "user").state;
		const { results, changed } = apply(edited, [
			{ op: "update_entry", entry: entryId, text: "Overwritten" },
			{ op: "delete_entry", entry: entryId },
			{ op: "delete_topic", topic: "Linear Algebra" },
		], "worker");
		assert.equal(changed, false);
		assert.deepEqual(results.map((r) => r.ok), [false, false, false]);
		// It may still add alongside.
		assert.equal(apply(edited, [{ op: "add_entry", topic: "Linear Algebra", text: "Later evidence contradicts the above" }], "worker").changed, true);
	});

	it("the manager and the intake agent may change them", () => {
		const base = seeded();
		const entryId = base.topics[1]!.entries[0]!.id;
		const edited = apply(base, [{ op: "update_entry", entry: entryId, text: "Mine" }], "user").state;
		for (const actor of ["manager", "intake"] as const) {
			assert.equal(apply(edited, [{ op: "delete_topic", topic: "Linear Algebra" }], actor).changed, true);
		}
	});
});

describe("the token estimate", () => {
	it("counts Latin text at four characters a token", () => {
		assert.equal(memoryTokens(""), 0);
		assert.equal(memoryTokens("abcd"), 1);
		assert.equal(memoryTokens("abcde"), 2);
	});

	it("counts each CJK character as one token, punctuation included", () => {
		assert.equal(memoryTokens("特征向量"), 4);
		assert.equal(memoryTokens("特征向量。"), 5);
		assert.equal(memoryTokens("ひらがなカタカナ"), 8);
		assert.equal(memoryTokens("한국어"), 3);
		assert.equal(memoryTokens("，（）"), 3, "fullwidth punctuation");
	});

	it("adds the two for mixed text", () => {
		// 5 CJK characters + 9 others (ceil(9 / 4) = 3).
		assert.equal(memoryTokens("会算 $A=PDP$ 对角化"), 8);
	});

	it("counts a character outside the BMP once", () => {
		assert.equal("𠀀".length, 2);
		assert.equal(memoryTokens("𠀀"), 1);
	});

	it("is what the limits measure: a Chinese entry fills a topic four times faster", () => {
		const limits: MemoryLimits = { ...memoryLimits(), profileTokens: 10 };
		const { results } = apply(emptyMemory(T0), [
			{ op: "add_entry", topic: "profile", text: "电子工程系大三学生。" }, // 10 tokens: exactly the limit
			{ op: "add_entry", topic: "profile", text: "好" },
		], "intake", limits);
		assert.deepEqual(results.map((r) => r.ok), [true, false]);
		assert.match((results[1] as { error: string }).error, /The Profile is full/);
	});
});

describe("limits", () => {
	const tight: MemoryLimits = { capacityTokens: 30, topicTokens: 20, profileTokens: 10, entryChars: 60, topicNameChars: 12, topicDescriptionChars: 20, topics: 2 };
	const chars = (n: number) => "x".repeat(n);

	it("bounds entry text, topic names and descriptions", () => {
		const { results } = apply(emptyMemory(T0), [
			{ op: "add_entry", topic: "profile", text: chars(61) },
			{ op: "add_entry", topic: "profile", text: "   " },
			{ op: "create_topic", name: chars(13), description: "ok" },
			{ op: "create_topic", name: "ok", description: chars(21) },
			{ op: "create_topic", name: "ok", description: "" },
		], "intake", tight);
		assert.deepEqual(results.map((r) => r.ok), [false, false, false, false, false]);
	});

	it("bounds the Profile separately from topics", () => {
		// 40 chars = 10 tokens: exactly the Profile's limit.
		const { state, results } = apply(emptyMemory(T0), [
			{ op: "add_entry", topic: "profile", text: chars(40) },
			{ op: "add_entry", topic: "profile", text: chars(4) },
		], "intake", tight);
		assert.deepEqual(results.map((r) => r.ok), [true, false]);
		assert.match((results[1] as { error: string }).error, /The Profile is full/);
		assert.equal(totalMemoryTokens(state), 10);
	});

	it("bounds a topic, then the whole, and counts topics", () => {
		const { results } = apply(emptyMemory(T0), [
			{ op: "create_topic", name: "A", description: "a" },
			{ op: "create_topic", name: "B", description: "b" },
			{ op: "create_topic", name: "C", description: "c" }, // third topic: over the count
			{ op: "add_entry", topic: "A", text: chars(60) }, // 15 tokens
			{ op: "add_entry", topic: "A", text: chars(24) }, // 6 more: topic A over 20
			{ op: "add_entry", topic: "B", text: chars(60) }, // 15: whole now 30
			{ op: "add_entry", topic: "B", text: chars(4) }, // 1 more: whole over 30
		], "intake", tight);
		assert.deepEqual(results.map((r) => r.ok), [true, true, false, true, false, true, false]);
		assert.match((results[2] as { error: string }).error, /already has 2 topics/);
		assert.match((results[4] as { error: string }).error, /Topic "A" is full/);
		assert.match((results[6] as { error: string }).error, /Memory is full/);
	});

	it("a delete earlier in the batch makes room for an add", () => {
		const full = apply(emptyMemory(T0), [{ op: "add_entry", topic: "profile", text: chars(40) }], "intake", tight).state;
		const { results } = apply(full, [
			{ op: "delete_entry", entry: full.topics[0]!.entries[0]!.id },
			{ op: "add_entry", topic: "profile", text: chars(40) },
		], "intake", tight);
		assert.deepEqual(results.map((r) => r.ok), [true, true]);
	});

	it("a move is judged by the destination, an edit by its growth", () => {
		const base = apply(emptyMemory(T0), [
			{ op: "create_topic", name: "A", description: "a" },
			{ op: "add_entry", topic: "A", text: chars(60) }, // 15 tokens
			{ op: "add_entry", topic: "profile", text: chars(40) }, // 10: whole 25 of 30
		], "intake", tight).state;
		const big = base.topics[1]!.entries[0]!.id;
		const { results } = apply(base, [
			{ op: "update_entry", entry: big, topic: "profile" }, // Profile would hold 25 of 10
			{ op: "update_entry", entry: big, text: chars(20) }, // shrinking always fits
		], "intake", tight);
		assert.deepEqual(results.map((r) => r.ok), [false, true]);
	});

	it("lowering capacity below the current size deletes nothing", () => {
		const state = seeded();
		const { state: after, results } = apply(state, [{ op: "add_entry", topic: "profile", text: "more" }], "intake", { ...memoryLimits(), capacityTokens: 1 });
		assert.equal(results[0]!.ok, false);
		assert.deepEqual(after, state);
	});
});

describe("reading views", () => {
	it("the index shows the Profile in full and one line per topic", () => {
		assert.equal(renderMemoryIndex(seeded(), D), [
			"### Profile",
			"- Third-year EE undergraduate",
			"",
			"### Topics",
			"- Linear Algebra — Solid at computation, weak geometric intuition (1 entry)",
		].join("\n"));
		assert.equal(renderMemoryIndex(emptyMemory(T0), D), "### Profile\n(empty)\n\n### Topics\n(none yet)");
	});

	it("writers see ids and the learner mark", () => {
		const base = seeded();
		const state = apply(base, [{ op: "add_entry", topic: "Linear Algebra", text: "Mine" }], "user").state;
		const topic = state.topics[1]!;
		assert.equal(renderMemoryTopic(state, D, topic.id, { ids: true }), [
			`### [${topic.id}] Linear Algebra — Solid at computation, weak geometric intuition`,
			`- [${topic.entries[0]!.id}] Computes eigenvalues fluently`,
			`- [${topic.entries[1]!.id}] Mine [user]`,
		].join("\n"));
		assert.match(renderMemoryIndex(state, D, { ids: true }), new RegExp(`- \\[${topic.id}\\] Linear Algebra — .* \\(2 entries\\)`));
	});

	it("tutors see neither", () => {
		const text = renderMemoryTopic(seeded(), D, "linear algebra")!;
		assert.equal(text, "### Linear Algebra — Solid at computation, weak geometric intuition\n- Computes eigenvalues fluently");
	});

	it("readMemory falls back to the current index for a stale reference", () => {
		const state = seeded();
		assert.equal(readMemory(state, D, undefined), renderMemoryIndex(state, D));
		assert.equal(readMemory(state, D, "  "), renderMemoryIndex(state, D));
		assert.match(readMemory(state, D, "Old Name"), /^No topic "Old Name"\. The current memory:\n\n### Profile/);
		assert.equal(renderMemoryTopic(state, D, "Old Name"), null);
	});
});

describe("buildMemorySnapshot / memoryOverview", () => {
	it("an empty memory yields no snapshot", () => {
		assert.equal(buildMemorySnapshot(emptyMemory(T0), D, T1), null);
	});

	it("the snapshot is the preamble plus the index, dated", () => {
		const state = seeded();
		const snapshot = buildMemorySnapshot(state, D, T1)!;
		assert.equal(snapshot.at, T1);
		assert.ok(snapshot.text.startsWith("## Learner memory (index from 2026-12-02)\n\n"));
		assert.ok(snapshot.text.includes("`memory_read`"));
		assert.ok(snapshot.text.endsWith(renderMemoryIndex(state, D)));
	});

	it("the overview lists topics without their entries", () => {
		const overview = memoryOverview(seeded(), D, memoryLimits(1234));
		assert.equal(overview.entryCount, 2);
		assert.equal(overview.limits.capacityTokens, 1234);
		assert.deepEqual(overview.topics.map((t) => [t.name, t.entryCount]), [["Profile", 1], ["Linear Algebra", 1]]);
		assert.equal(overview.tokens, overview.topics.reduce((sum, t) => sum + t.tokens, 0));
		assert.ok(!("entries" in overview.topics[0]!));
	});
});

describe("projects: the Profile is shared, every other topic belongs to one project", () => {
	/** The seeded default project (Linear Algebra) plus a physics project (Mechanics). */
	function twoProjects(): MemoryState {
		return applyIn("physics", seeded(), [
			{ op: "create_topic", name: "Mechanics", description: "Newton's laws and free-body diagrams" },
			{ op: "add_entry", topic: "Mechanics", text: "Draws free-body diagrams carefully" },
		]).state;
	}
	const named = (state: MemoryState, name: string) => state.topics.find((t) => t.name === name)!;

	it("a new topic belongs to the writer's project; the default project's topics carry no projectId", () => {
		const state = twoProjects();
		assert.equal(named(state, "Mechanics").projectId, "physics");
		assert.equal(named(state, "Linear Algebra").projectId, undefined);
		assert.equal(apply(state, [{ op: "create_topic", name: "Goals", description: "g" }]).state.topics.at(-1)!.projectId, undefined);
		assert.deepEqual(projectMemoryTopics(state, "physics").map((t) => t.name), ["Profile", "Mechanics"]);
		assert.deepEqual(projectMemoryTopics(state, D).map((t) => t.name), ["Profile", "Linear Algebra"]);
		assert.deepEqual(projectMemoryTopics(state, "chemistry").map((t) => t.name), ["Profile"]);
	});

	it("lookups by name or id see only the Profile and the project's own topics", () => {
		const state = twoProjects();
		const algebra = named(state, "Linear Algebra");
		const { results, changed } = applyIn("physics", state, [
			{ op: "add_entry", topic: "Linear Algebra", text: "x" },
			{ op: "add_entry", topic: algebra.id, text: "x" },
			{ op: "update_topic", topic: algebra.id, description: "hijacked" },
			{ op: "delete_topic", topic: "linear algebra" },
		]);
		assert.equal(changed, false);
		assert.deepEqual(results.map((r) => r.ok), [false, false, false, false]);
		assert.match(errorOf(results[1]), new RegExp(`^No topic "${algebra.id}"\\.`));
		// The Profile is reachable from every project.
		const profile = applyIn("physics", state, [{ op: "add_entry", topic: "profile", text: "Works evenings" }]);
		assert.equal(profile.results[0]!.ok, true);
		assert.ok(renderMemoryIndex(profile.state, D).includes("- Works evenings"), "the default project sees it too");
	});

	it("an entry in another project can be neither updated nor deleted by id", () => {
		const state = twoProjects();
		const entry = named(state, "Linear Algebra").entries[0]!.id;
		const { results, changed } = applyIn("physics", state, [
			{ op: "update_entry", entry, text: "Overwritten" },
			{ op: "update_entry", entry, topic: "Mechanics" },
			{ op: "delete_entry", entry },
		], "manager");
		assert.equal(changed, false);
		assert.deepEqual(results.map((r) => r.ok), [false, false, false]);
		assert.deepEqual(results.map(errorOf), [`No entry "${entry}".`, `No entry "${entry}".`, `No entry "${entry}".`]);
	});

	it("update_entry cannot move an entry into another project's topic, but can move it through the Profile within the project", () => {
		const state = twoProjects();
		const mechanics = named(state, "Mechanics");
		const entry = named(state, "Linear Algebra").entries[0]!.id;
		const into = apply(state, [{ op: "update_entry", entry, topic: mechanics.id }]);
		assert.equal(into.changed, false);
		assert.equal(errorOf(into.results[0]), `No topic "${mechanics.id}".`);
		const viaProfile = apply(state, [{ op: "update_entry", entry, topic: "profile" }]);
		assert.equal(viaProfile.results[0]!.ok, true);
		// From the Profile, physics may now move it into its own topic.
		const onward = applyIn("physics", viaProfile.state, [{ op: "update_entry", entry, topic: "Mechanics" }]);
		assert.equal(onward.results[0]!.ok, true);
		assert.ok(named(onward.state, "Mechanics").entries.some((e) => e.id === entry));
	});

	it("topic names are unique within the project and the Profile, not across projects", () => {
		const state = twoProjects();
		const { results, state: after } = applyIn("physics", state, [
			{ op: "create_topic", name: "Linear Algebra", description: "Vectors in mechanics" }, // the default project's name: fine here
			{ op: "create_topic", name: "mechanics", description: "again" }, // this project's own: refused
			{ op: "create_topic", name: "Profile", description: "again" }, // reserved everywhere
			{ op: "update_topic", topic: "Mechanics", name: "Linear algebra" }, // clashes with the one just created here
		]);
		assert.deepEqual(results.map((r) => r.ok), [true, false, false, false]);
		assert.match(errorOf(results[1]), /^A topic named "Mechanics" already exists/);
		assert.equal(after.topics.filter((t) => t.name === "Linear Algebra").length, 2);
		// No rejection names another project's topic.
		const fresh = applyIn("chemistry", twoProjects(), [{ op: "create_topic", name: "Profile", description: "x" }]);
		assert.match(errorOf(fresh.results[0]), /"Profile" already exists \(id profile\)/);
		for (const result of [...results, ...fresh.results]) assert.ok(!errorOf(result).includes(named(state, "Linear Algebra").id));
	});

	it("ids stay unique across the whole file", () => {
		const state = twoProjects();
		const taken = named(state, "Mechanics").id.slice(2);
		// An id source that offers an id already used in ANOTHER project first.
		const ids = [taken, "fresh"];
		const { state: after } = applyMemoryOps(state, [{ op: "create_topic", name: "Goals", description: "g" }], {
			actor: "intake", projectId: D, limits: memoryLimits(), now: T1, newId: () => ids.shift() ?? "spare",
		});
		assert.equal(after.topics.at(-1)!.id, "t_fresh");
		assert.doesNotThrow(() => parseMemory(after));
	});

	it("the topic count and the capacity stay over the whole memory", () => {
		const tight: MemoryLimits = { ...memoryLimits(), capacityTokens: 30, topics: 2 };
		const state = twoProjects(); // two topics, one per project
		assert.match(errorOf(applyIn("chemistry", state, [{ op: "create_topic", name: "Acids", description: "a" }], "intake", tight).results[0]), /already has 2 topics/);
		const used = totalMemoryTokens(state);
		const filler = "x".repeat((30 - used) * 4);
		const full = applyIn("physics", state, [{ op: "add_entry", topic: "Mechanics", text: filler }], "intake", { ...tight, entryChars: 1000 });
		assert.equal(full.results[0]!.ok, true);
		assert.match(errorOf(apply(full.state, [{ op: "add_entry", topic: "Linear Algebra", text: "more" }], "intake", tight).results[0]), /Memory is full/);
	});

	it("each project's reading views: the Profile, then its own topics", () => {
		const state = twoProjects();
		const physics = renderMemoryIndex(state, "physics");
		assert.ok(physics.startsWith("### Profile\n- Third-year EE undergraduate"));
		assert.ok(physics.includes("- Mechanics — Newton's laws and free-body diagrams (1 entry)"));
		assert.ok(!physics.includes("Linear Algebra"));
		assert.ok(!renderMemoryIndex(state, D).includes("Mechanics"));
		assert.equal(renderMemoryTopic(state, "physics", "Linear Algebra"), null);
		assert.match(readMemory(state, "physics", named(state, "Linear Algebra").id), /^No topic "t_\w+"\. The current memory:\n\n### Profile/);
		assert.ok(!readMemory(state, "physics", "Linear Algebra").includes("Computes eigenvalues"));
		assert.equal(renderMemoryIndex(state, "chemistry"), "### Profile\n- Third-year EE undergraduate\n\n### Topics\n(none yet)");
	});

	it("each project's snapshot carries the Profile and its own index; an empty view carries none", () => {
		const state = twoProjects();
		const physics = buildMemorySnapshot(state, "physics", T1)!;
		assert.ok(physics.text.endsWith(renderMemoryIndex(state, "physics")));
		assert.ok(!physics.text.includes("Linear Algebra"));
		// A project with no topics still gets the Profile.
		assert.ok(buildMemorySnapshot(state, "chemistry", T1)!.text.endsWith("### Topics\n(none yet)"));
		// Nothing in the Profile and nothing in the project: no snapshot, even though another project has entries.
		const noProfile = apply(state, [{ op: "delete_entry", entry: state.topics[0]!.entries[0]!.id }]).state;
		assert.equal(isMemoryEmpty(noProfile), false);
		assert.equal(isProjectMemoryEmpty(noProfile, "chemistry"), true);
		assert.equal(buildMemorySnapshot(noProfile, "chemistry", T1), null);
		assert.ok(buildMemorySnapshot(noProfile, "physics", T1));
	});

	it("the overview lists the project's view and measures the whole memory", () => {
		const state = twoProjects();
		const overview = memoryOverview(state, "physics", memoryLimits());
		assert.deepEqual(overview.topics.map((t) => [t.name, t.entryCount]), [["Profile", 1], ["Mechanics", 1]]);
		assert.equal(overview.entryCount, 2);
		assert.equal(overview.tokens, totalMemoryTokens(state));
		assert.ok(overview.tokens > overview.topics.reduce((sum, t) => sum + t.tokens, 0), "Linear Algebra counts toward the size");
	});

	it("a project's topics can be counted and removed together; the Profile, other projects and watermarks stay", () => {
		const base = twoProjects();
		const state: MemoryState = {
			...applyIn("physics", base, [{ op: "create_topic", name: "Optics", description: "o" }]).state,
			sessions: { chat_1: { lastMessageId: "m9", at: T0 } },
		};
		assert.equal(projectTopicCount(state, "physics"), 2);
		assert.equal(projectTopicCount(state, D), 1);
		assert.equal(projectTopicCount(state, "chemistry"), 0);
		const without = withoutProjectTopics(state, "physics");
		assert.deepEqual(without.topics.map((t) => t.name), ["Profile", "Linear Algebra"]);
		assert.equal(without.topics[0]!.entries.length, 1);
		assert.deepEqual(without.sessions, state.sessions);
		assert.equal(without.createdAt, state.createdAt);
		assert.deepEqual(withoutProjectTopics(state, D).topics.map((t) => t.name), ["Profile", "Mechanics", "Optics"]);
		assert.doesNotThrow(() => parseMemory(without));
	});
});
