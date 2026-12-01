import assert from "node:assert/strict";
import { it } from "node:test";
import {
	applyCourseAction, courseClosure, emptyCourseState, includesWouldCycle, parseCourseAction, parseCourseState,
	projectCourseGraph, projectUnassignedGraph, resolveCourseScope, sourceInFilter,
} from "../src/core/courses.ts";
import type { CourseState } from "../src/core/contracts/courses.ts";
import type { GraphChain, GraphNode } from "../src/core/contracts/graph.ts";

let n = 0;
const fresh = () => ({ id: `crs_${++n}`, at: "2026-11-20T00:00:00Z" });
function build(): CourseState {
	let s = emptyCourseState();
	s = applyCourseAction(s, { action: "create", name: "CV" }, { id: "cv", at: "t" });
	s = applyCourseAction(s, { action: "create", name: "DL" }, { id: "dl", at: "t" });
	s = applyCourseAction(s, { action: "create", name: "Robotics", includes: ["cv"] }, { id: "rob", at: "t" });
	s = applyCourseAction(s, { action: "create", name: "VLA", includes: ["rob", "dl"] }, { id: "vla", at: "t" });
	for (const [src, c] of [["c_cv", "cv"], ["c_dl", "dl"], ["c_rob", "rob"], ["c_vla", "vla"]] as const) s = applyCourseAction(s, { action: "assign", sourceId: src, courseId: c }, fresh());
	return s;
}
const node = (id: string, ...chats: string[]): GraphNode => ({ id, name: id, statement: id, aliases: [], createdAt: "t", provenance: chats.map((chatId) => ({ chatId, messageId: "m" })) } as GraphNode);
const chain = (id: string, premises: string[], conclusion: string, ...chats: string[]): GraphChain => ({ id, premises, conclusion, createdAt: "t", provenance: chats.map((chatId) => ({ chatId, messageId: "m" })) });

it("includes resolve transitively and reject cycles", () => {
	const s = build();
	assert.deepEqual(courseClosure(s, "vla"), ["vla", "rob", "dl", "cv"]);
	assert.equal(includesWouldCycle(s, "cv", ["vla"]), true);
	assert.equal(includesWouldCycle(s, "cv", ["cv"]), true);
	assert.equal(includesWouldCycle(s, "dl", ["cv"]), false);
	assert.throws(() => applyCourseAction(s, { action: "set-includes", id: "cv", includes: ["vla"] }, fresh()), /cannot include itself/);
});

it("scope covers own + included sources; projection marks inherited", () => {
	const s = build();
	const scope = resolveCourseScope(s, "vla")!;
	assert.deepEqual([...scope.ownSources], ["c_vla"]);
	assert.deepEqual([...scope.sources].sort(), ["c_cv", "c_dl", "c_rob", "c_vla"]);
	const graph = {
		nodes: [node("a", "c_vla"), node("b", "c_cv"), node("shared", "c_cv", "c_vla"), node("x", "free")],
		chains: [chain("k1", ["b"], "a", "c_vla"), chain("k2", ["x"], "a", "c_vla"), chain("k3", ["b"], "shared", "c_cv")],
	};
	const g = projectCourseGraph(graph, scope);
	assert.deepEqual(g.nodes.map((x) => [x.id, x.inherited, x.courses]), [["a", false, ["vla"]], ["b", true, ["cv"]], ["shared", false, ["vla", "cv"]]]);
	assert.deepEqual(g.chains.map((c) => [c.id, c.inherited]), [["k1", false], ["k3", true]], "chains with an out-of-scope member drop");
	assert.deepEqual(projectUnassignedGraph(s, graph).nodes.map((x) => x.id), ["x"]);
	assert.equal(sourceInFilter(s, { kind: "none" }, "free"), true);
	assert.equal(sourceInFilter(s, { kind: "course", courseId: "cv" }, "c_vla"), false);
	assert.equal(sourceInFilter(s, { kind: "all" }, "c_vla"), true);
});

it("delete ungroups members, drops includes, and the state round-trips the parser", () => {
	let s = build();
	s = applyCourseAction(s, { action: "add-folder", id: "cv", path: "/notes/cv" }, { id: "f1", at: "t" });
	s.folderFiles["/notes/cv/w1.md"] = { courseId: "cv", folderId: "f1", sourceId: "src_1", sha256: "ab", extractedAt: "t" };
	assert.equal(resolveCourseScope(s, "vla")!.folders[0]!.courseId, "cv");
	s = applyCourseAction(s, { action: "delete", id: "cv", mode: "ungroup" }, fresh());
	assert.equal(s.membership.c_cv, undefined);
	assert.deepEqual(s.courses.find((c) => c.id === "rob")!.includes, []);
	assert.deepEqual(s.folderFiles, {});
	assert.deepEqual(parseCourseState(JSON.parse(JSON.stringify(s))), s);
	assert.throws(() => parseCourseState({ ...s, membership: { x: "missing" } }), /invalid/);
	assert.throws(() => parseCourseState({ ...s, version: 2 }), /invalid/);
});

it("actions parse strictly", () => {
	assert.deepEqual(parseCourseAction({ action: "create", name: " VLA ", includes: ["a", "a"] }), { action: "create", name: "VLA", includes: ["a"] });
	assert.deepEqual(parseCourseAction({ action: "assign", sourceId: "c1", courseId: null }), { action: "assign", sourceId: "c1", courseId: null });
	assert.throws(() => parseCourseAction({ action: "delete", id: "a", mode: "nuke" }), /mode/);
	assert.throws(() => parseCourseAction({ action: "rename", id: "a", name: " " }), /Name/);
});

it("projections narrow provenance so no out-of-scope session leaks into clusters", () => {
	const s = build();
	const scope = resolveCourseScope(s, "cv")!;
	const graph = { nodes: [node("n1", "c_dl", "c_cv")], chains: [chain("k", ["n1"], "n1", "c_dl", "c_cv")] };
	const g = projectCourseGraph(graph, scope);
	assert.deepEqual(g.nodes[0]!.provenance.map((p) => p.chatId), ["c_cv"]);
	assert.deepEqual(g.chains[0]!.provenance.map((p) => p.chatId), ["c_cv"]);
	const free = projectUnassignedGraph(s, { nodes: [node("n2", "c_cv", "free")], chains: [] });
	assert.deepEqual(free.nodes[0]!.provenance.map((p) => p.chatId), ["free"]);
	assert.throws(() => parseCourseAction({ action: "assign", sourceId: "__proto__", courseId: null }), /Invalid source/);
});

it("include-file clears only an excluded entry; session files union per chat; older files without sessionFiles parse", () => {
	let s = build();
	s.folderFiles["/n/a.md"] = { courseId: "cv", folderId: "f", sourceId: "src_a", sha256: "x", extractedAt: "t", excluded: true };
	s.folderFiles["/n/b.md"] = { courseId: "cv", folderId: "f", sourceId: "src_b", sha256: "y", extractedAt: "t" };
	s = applyCourseAction(s, { action: "include-file", id: "cv", path: "/n/a.md" }, fresh());
	assert.equal(s.folderFiles["/n/a.md"], undefined);
	assert.throws(() => applyCourseAction(s, { action: "include-file", id: "cv", path: "/n/b.md" }, fresh()), /not excluded/);
	s = applyCourseAction(s, parseCourseAction({ action: "attach-session-files", chatId: "c_cv", paths: ["/x/p.pdf", "/x/p.pdf"] }), fresh());
	s = applyCourseAction(s, { action: "attach-session-files", chatId: "c_cv", paths: ["/x/q.md"] }, fresh());
	assert.deepEqual(s.sessionFiles.c_cv, ["/x/p.pdf", "/x/q.md"]);
	const { sessionFiles: _omit, ...legacy } = JSON.parse(JSON.stringify(s));
	assert.deepEqual(parseCourseState(legacy).sessionFiles, {});
	assert.throws(() => parseCourseAction({ action: "attach-session-files", chatId: "c", paths: [] }), /non-empty/);
});

it("the scan's protected-path predicate catches canonical aliases of protected home locations", async () => {
	const fsMod = await import("node:fs");
	const osMod = await import("node:os");
	const pathMod = await import("node:path");
	const { protectedSourceChecker } = await import("../src/agent/tools/fs-shared.ts");
	const base = fsMod.mkdtempSync(pathMod.join(osMod.tmpdir(), "lh-protected-"));
	try {
		const home = pathMod.join(base, "home");
		const keys = pathMod.join(base, "shared", "keys");
		fsMod.mkdirSync(home, { recursive: true });
		fsMod.mkdirSync(keys, { recursive: true });
		fsMod.writeFileSync(pathMod.join(keys, "notes.txt"), "secret");
		fsMod.symlinkSync(keys, pathMod.join(home, ".ssh")); // ~/.ssh -> shared/keys
		const isProtected = protectedSourceChecker(home);
		assert.equal(isProtected(pathMod.join(keys, "notes.txt")), true, "canonical target of ~/.ssh is protected");
		assert.equal(isProtected(pathMod.join(base, "shared")), false);
	} finally {
		fsMod.rmSync(base, { recursive: true, force: true });
	}
});


it("assign rejects reserved source IDs after trimming whitespace", () => {
	for (const sourceId of ["__proto__", "constructor", "prototype"]) {
		assert.throws(() => parseCourseAction({ action: "assign", sourceId: ` ${sourceId} `, courseId: "cv" }), /Invalid source ID/);
	}
});
