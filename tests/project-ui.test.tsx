/**
 * The project UI: the switcher's menu, the New project and Project settings
 * dialogs (validation, disabled states, delete confirmation), and the
 * provider's behaviour — switching saves to the server and the window
 * follows, opening a session of another project adopts its project.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { ProjectMenuBody } from "../components/project-switcher.tsx";
import {
	NewProjectBody, ProjectSettingsBody, newProjectRequest, projectDeleteBlock, projectDeleteConfirmation, projectSettingsRequest,
} from "../components/project-dialogs.tsx";
import { MoveToProjectItems } from "../components/move-to-project-menu.tsx";
import { AdoptSessionProject, ProjectProvider, useProject, type ProjectSummary } from "../components/project-context.tsx";
import { ServerEventsProvider, type NotifySource } from "../components/server-events.tsx";

const DEFAULT: ProjectSummary = { id: "default", name: "Default", instructions: "", sessionCount: 3 };
const PHYSICS: ProjectSummary = { id: "p-physics", name: "Physics", instructions: "Graduate-exam level", sessionCount: 0 };
const noop = () => {};

describe("project menu", () => {
	const html = renderToStaticMarkup(<ProjectMenuBody projects={[DEFAULT, PHYSICS]} current="p-physics" onSelect={noop} onNew={noop} onSettings={noop} />);
	it("lists every project and marks only the current one", () => {
		assert.match(html, /aria-checked="false" data-testid="project-option-default"/);
		assert.match(html, /aria-checked="true" data-testid="project-option-p-physics" data-current="true"/);
		assert.equal((html.match(/data-current="true"/g) ?? []).length, 1);
		assert.match(html, />Physics</);
		assert.match(html, />Default</);
	});
	it("ends with New project and Project settings", () => {
		assert.ok(html.indexOf("project-option-p-physics") < html.indexOf('data-testid="project-new"'));
		assert.ok(html.indexOf('data-testid="project-new"') < html.indexOf('data-testid="project-settings"'));
		assert.match(html, /New project/);
		assert.match(html, /Project settings/);
	});
});

describe("Move to project menu item", () => {
	const render = (over: Partial<React.ComponentProps<typeof MoveToProjectItems>> = {}) => renderToStaticMarkup(
		<MoveToProjectItems projects={[DEFAULT, PHYSICS]} sessionProjectId="default" expanded={false} onToggle={noop} onMove={noop} {...over} />);
	it("is a collapsed item until opened", () => {
		const html = render();
		assert.match(html, /data-testid="ctx-move"/);
		assert.match(html, /aria-expanded="false"/);
		assert.doesNotMatch(html, /ctx-move-list/);
	});
	it("lists the other projects only, never the session's own", () => {
		const html = render({ expanded: true });
		assert.match(html, /data-testid="ctx-move-p-physics"/);
		assert.doesNotMatch(html, /data-testid="ctx-move-default"/);
		const fromPhysics = render({ expanded: true, sessionProjectId: "p-physics" });
		assert.match(fromPhysics, /data-testid="ctx-move-default"/);
		assert.doesNotMatch(fromPhysics, /data-testid="ctx-move-p-physics"/);
	});
	it("renders nothing with a single project", () => {
		assert.equal(render({ projects: [DEFAULT] }), "");
	});
});

describe("New project dialog", () => {
	const render = (over: Partial<React.ComponentProps<typeof NewProjectBody>> = {}) => renderToStaticMarkup(
		<NewProjectBody name="" instructions="" busy={false} failure={null} onName={noop} onInstructions={noop} onCancel={noop} onCreate={noop} {...over} />);
	it("cannot create without a name", () => {
		assert.deepEqual(newProjectRequest("   ", "x"), { ok: false, error: "Give the project a name." });
		assert.match(render(), /data-testid="new-project-create"[^>]*disabled=""/);
		assert.match(render({ name: "  " }), /data-testid="new-project-create"[^>]*disabled=""/);
	});
	it("creates with a trimmed name and the instructions as typed", () => {
		assert.deepEqual(newProjectRequest("  Physics ", "  keep leading space"), { ok: true, body: { name: "Physics", instructions: "  keep leading space" } });
		assert.doesNotMatch(render({ name: "Physics" }), /data-testid="new-project-create"[^>]*disabled=""/);
	});
	it("locks the form while saving and shows the server's refusal", () => {
		const html = render({ name: "Physics", busy: true, failure: "name must be a non-empty string" });
		assert.match(html, /data-testid="new-project-create"[^>]*disabled=""/);
		assert.match(html, /data-testid="new-project-name"[^>]*disabled=""/);
		assert.match(html, /Creating…/);
		assert.match(html, /role="alert"[^>]*>name must be a non-empty string</);
	});
});

describe("Project settings dialog", () => {
	const render = (over: Partial<React.ComponentProps<typeof ProjectSettingsBody>> = {}) => renderToStaticMarkup(
		<ProjectSettingsBody project={PHYSICS} step="edit" name={PHYSICS.name} instructions={PHYSICS.instructions}
			preview={{ sessionCount: 0, importedNotes: 4, memoryTopics: 2 }} busy={false} failure={null}
			onName={noop} onInstructions={noop} onCancel={noop} onSave={noop} onAskDelete={noop} onBack={noop} onDelete={noop} {...over} />);

	it("saves only what changed, and nothing when nothing did", () => {
		assert.deepEqual(projectSettingsRequest(PHYSICS, "Physics", "Graduate-exam level"), { ok: true, body: null });
		assert.deepEqual(projectSettingsRequest(PHYSICS, " Physics 2 ", "Graduate-exam level"), { ok: true, body: { name: "Physics 2" } });
		assert.deepEqual(projectSettingsRequest(PHYSICS, "Physics", ""), { ok: true, body: { instructions: "" } });
		assert.deepEqual(projectSettingsRequest(PHYSICS, "Physics", "New"), { ok: true, body: { instructions: "New" } });
	});
	it("refuses an empty name", () => {
		assert.deepEqual(projectSettingsRequest(PHYSICS, "  ", "x"), { ok: false, error: "The name can’t be empty." });
		const html = render({ name: " " });
		assert.match(html, /data-testid="project-settings-save"[^>]*disabled=""/);
		assert.match(html, /The name can’t be empty\./);
	});
	it("Save is disabled until something changes", () => {
		assert.match(render(), /data-testid="project-settings-save"[^>]*disabled=""/);
		assert.doesNotMatch(render({ name: "Physics 2" }), /data-testid="project-settings-save"[^>]*disabled=""/);
	});
	it("says that instruction changes apply to sessions started afterwards", () => {
		assert.match(render(), /Changes apply to sessions started afterwards/);
	});
	it("allows Delete for an empty non-default project", () => {
		assert.equal(projectDeleteBlock("p-physics", { sessionCount: 0, importedNotes: 0, memoryTopics: 0 }), null);
		const html = render();
		assert.doesNotMatch(html, /data-testid="project-settings-delete"[^>]*disabled=""/);
		assert.doesNotMatch(html, /project-settings-delete-reason/);
	});
	it("disables Delete with the reason when the project has sessions", () => {
		const block = projectDeleteBlock("p-physics", { sessionCount: 2, importedNotes: 0, memoryTopics: 0 });
		assert.equal(block, "This project still has 2 sessions. Move them to another project or delete them first.");
		assert.equal(projectDeleteBlock("p-physics", { sessionCount: 1, importedNotes: 0, memoryTopics: 0 }), "This project still has 1 session. Move them to another project or delete them first.");
		const html = render({ preview: { sessionCount: 2, importedNotes: 0, memoryTopics: 0 } });
		assert.match(html, /data-testid="project-settings-delete"[^>]*disabled=""/);
		assert.match(html, /data-testid="project-settings-delete-reason"[^>]*>This project still has 2 sessions/);
	});
	it("disables Delete for the default project, with the reason", () => {
		assert.equal(projectDeleteBlock("default", { sessionCount: 0, importedNotes: 0, memoryTopics: 0 }), "The default project can’t be deleted.");
		const html = render({ project: DEFAULT, name: "Default", instructions: "", preview: { sessionCount: 0, importedNotes: 0, memoryTopics: 0 } });
		assert.match(html, /data-testid="project-settings-delete"[^>]*disabled=""/);
		assert.match(html, /The default project can’t be deleted\./);
	});
	it("disables Delete until the preview has been read", () => {
		assert.notEqual(projectDeleteBlock("p-physics", null), null);
		assert.match(render({ preview: null }), /data-testid="project-settings-delete"[^>]*disabled=""/);
	});
	it("the confirmation names the imported notes and memory topics that go with the project (P23)", () => {
		assert.equal(projectDeleteConfirmation("Physics", { importedNotes: 4, memoryTopics: 2 }),
			"Delete “Physics”? Its 4 imported notes files and 2 memory topics (and the knowledge graph built from them) will be deleted with it. This cannot be undone.");
		assert.match(projectDeleteConfirmation("Physics", { importedNotes: 1, memoryTopics: 0 }), /Its 1 imported notes file \(and/);
		assert.match(projectDeleteConfirmation("Physics", { importedNotes: 0, memoryTopics: 1 }), /Its 1 memory topic \(and/);
		assert.match(projectDeleteConfirmation("Physics", { importedNotes: 0, memoryTopics: 0 }), /It has no imported notes or memory topics\./);
		const html = render({ step: "confirm-delete" });
		assert.match(html, /data-testid="delete-project-dialog"/);
		assert.match(html, /4 imported notes files and 2 memory topics/);
		assert.match(html, /data-testid="delete-project-confirm"/);
	});
	it("shows the server's refusal on the confirmation (an import or the memory manager running)", () => {
		const html = render({ step: "confirm-delete", failure: "An import or extraction is running in this project — try again when it finishes" });
		assert.match(html, /data-testid="delete-project-failure"[^>]*>An import or extraction is running/);
	});
});

// ── mounted: the provider and the adoption rule ─────────────────────────────

interface Call { url: string; method: string; body: unknown }

async function mounted(
	respond: (call: Call) => Response,
	run: (f: {
		render: (node: React.ReactNode) => Promise<void>;
		$: (testid: string) => HTMLElement | null;
		click: (testid: string) => Promise<void>;
		settle: () => Promise<void>;
		fire: (name: string) => Promise<void>;
		calls: Call[];
	}) => Promise<void>,
) {
	const dom = parseHTML("<!doctype html><html><head></head><body><div id='root'></div></body></html>");
	(dom.window as unknown as { getComputedStyle: unknown }).getComputedStyle = () => ({ animationName: "none", overflowY: "visible", getPropertyValue: () => "" });
	const calls: Call[] = [];
	const listeners = new Map<string, (data: string) => void>();
	const source: NotifySource = { close: noop, onOpen: noop, onEvent: (name, cb) => { listeners.set(name, cb); } };
	const globals = {
		window: dom.window, self: dom.window, document: dom.document,
		HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node, CustomEvent: dom.window.CustomEvent,
		IS_REACT_ACT_ENVIRONMENT: true,
		MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } },
		requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0) as unknown as number,
		cancelAnimationFrame: (id: number) => clearTimeout(id),
		fetch: (async (url: unknown, init?: RequestInit) => {
			const call = { url: String(url), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined };
			calls.push(call);
			return respond(call);
		}) as typeof fetch,
	};
	const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.querySelector("#root")!);
	const settle = async () => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); }); };
	const $ = (testid: string) => document.querySelector<HTMLElement>(`[data-testid="${testid}"]`);
	try {
		await run({
			render: async (node) => { await act(async () => { root.render(<ServerEventsProvider connect={() => source}>{node}</ServerEventsProvider>); }); await settle(); },
			$,
			click: async (testid) => {
				const el = $(testid);
				assert.ok(el, `missing ${testid}`);
				await act(async () => { el.dispatchEvent(new dom.window.Event("click", { bubbles: true, cancelable: true })); });
				await settle();
			},
			settle,
			fire: async (name) => { await act(async () => { listeners.get(name)?.("{}"); }); await settle(); },
			calls,
		});
	} finally {
		await act(async () => { root.unmount(); });
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as Record<string, unknown>)[key];
		}
	}
}

const registry = (current: string, projects: ProjectSummary[] = [DEFAULT, PHYSICS]) => ({ current, projects });

function Probe() {
	const { current, currentProject, projects, switchProject } = useProject();
	return (
		<div>
			<span data-testid="probe-current">{current}</span>
			<span data-testid="probe-name">{currentProject.name}</span>
			<span data-testid="probe-count">{projects.length}</span>
			<button data-testid="probe-switch" onClick={() => void switchProject("p-physics")} />
		</div>
	);
}

describe("ProjectProvider", () => {
	it("shows the server-seeded project on the first frame, and the default without a provider", () => {
		const seeded = renderToStaticMarkup(<ServerEventsProvider><ProjectProvider initial={registry("p-physics")}><Probe /></ProjectProvider></ServerEventsProvider>);
		assert.match(seeded, /data-testid="probe-current">p-physics</);
		assert.match(seeded, /data-testid="probe-name">Physics</);
		const bare = renderToStaticMarkup(<Probe />);
		assert.match(bare, /data-testid="probe-current">default</);
	});

	it("switching saves the current project to the server, changes the window at once and follows the registry", async () => {
		let serverCurrent = "default";
		await mounted((call) => {
			if (call.method === "PUT" && call.url === "/api/projects/current") { serverCurrent = (call.body as { projectId: string }).projectId; return Response.json({ current: serverCurrent }); }
			if (call.url === "/api/projects") return Response.json(registry(serverCurrent));
			return new Response("unexpected", { status: 500 });
		}, async ({ render, $, click, calls }) => {
			await render(<ProjectProvider initial={registry("default")}><Probe /></ProjectProvider>);
			assert.equal($("probe-current")!.textContent, "default");
			await click("probe-switch");
			assert.equal($("probe-current")!.textContent, "p-physics");
			assert.equal($("probe-name")!.textContent, "Physics");
			const put = calls.find((c) => c.method === "PUT");
			assert.equal(put?.url, "/api/projects/current");
			assert.deepEqual(put?.body, { projectId: "p-physics" });
		});
	});

	it("re-reads the registry on projects-changed (another window switched, a project was created)", async () => {
		let body = registry("default");
		await mounted(() => Response.json(body), async ({ render, $, fire, calls }) => {
			await render(<ProjectProvider initial={registry("default")}><Probe /></ProjectProvider>);
			assert.equal($("probe-count")!.textContent, "2");
			body = registry("p-physics", [DEFAULT, PHYSICS, { id: "p-chem", name: "Chemistry", instructions: "", sessionCount: 0 }]);
			await fire("projects-changed");
			assert.equal($("probe-count")!.textContent, "3");
			assert.equal($("probe-current")!.textContent, "p-physics");
			assert.ok(calls.some((c) => c.url === "/api/projects"));
		});
	});

	it("a failed switch falls back to the server's truth", async () => {
		await mounted((call) => {
			if (call.method === "PUT") return Response.json({ error: "No such project" }, { status: 404 });
			return Response.json(registry("default"));
		}, async ({ render, $, click }) => {
			await render(<ProjectProvider initial={registry("default")}><Probe /></ProjectProvider>);
			await click("probe-switch");
			assert.equal($("probe-current")!.textContent, "default");
		});
	});
});

describe("opening a session of another project", () => {
	it("switches the current project to the session's, once", async () => {
		let serverCurrent = "default";
		await mounted((call) => {
			if (call.method === "PUT") { serverCurrent = (call.body as { projectId: string }).projectId; return Response.json({ current: serverCurrent }); }
			return Response.json(registry(serverCurrent));
		}, async ({ render, $, calls }) => {
			await render(<ProjectProvider initial={registry("default")}><Probe /><AdoptSessionProject chatId="c1" projectId="p-physics" /></ProjectProvider>);
			assert.equal($("probe-current")!.textContent, "p-physics");
			assert.equal(calls.filter((c) => c.method === "PUT").length, 1);
		});
	});

	it("does nothing for a session of the current project", async () => {
		await mounted(() => Response.json(registry("p-physics")), async ({ render, calls }) => {
			await render(<ProjectProvider initial={registry("p-physics")}><AdoptSessionProject chatId="c1" projectId="p-physics" /></ProjectProvider>);
			assert.equal(calls.filter((c) => c.method === "PUT").length, 0);
		});
	});

	it("is not undone when the learner switches away from the open session", async () => {
		let serverCurrent = "default";
		await mounted((call) => {
			if (call.method === "PUT") { serverCurrent = (call.body as { projectId: string }).projectId; return Response.json({ current: serverCurrent }); }
			return Response.json(registry(serverCurrent));
		}, async ({ render, $, click, calls }) => {
			// the session belongs to Default; the learner has Physics current and opens it
			const tree = (
				<ProjectProvider initial={registry("p-physics")}>
					<Probe />
					<AdoptSessionProject chatId="c1" projectId="default" />
				</ProjectProvider>
			);
			await render(tree);
			assert.equal($("probe-current")!.textContent, "default", "adopted on opening");
			const putsAfterOpen = calls.filter((c) => c.method === "PUT").length;
			await click("probe-switch");
			assert.equal($("probe-current")!.textContent, "p-physics", "the manual switch stands while the old page is still mounted");
			assert.equal(calls.filter((c) => c.method === "PUT").length, putsAfterOpen + 1);
		});
	});
});

// ── mounted: the switcher ───────────────────────────────────────────────────

describe("ProjectSwitcher", () => {
	async function withSwitcher(path: string, run: (f: Parameters<Parameters<typeof mounted>[1]>[0] & { pushes: string[] }) => Promise<void>) {
		const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime.js");
		const { PathnameContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime.js");
		const { InteractionLayersProvider } = await import("../components/interaction-layers.tsx");
		const { ProjectSwitcher } = await import("../components/project-switcher.tsx");
		const pushes: string[] = [];
		const router = { bfcacheId: "fixture", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push(href: string) { pushes.push(href); }, replace() {}, async prefetch() {} };
		let serverCurrent = "default";
		let created = false;
		await mounted((call) => {
			if (call.method === "PUT") { serverCurrent = (call.body as { projectId: string }).projectId; return Response.json({ current: serverCurrent }); }
			if (call.method === "POST") { created = true; return Response.json({ project: { id: "p-chem", name: "Chemistry" } }); }
			return Response.json(registry(serverCurrent, created ? [DEFAULT, PHYSICS, { id: "p-chem", name: "Chemistry", instructions: "", sessionCount: 0 }] : [DEFAULT, PHYSICS]));
		}, async (f) => {
			await f.render(
				<AppRouterContext.Provider value={router}>
					<PathnameContext.Provider value={path}>
						<InteractionLayersProvider>
							<ProjectProvider initial={registry("default")}><Probe /><ProjectSwitcher /></ProjectProvider>
						</InteractionLayersProvider>
					</PathnameContext.Provider>
				</AppRouterContext.Provider>,
			);
			await run({ ...f, pushes });
		});
	}

	it("shows the current project and opens the menu", async () => {
		await withSwitcher("/", async ({ $, click }) => {
			assert.equal($("project-current-name")!.textContent, "Default");
			assert.equal($("project-menu"), null);
			await click("project-switcher");
			assert.ok($("project-menu"));
			assert.ok($("project-option-p-physics"));
		});
	});

	it("choosing another project saves it and goes home when a session is open (P4)", async () => {
		await withSwitcher("/chat/c1", async ({ $, click, pushes, calls }) => {
			await click("project-switcher");
			await click("project-option-p-physics");
			assert.deepEqual(pushes, ["/"]);
			assert.equal(calls.filter((c) => c.method === "PUT").length, 1);
			assert.equal($("project-menu"), null, "the menu closes");
			assert.equal($("probe-current")!.textContent, "p-physics");
		});
	});

	it("creating a project switches to it and goes to its home (F3)", async () => {
		await withSwitcher("/graph", async ({ $, click, settle, pushes, calls }) => {
			await click("project-switcher");
			await click("project-new");
			const input = $("new-project-name") as HTMLInputElement;
			assert.ok(input);
			// linkedom has no input-event support React accepts; call the field's onChange as React would.
			const propsKey = Object.keys(input).find((k) => k.startsWith("__reactProps$"))!;
			await act(async () => { (input as unknown as Record<string, { onChange: (e: unknown) => void }>)[propsKey]!.onChange({ target: { value: "Chemistry" } }); });
			await settle();
			await act(async () => { $("new-project-dialog")!.dispatchEvent(new (globalThis.window as unknown as { Event: typeof Event }).Event("submit", { bubbles: true, cancelable: true })); });
			await settle();
			assert.equal(calls.filter((c) => c.method === "POST").length, 1);
			assert.deepEqual(calls.filter((c) => c.method === "PUT").map((c) => c.body), [{ projectId: "p-chem" }], "the created project is made current");
			assert.deepEqual(pushes, ["/"], "and its home opens");
			assert.equal($("probe-current")!.textContent, "p-chem");
		});
	});

	it("does not navigate from a non-session page, and choosing the current project does nothing", async () => {
		await withSwitcher("/graph", async ({ click, pushes, calls }) => {
			await click("project-switcher");
			await click("project-option-default");
			assert.equal(calls.filter((c) => c.method === "PUT").length, 0);
			await click("project-switcher");
			await click("project-option-p-physics");
			assert.deepEqual(pushes, []);
			assert.equal(calls.filter((c) => c.method === "PUT").length, 1);
		});
	});
});
