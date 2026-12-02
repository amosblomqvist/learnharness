/**
 * The client's project plumbing, pure parts: the fetch helper that puts a
 * project on every request, the auto-switch rules, the move request, the
 * folder-filter key and the new-session body.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { projectBody, projectFetch, projectUrl } from "../components/project-fetch.ts";
import { chatIdOfPath, pathAfterSwitch, projectAfterMove, projectToAdopt, turnStartNeedsRefresh } from "../components/project-navigation.ts";
import { moveSessionToProject, moveTargets } from "../components/move-session.ts";
import { cameraStorageKey } from "../components/graph-camera.ts";
import { folderFilterStorageKey } from "../components/graph-folder-filter.tsx";
import { SessionStarter } from "../components/start-session.ts";
import { startDraftSession } from "../components/new-session.tsx";
import { parseProjectsSnapshot, projectContextValue } from "../components/project-context.tsx";

interface Sent { url: string; init: RequestInit }
function recorder(response: () => Response = () => Response.json({})) {
	const sent: Sent[] = [];
	const fetchLike = (async (url: unknown, init?: RequestInit) => { sent.push({ url: String(url), init: init ?? {} }); return response(); }) as typeof fetch;
	return { sent, fetchLike };
}

describe("projectUrl / projectBody", () => {
	it("adds projectId to a bare path, a query and a hash", () => {
		assert.equal(projectUrl("/api/graph", "p-1"), "/api/graph?projectId=p-1");
		assert.equal(projectUrl("/api/graph/sources/folders/f1?mode=preserve-graph", "p-1"), "/api/graph/sources/folders/f1?mode=preserve-graph&projectId=p-1");
		assert.equal(projectUrl("/api/graph?x=1#top", "p-1"), "/api/graph?x=1&projectId=p-1#top");
	});
	it("replaces a projectId already there rather than sending two", () => {
		assert.equal(projectUrl("/api/graph?projectId=old", "new"), "/api/graph?projectId=new");
	});
	it("sets the body field over any earlier one", () => {
		assert.deepEqual(projectBody({ action: "create-folder", projectId: "old" }, "new"), { action: "create-folder", projectId: "new" });
	});
});

describe("projectFetch", () => {
	it("puts the project on the query by default, for every method", async () => {
		const { sent, fetchLike } = recorder();
		await projectFetch("p-1", "/api/chats", { cache: "no-store" }, fetchLike);
		await projectFetch("p-1", "/api/graph/positions", { method: "PUT", body: JSON.stringify({ a: 1 }) }, fetchLike);
		await projectFetch("p-1", "/api/graph/nodes/n1", { method: "DELETE" }, fetchLike);
		assert.deepEqual(sent.map((s) => s.url), ["/api/chats?projectId=p-1", "/api/graph/positions?projectId=p-1", "/api/graph/nodes/n1?projectId=p-1"]);
		assert.equal(sent[1]!.init.body, JSON.stringify({ a: 1 }), "the body is untouched");
	});
	it("places the project in a JSON body when asked", async () => {
		const { sent, fetchLike } = recorder();
		await projectFetch("p-1", "/api/graph/sources", { method: "POST", where: "body", body: JSON.stringify({ action: "create-folder", name: "A" }) }, fetchLike);
		assert.equal(sent[0]!.url, "/api/graph/sources");
		assert.deepEqual(JSON.parse(String(sent[0]!.init.body)), { action: "create-folder", name: "A", projectId: "p-1" });
		assert.equal(new Headers(sent[0]!.init.headers).get("Content-Type"), "application/json");
	});
	it("places the project in a form body without touching the original", async () => {
		const { sent, fetchLike } = recorder();
		const form = new FormData();
		form.append("paths", "a.md");
		await projectFetch("p-1", "/api/graph/import", { method: "POST", where: "body", body: form }, fetchLike);
		const sentForm = sent[0]!.init.body as FormData;
		assert.equal(sentForm.get("projectId"), "p-1");
		assert.equal(sentForm.get("paths"), "a.md");
		assert.equal(form.has("projectId"), false);
	});
	it("refuses a body it cannot place the project in instead of sending it without", async () => {
		const { sent, fetchLike } = recorder();
		await assert.rejects(projectFetch("p-1", "/x", { method: "POST", where: "body", body: "not json" }, fetchLike));
		await assert.rejects(projectFetch("p-1", "/x", { method: "POST", where: "body", body: "[1]" }, fetchLike));
		await assert.rejects(projectFetch("p-1", "/x", { method: "POST", where: "body", body: new Blob(["x"]) }, fetchLike));
		assert.equal(sent.length, 0);
	});
});

describe("auto-switch rules", () => {
	it("reads the session id off a /chat/<id> path only", () => {
		assert.equal(chatIdOfPath("/chat/abc_1"), "abc_1");
		assert.equal(chatIdOfPath("/chat/abc_1/"), "abc_1");
		assert.equal(chatIdOfPath("/chat/new"), null);
		assert.equal(chatIdOfPath("/"), null);
		assert.equal(chatIdOfPath("/settings"), null);
		assert.equal(chatIdOfPath("/chat/a/b"), null);
	});
	it("opening a session adopts its project unless it already is current", () => {
		assert.equal(projectToAdopt("physics", "default"), "physics");
		assert.equal(projectToAdopt("physics", "physics"), null);
	});
	it("a manual switch goes home only from an open session", () => {
		assert.equal(pathAfterSwitch("/chat/abc"), "/");
		assert.equal(pathAfterSwitch("/chat/new"), null, "the draft has no project yet");
		assert.equal(pathAfterSwitch("/"), null);
		assert.equal(pathAfterSwitch("/settings"), null);
	});
	it("moving the open session makes its target project current; any other session moves without a switch (F2)", () => {
		assert.equal(projectAfterMove("/chat/abc", "abc", "physics", "default"), "physics");
		assert.equal(projectAfterMove("/chat/abc/", "abc", "physics", "default"), "physics");
		assert.equal(projectAfterMove("/chat/abc", "other", "physics", "default"), null, "another session: today's behaviour");
		assert.equal(projectAfterMove("/", "abc", "physics", "default"), null, "no session open");
		assert.equal(projectAfterMove("/chat/new", "new", "physics", "default"), null, "the draft is no session");
		assert.equal(projectAfterMove("/chat/abc", "abc", "default", "default"), null, "already there");
	});
	it("a turn start in an unlisted session asks for a refetch once, never forever", () => {
		const asked = new Set<string>();
		const list = [{ id: "a" }];
		assert.equal(turnStartNeedsRefresh("a", list, asked), false, "listed: patch in place");
		assert.equal(turnStartNeedsRefresh("other-project", list, asked), true, "first start: maybe brand new");
		assert.equal(turnStartNeedsRefresh("other-project", list, asked), false, "still unlisted: another project's");
		assert.equal(turnStartNeedsRefresh("other-project", list, asked), false);
		assert.equal(turnStartNeedsRefresh("b", null, asked), true, "the list has not loaded yet");
		asked.clear();
		assert.equal(turnStartNeedsRefresh("other-project", list, asked), true, "a project switch starts over");
	});
});

describe("move to project", () => {
	it("lists every project but the session's own", () => {
		const projects = [{ id: "default" }, { id: "p-1" }, { id: "p-2" }];
		assert.deepEqual(moveTargets(projects, "p-1").map((p) => p.id), ["default", "p-2"]);
		assert.deepEqual(moveTargets([{ id: "default" }], "default"), []);
	});
	it("posts the target and reports the revision", async () => {
		const { sent, fetchLike } = recorder(() => Response.json({ ok: true, moved: true, graphRevision: 7 }));
		const outcome = await moveSessionToProject("chat 1", "p-1", fetchLike);
		assert.deepEqual(outcome, { ok: true, moved: true, graphRevision: 7 });
		assert.equal(sent[0]!.url, "/api/chats/chat%201/move");
		assert.equal(sent[0]!.init.method, "POST");
		assert.deepEqual(JSON.parse(String(sent[0]!.init.body)), { projectId: "p-1" });
	});
	it("shows the server's message for a refusal (409 running, 503 winding down)", async () => {
		const busy = await moveSessionToProject("c", "p", (async () => Response.json({ error: "A turn is running", code: "turn_in_flight" }, { status: 409 })) as typeof fetch);
		assert.deepEqual(busy, { ok: false, error: "A turn is running", status: 409 });
		const message = "The session's memory update is still winding down — try again in a moment";
		const winding = await moveSessionToProject("c", "p", (async () => Response.json({ error: message, code: "memory_update_winding_down" }, { status: 503 })) as typeof fetch);
		assert.deepEqual(winding, { ok: false, error: message, status: 503 });
	});
	it("falls back to a generic line without a server message, and on network failure", async () => {
		const bare = await moveSessionToProject("c", "p", (async () => new Response("boom", { status: 500 })) as typeof fetch);
		assert.deepEqual(bare, { ok: false, error: "Could not move the session (500).", status: 500 });
		const down = await moveSessionToProject("c", "p", (async () => { throw new Error("offline"); }) as typeof fetch);
		assert.equal(down.ok, false);
	});
	it("a move into the session's own project is not a move", async () => {
		const { fetchLike } = recorder(() => Response.json({ ok: true, moved: false, graphRevision: 1 }));
		assert.deepEqual(await moveSessionToProject("c", "p", fetchLike), { ok: true, moved: false, graphRevision: 1 });
	});
});

describe("per-project client state", () => {
	it("keeps the pre-project folder-filter key for the default project and keys the rest", () => {
		assert.equal(folderFilterStorageKey("default"), "lh.graph.folder-filter.v1");
		assert.equal(folderFilterStorageKey("p-1"), "lh.graph.folder-filter.v1.p-1");
	});
	it("keeps the pre-project graph camera key for the default project and keys the rest (F4)", () => {
		assert.equal(cameraStorageKey("default"), "lh.graph.camera.v1");
		assert.equal(cameraStorageKey("p-1"), "lh.graph.camera.v1.p-1");
		assert.notEqual(cameraStorageKey("p-1"), cameraStorageKey("p-2"));
	});
	it("a new session names its project, and the project is part of the start's identity", async () => {
		const created: unknown[] = [];
		let n = 0;
		const fetchLike = (async (_url: unknown, init?: RequestInit) => { created.push(JSON.parse(String(init?.body))); return Response.json({ id: `chat${++n}` }); }) as typeof fetch;
		const store = new Map<string, string>();
		const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } };
		const g = globalThis as Record<string, unknown>;
		const saved = { window: g.window, sessionStorage: g.sessionStorage, localStorage: g.localStorage };
		g.window = { sessionStorage: storage, localStorage: storage };
		g.sessionStorage = storage;
		g.localStorage = storage;
		try {
			const starter = new SessionStarter();
			await startDraftSession("hello", fetchLike, undefined, undefined, starter, "slots", "p-1");
			assert.deepEqual(created[0], { title: "hello", projectId: "p-1" });
			// the same text under another project is a different start, not the old session
			await startDraftSession("hello", fetchLike, undefined, undefined, starter, "slots", "p-2");
			assert.equal(created.length, 2);
			assert.deepEqual(created[1], { title: "hello", projectId: "p-2" });
			// practice and intake carry it too
			await startDraftSession("p", fetchLike, "practice", [], new SessionStarter(), "s", "p-1");
			await startDraftSession("i", fetchLike, "intake", undefined, new SessionStarter(), "s", "p-1");
			assert.equal((created[2] as { projectId?: string }).projectId, "p-1");
			assert.equal((created[3] as { projectId?: string }).projectId, "p-1");
		} finally {
			for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete g[key]; else g[key] = value; }
		}
	});
});

describe("registry snapshot", () => {
	it("parses GET /api/projects", () => {
		const snapshot = parseProjectsSnapshot({ current: "p-1", projects: [{ id: "default", name: "Default", instructions: "", sessionCount: 2, createdAt: "x" }, { id: "p-1", name: "Physics", instructions: "Be brief", sessionCount: 0 }] });
		assert.deepEqual(snapshot, { current: "p-1", projects: [{ id: "default", name: "Default", instructions: "", sessionCount: 2 }, { id: "p-1", name: "Physics", instructions: "Be brief", sessionCount: 0 }] });
	});
	it("falls back to the first project when current names none, and refuses malformed bodies", () => {
		assert.equal(parseProjectsSnapshot({ current: "gone", projects: [{ id: "default", name: "Default" }] })?.current, "default");
		assert.equal(parseProjectsSnapshot({ current: "x", projects: [] }), null);
		assert.equal(parseProjectsSnapshot({ current: "x", projects: [{ id: 1 }] }), null);
		assert.equal(parseProjectsSnapshot(null), null);
		assert.equal(parseProjectsSnapshot({ projects: [] }), null);
	});
	it("resolves the current project's record", () => {
		const value = projectContextValue({ current: "p-1", projects: [{ id: "default", name: "Default", instructions: "", sessionCount: 0 }, { id: "p-1", name: "Physics", instructions: "", sessionCount: 0 }] }, { switchProject: async () => {}, refresh: async () => {} });
		assert.equal(value.currentProject.name, "Physics");
	});
});
