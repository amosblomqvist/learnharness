/**
 * Projects — the registry (data/projects.json), the /api/projects routes,
 * deleting a project, and how every project-scoped route resolves which
 * project a request means (explicit id, else the current project, unknown
 * = 404). Runs under an isolated LH_DATA_DIR.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "lh-projects-"));
process.env.LH_DATA_DIR = TMP;
process.env.LH_AUTH_FILE = path.join(TMP, "auth.json");

const { PROJECTS_FILE, PROJECTS_DIR, graphPaths } = await import("../config.ts");
const { projectStore } = await import("../src/store/projects.ts");
const { parseProjects, mintProjectId, emptyProjects } = await import("../src/core/projects.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { memoryStore } = await import("../src/store/memory.ts");
const { applyMemoryOps, emptyMemory, memoryLimits, projectTopicCount } = await import("../src/core/memory.ts");
const { subscribe } = await import("../src/core/events.ts");
const { graphStoreFor } = await import("../src/server/stores.ts");
const { currentProjectId, resolveProjectId } = await import("../src/server/projects.ts");
const projectsRoute = await import("../app/api/projects/route.ts");
const projectRoute = await import("../app/api/projects/[id]/route.ts");
const currentRoute = await import("../app/api/projects/current/route.ts");
const chatsRoute = await import("../app/api/chats/route.ts");
const graphRoute = await import("../app/api/graph/route.ts");
const costsRoute = await import("../app/api/graph/costs/route.ts");
const sourcesRoute = await import("../app/api/graph/sources/route.ts");

after(() => fs.rmSync(TMP, { recursive: true, force: true }));
beforeEach(() => {
	for (const name of fs.readdirSync(TMP)) fs.rmSync(path.join(TMP, name), { recursive: true, force: true });
	fs.writeFileSync(process.env.LH_AUTH_FILE!, "{}\n");
});

const NOW = "2026-12-01T00:00:00.000Z";
const json = (method: string, body: unknown) => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const params = (id: string) => ({ params: Promise.resolve({ id }) });

async function create(name: string, instructions?: string): Promise<{ id: string; name: string; instructions: string }> {
	const res = await projectsRoute.POST(new Request("http://localhost/api/projects", json("POST", { name, ...(instructions !== undefined ? { instructions } : {}) })));
	assert.equal(res.status, 201);
	return ((await res.json()) as { project: { id: string; name: string; instructions: string } }).project;
}

async function list(): Promise<{ current: string; projects: { id: string; name: string; sessionCount: number }[] }> {
	return (await projectsRoute.GET()).json();
}

describe("the registry store", () => {
	it("no file reads as the default project alone, named Default", () => {
		assert.equal(fs.existsSync(PROJECTS_FILE), false);
		const state = projectStore.read();
		assert.equal(state.current, "default");
		assert.deepEqual(state.projects.map((p) => [p.id, p.name, p.instructions]), [["default", "Default", ""]]);
		assert.equal(fs.existsSync(PROJECTS_FILE), false, "reading never writes");
	});

	it("a write round-trips, lists the default project first and announces projects-changed", () => {
		const events: string[] = [];
		const off = subscribe((event) => events.push(event.type));
		try {
			const other = { id: "p-aaaaaaaaaaaa", name: "Analog", instructions: "", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
			projectStore.write({ version: 1, current: other.id, projects: [other] });
			const state = projectStore.read();
			assert.deepEqual(state.projects.map((p) => p.id), ["default", "p-aaaaaaaaaaaa"]);
			assert.equal(state.current, "p-aaaaaaaaaaaa");
			assert.deepEqual(JSON.parse(fs.readFileSync(PROJECTS_FILE, "utf8")).projects.map((p: { id: string }) => p.id), ["default", "p-aaaaaaaaaaaa"]);
			assert.deepEqual(events, ["projects-changed"]);
		} finally { off(); }
	});

	it("a newer or malformed file throws instead of being overwritten; unknown fields survive", () => {
		fs.writeFileSync(PROJECTS_FILE, JSON.stringify({ version: 2, current: "default", projects: [] }));
		assert.throws(() => projectStore.read(), /older than its data/);
		for (const bad of [
			{ version: 1, current: "default", projects: [{ id: "../escape", name: "x", instructions: "", createdAt: "", updatedAt: "" }] },
			{ version: 1, current: "default", projects: [{ id: "p-aaaaaaaaaaaa", name: 3, instructions: "", createdAt: "", updatedAt: "" }] },
			{ version: 1, current: 7, projects: [] },
			{ current: "default", projects: [] },
		]) {
			fs.writeFileSync(PROJECTS_FILE, JSON.stringify(bad));
			assert.throws(() => projectStore.read());
		}
		const dup = { id: "p-aaaaaaaaaaaa", name: "A", instructions: "", createdAt: "", updatedAt: "" };
		assert.throws(() => parseProjects({ version: 1, current: "default", projects: [dup, dup] }), /twice/);
		const kept = parseProjects({ version: 1, current: "default", later: true, projects: [{ ...dup, color: "red" }] }) as unknown as { later: boolean; projects: { color?: string }[] };
		assert.equal(kept.later, true);
		assert.equal(kept.projects[1]!.color, "red");
	});

	it("minted ids are valid directory-safe project ids, never one in use", () => {
		const randoms = ["0123456789abcdef0123456789abcdef", "0123456789abcdef0123456789abcdef", "fedcba9876543210fedcba9876543210"];
		const state = { ...emptyProjects(), projects: [...emptyProjects().projects, { id: "p-0123456789ab", name: "x", instructions: "", createdAt: "", updatedAt: "" }] };
		assert.equal(mintProjectId(state, () => randoms.shift()!), "p-fedcba987654");
	});
});

describe("/api/projects", () => {
	it("create, rename (the default project too), edit instructions, switch current, list with session counts", async () => {
		const analog = await create("  Analog electronics ", "Tong Shibai, 5th edition\n");
		assert.match(analog.id, /^p-[0-9a-f]{12}$/);
		assert.equal(analog.name, "Analog electronics");
		assert.equal(analog.instructions, "Tong Shibai, 5th edition\n");
		assert.equal((await list()).current, "default", "a new project does not become current");

		const renamed = await projectRoute.PATCH(new Request("http://localhost", json("PATCH", { name: "Everything else" })), params("default"));
		assert.equal(renamed.status, 200);
		assert.equal(((await renamed.json()) as { project: { name: string } }).project.name, "Everything else");
		const edited = await projectRoute.PATCH(new Request("http://localhost", json("PATCH", { instructions: "Exam level" })), params(analog.id));
		assert.equal(((await edited.json()) as { project: { instructions: string; name: string } }).project.instructions, "Exam level");

		chatStore.createChat("one", undefined, analog.id);
		chatStore.createChat("two", "practice", analog.id);
		chatStore.createChat("legacy"); // no projectId: the default project's

		const switched = await currentRoute.PUT(new Request("http://localhost", json("PUT", { projectId: analog.id })));
		assert.deepEqual(await switched.json(), { current: analog.id });
		const listed = await list();
		assert.equal(listed.current, analog.id);
		assert.deepEqual(listed.projects.map((p) => [p.id, p.name, p.sessionCount]), [["default", "Everything else", 1], [analog.id, "Analog electronics", 2]]);
	});

	it("refuses bad bodies and unknown projects", async () => {
		assert.equal((await projectsRoute.POST(new Request("http://localhost", json("POST", { name: "  " })))).status, 400);
		assert.equal((await projectsRoute.POST(new Request("http://localhost", json("POST", { name: "x", instructions: 3 })))).status, 400);
		assert.equal((await projectsRoute.POST(new Request("http://localhost", { method: "POST", body: "{" }))).status, 400);
		assert.equal((await projectRoute.PATCH(new Request("http://localhost", json("PATCH", { name: "x" })), params("p-000000000000"))).status, 404);
		assert.equal((await projectRoute.PATCH(new Request("http://localhost", json("PATCH", {})), params("default"))).status, 400);
		assert.equal((await currentRoute.PUT(new Request("http://localhost", json("PUT", { projectId: "p-000000000000" })))).status, 404);
		assert.equal((await currentRoute.PUT(new Request("http://localhost", json("PUT", { projectId: "../../etc" })))).status, 404);
		assert.equal((await projectRoute.GET(new Request("http://localhost"), params("../x"))).status, 404);
	});

	it("a current project that no longer exists falls back to the default one", () => {
		projectStore.write({ version: 1, current: "p-gonegonegone", projects: [] });
		assert.equal(currentProjectId(), "default");
	});
});

describe("requests name their project; absent means the current one", () => {
	it("resolveProjectId: absent → current, known → itself, anything else → 404", async () => {
		const p = await create("Physics");
		await currentRoute.PUT(new Request("http://localhost", json("PUT", { projectId: p.id })));
		assert.deepEqual(resolveProjectId(undefined), { ok: true, projectId: p.id });
		assert.deepEqual(resolveProjectId(null), { ok: true, projectId: p.id });
		assert.deepEqual(resolveProjectId("default"), { ok: true, projectId: "default" });
		for (const bad of ["", "p-unknownunkn", "../graph", 7, {}]) assert.equal(resolveProjectId(bad).ok, false);
	});

	it("POST /api/chats stamps the project explicitly (the current one by default) and freezes non-empty instructions", async () => {
		const smoke = await chatsRoute.POST(new Request("http://localhost/api/chats", json("POST", { title: "Smoke" })));
		assert.equal(smoke.status, 200, "a caller that names no project still works");
		const legacyStyle = chatStore.getChat(((await smoke.json()) as { id: string }).id)!;
		assert.equal(legacyStyle.projectId, "default", "new sessions always carry their project");
		assert.equal(legacyStyle.projectInstructions, undefined, "no instructions, no snapshot");

		const p = await create("Analog", "Exam level, Tong Shibai");
		await currentRoute.PUT(new Request("http://localhost", json("PUT", { projectId: p.id })));
		for (const kind of [undefined, "practice", "intake"]) {
			const res = await chatsRoute.POST(new Request("http://localhost/api/chats", json("POST", { title: "In project", ...(kind ? { kind } : {}) })));
			const record = chatStore.getChat(((await res.json()) as { id: string }).id)!;
			assert.equal(record.projectId, p.id, "absent projectId → the current project");
			assert.equal(record.projectInstructions?.text, "Exam level, Tong Shibai", `${kind ?? "teach"} sessions freeze the instructions`);
		}
		const explicit = await chatsRoute.POST(new Request("http://localhost/api/chats", json("POST", { title: "Back home", projectId: "default" })));
		assert.equal(chatStore.getChat(((await explicit.json()) as { id: string }).id)!.projectId, "default");
		assert.equal((await chatsRoute.POST(new Request("http://localhost/api/chats", json("POST", { title: "x", projectId: "p-nopenopenope" })))).status, 404);

		// Later edits reach only new sessions.
		await projectRoute.PATCH(new Request("http://localhost", json("PATCH", { instructions: "" })), params(p.id));
		const after = await chatsRoute.POST(new Request("http://localhost/api/chats", json("POST", { title: "After edit" })));
		assert.equal(chatStore.getChat(((await after.json()) as { id: string }).id)!.projectInstructions, undefined);
		assert.equal(chatStore.listChats().filter((c) => c.projectId === p.id && c.title === "In project").length, 3);
	});

	it("GET /api/chats lists one project's sessions and strips the frozen instructions", async () => {
		const p = await create("Analog", "Exam level");
		chatStore.createChat("legacy");
		const res = await chatsRoute.POST(new Request("http://localhost/api/chats", json("POST", { title: "Analog one", projectId: p.id })));
		const id = ((await res.json()) as { id: string }).id;
		const inDefault = (await (await chatsRoute.GET(new Request("http://localhost/api/chats"))).json()) as { chats: { title: string; projectId: string }[] };
		assert.deepEqual(inDefault.chats.map((c) => [c.title, c.projectId]), [["legacy", "default"]]);
		const inAnalog = (await (await chatsRoute.GET(new Request(`http://localhost/api/chats?projectId=${p.id}`))).json()) as { chats: Record<string, unknown>[] };
		assert.deepEqual(inAnalog.chats.map((c) => c.id), [id]);
		assert.equal("projectInstructions" in inAnalog.chats[0]!, false);
		assert.equal((await chatsRoute.GET(new Request("http://localhost/api/chats?projectId=p-nopenopenope"))).status, 404);
	});

	it("graph routes read the named project's graph, the current one by default, and 404 an unknown one", async () => {
		const p = await create("Physics");
		const node = (id: string) => ({ id, name: id, statement: `${id} holds.`, aliases: [], createdAt: "2026-01-01T00:00:00.000Z", provenance: [{ chatId: "src_x", messageId: "m" }] });
		graphStoreFor("default").appendNode(node("n_home"));
		graphStoreFor(p.id).appendNode(node("n_physics"));
		const ids = async (url: string) => ((await (await graphRoute.GET(new Request(url))).json()) as { nodes: { id: string }[] }).nodes.map((n) => n.id);
		assert.deepEqual(await ids("http://localhost/api/graph"), ["n_home"], "no project named: the current (default) one");
		assert.deepEqual(await ids(`http://localhost/api/graph?projectId=${p.id}`), ["n_physics"]);
		await currentRoute.PUT(new Request("http://localhost", json("PUT", { projectId: p.id })));
		assert.deepEqual(await ids("http://localhost/api/graph"), ["n_physics"], "follows the current project");
		assert.equal((await graphRoute.GET(new Request("http://localhost/api/graph?projectId=p-nopenopenope"))).status, 404);
		assert.equal((await costsRoute.GET(new Request("http://localhost/api/graph/costs?projectId=../x"))).status, 404);
		assert.equal((await costsRoute.GET(new Request("http://localhost/api/graph/costs"))).status, 200);
		assert.ok(fs.existsSync(graphPaths(p.id).ledgers.nodes), "the project's graph lives in its own directory");
		assert.equal(graphPaths(p.id).dir, path.join(PROJECTS_DIR, p.id, "graph"));
		assert.equal(graphPaths("default").dir, path.join(TMP, "graph"), "the default project keeps data/graph");
	});

	it("the sources directory is per project: sessions, imports and folders", async () => {
		const p = await create("Physics");
		chatStore.createChat("home session");
		const res = await chatsRoute.POST(new Request("http://localhost/api/chats", json("POST", { title: "physics session", projectId: p.id })));
		const physicsChat = ((await res.json()) as { id: string }).id;
		const created = await sourcesRoute.POST(new Request("http://localhost/api/graph/sources", json("POST", { action: "create-folder", name: "Week 1", parentId: null, projectId: p.id })));
		assert.equal(created.status, 200);
		const physics = (await (await sourcesRoute.GET(new Request(`http://localhost/api/graph/sources?projectId=${p.id}`))).json()) as { sources: { id: string }[]; organization: { folders: { name: string }[] } };
		assert.deepEqual(physics.sources.map((s) => s.id), [physicsChat]);
		assert.deepEqual(physics.organization.folders.map((f) => f.name), ["Week 1"]);
		const home = (await (await sourcesRoute.GET(new Request("http://localhost/api/graph/sources"))).json()) as { sources: { label: string }[]; organization: { folders: unknown[] } };
		assert.deepEqual(home.sources.map((s) => s.label), ["home session"]);
		assert.deepEqual(home.organization.folders, []);
	});
});

describe("deleting a project", () => {
	it("refuses the default project, a project with sessions, and one with a running import", async () => {
		const del = (id: string) => projectRoute.DELETE(new Request("http://localhost", { method: "DELETE" }), params(id));
		const refusedDefault = await del("default");
		assert.equal(refusedDefault.status, 400);
		assert.equal(((await refusedDefault.json()) as { code: string }).code, "default_project");
		assert.equal((await del("p-nopenopenope")).status, 404);

		const busy = await create("Busy");
		chatStore.createChat("still here", undefined, busy.id);
		const refused = await del(busy.id);
		assert.equal(refused.status, 409);
		const body = (await refused.json()) as { code: string; error: string };
		assert.equal(body.code, "project_has_sessions");
		assert.match(body.error, /Move them to another project or delete them first/);
		const preview = (await (await projectRoute.GET(new Request("http://localhost"), params(busy.id))).json()) as { sessionCount: number };
		assert.equal(preview.sessionCount, 1);

		const importing = await create("Importing");
		const g = globalThis as { __lhExtractionRuns?: unknown };
		const saved = g.__lhExtractionRuns;
		try {
			g.__lhExtractionRuns = { running: new Map(), inFlight: new Set([`${importing.id}/src_abc`]), lastStartedAt: 0 };
			const blocked = await del(importing.id);
			assert.equal(blocked.status, 409);
			assert.equal(((await blocked.json()) as { code: string }).code, "extraction_running");
			// Another project's run does not block it.
			g.__lhExtractionRuns = { running: new Map([["default/src_abc", { chatId: "src_abc", projectId: "default", kind: "notes", phase: "extracting", startedAt: 1, usage: {}, controller: new AbortController() }]]), inFlight: new Set(["default/src_abc"]), lastStartedAt: 0 };
			assert.equal((await del(importing.id)).status, 200);
		} finally { g.__lhExtractionRuns = saved; }
	});

	it("removes an empty project's graph directory file by file and its registry entry; current falls back", async () => {
		const p = await create("Doomed");
		await currentRoute.PUT(new Request("http://localhost", json("PUT", { projectId: p.id })));
		const store = graphStoreFor(p.id);
		store.upsertSource({ id: "src_a", filePath: "a.md", importedAt: "2026-01-01T00:00:00.000Z" });
		store.upsertSource({ id: "src_b", filePath: "b.md", importedAt: "2026-01-01T00:00:00.000Z" });
		store.appendNode({ id: "n_a", name: "A", statement: "A.", aliases: [], createdAt: "2026-01-01T00:00:00.000Z", provenance: [{ chatId: "src_a", messageId: "m" }] });
		memoryStore.write(applyMemoryOps(emptyMemory(NOW), [
			{ op: "create_topic", name: "Doomed topic", description: "d" },
			{ op: "add_entry", topic: "Doomed topic", text: "a fact" },
		], { actor: "intake", projectId: p.id, limits: memoryLimits(), now: NOW }).state);
		const dir = graphPaths(p.id).dir;
		fs.writeFileSync(path.join(dir, "nodes.jsonl.tmp-leftover"), "crash leftover");
		fs.writeFileSync(path.join(dir, "笔记-残留.txt"), "a non-ASCII name");
		fs.mkdirSync(path.join(dir, "nested"));
		fs.writeFileSync(path.join(dir, "nested", "x.json"), "{}");

		const preview = (await (await projectRoute.GET(new Request("http://localhost"), params(p.id))).json()) as Record<string, unknown>;
		assert.deepEqual({ ...preview, project: undefined }, { project: undefined, sessionCount: 0, importedNotes: 2, memoryTopics: 1 });

		const res = await projectRoute.DELETE(new Request("http://localhost", { method: "DELETE" }), params(p.id));
		assert.equal(res.status, 200);
		assert.deepEqual(await res.json(), { ok: true, removed: { importedNotes: 2, memoryTopics: 1 } });
		assert.equal(projectTopicCount(memoryStore.read(), p.id), 0, "its memory topics went with it");
		assert.equal(fs.existsSync(path.join(PROJECTS_DIR, p.id)), false, "the whole project directory is gone");
		const listed = await list();
		assert.deepEqual(listed.projects.map((x) => x.id), ["default"]);
		assert.equal(listed.current, "default");
		assert.equal((await projectRoute.DELETE(new Request("http://localhost", { method: "DELETE" }), params(p.id))).status, 404);
	});

	it("a project that never wrote a graph deletes cleanly", async () => {
		const p = await create("Empty");
		const res = await projectRoute.DELETE(new Request("http://localhost", { method: "DELETE" }), params(p.id));
		assert.deepEqual(await res.json(), { ok: true, removed: { importedNotes: 0, memoryTopics: 0 } });
	});
});
