import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { Home } from "../components/home.tsx";
import { NewSession } from "../components/new-session.tsx";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, writable: true, value: class { observe() {} unobserve() {} disconnect() {} } });

type Style = { id: string; name: string; description: string; icon: string; builtin: boolean };
type Call = { method: string; url: string; body?: any };

const BUILTINS: Style[] = [
	{ id: "socratic", name: "Socratic", description: "Questions first", icon: "Brain", builtin: true },
	{ id: "guided-lesson", name: "Guided lesson", description: "Structured walkthrough", icon: "BookOpen", builtin: true },
	{ id: "worked-examples", name: "Worked examples", description: "Examples first", icon: "Calculator", builtin: true },
];
const MINE: Style = { id: "user-mine-0001", name: "Mine", description: "My style", icon: "Puzzle", builtin: false };

/** An in-memory /api/styles + /api/settings + /api/chats server. */
function server(opts: { last?: string; users?: Style[]; failWrite?: string; unknownStyleOnCreate?: boolean } = {}) {
	const styles = [...BUILTINS, ...(opts.users ?? [])];
	const hiddenBuiltins: Style[] = [];
	const calls: Call[] = [];
	const f = (async (input: string, init?: RequestInit) => {
		const url = String(input);
		const method = init?.method ?? "GET";
		const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
		calls.push({ method, url, body });
		if (url === "/api/styles" && method === "GET") return Response.json({ styles, hiddenBuiltins });
		if (url === "/api/settings") return Response.json({ settings: opts.last ? { teaching: { lastStyleId: opts.last } } : {} });
		if (url === "/api/styles" && method === "POST") {
			if (opts.failWrite) return Response.json({ error: opts.failWrite }, { status: 409 });
			const style = { id: "user-new-0001", name: body.name, description: body.description, icon: body.icon, builtin: false };
			styles.push(style);
			return Response.json({ style }, { status: 201 });
		}
		const match = /^\/api\/styles\/(.+)$/.exec(url);
		if (match) {
			const id = decodeURIComponent(match[1]!);
			const found = styles.find((s) => s.id === id);
			const hidden = hiddenBuiltins.find((s) => s.id === id);
			if (method === "GET") {
				const target = found ?? hidden;
				return target ? Response.json({ ...target, base: target.builtin, body: `body of ${id}` }) : Response.json({ error: "no" }, { status: 404 });
			}
			if (method === "PUT") { Object.assign(found!, { name: body.name, description: body.description, icon: body.icon }); return Response.json({ style: found }); }
			if (method === "DELETE") {
				styles.splice(styles.indexOf(found!), 1);
				if (found?.builtin) hiddenBuiltins.push(BUILTINS.find((b) => b.id === id)!);
				return Response.json({ id, deleted: true });
			}
		}
		if (url === "/api/graph") return Response.json({ propositions: [], chains: [], sessions: {}, fileSources: {} });
		if (url === "/api/graph/sources") return Response.json({ sources: [], organization: { version: 1, folders: [], placements: {} } });
		if (url === "/api/models") {
			const pin = { model: { provider: "p", id: "m" } };
			return Response.json({ models: [{ provider: "p", id: "m" }], defaults: null, rolePins: {}, slots: { strong: pin, cheap: pin, vision: pin }, providers: [{ keyPresent: true }] });
		}
		if (url === "/api/graph/costs") return new Response("unavailable", { status: 503 });
		if (url === "/api/chats" && method === "GET") return Response.json({ chats: [] });
		if (url === "/api/chats" && method === "POST") {
			if (opts.unknownStyleOnCreate) return Response.json({ error: "Unknown teaching style." }, { status: 400 });
			return Response.json({ id: "c_1" });
		}
		return Response.json({});
	}) as typeof fetch;
	return { f, calls, styles };
}

const q = (sel: string) => document.querySelector<HTMLElement>(sel);
const tid = (id: string) => q(`[data-testid="${id}"]`)!;
const click = (el: Element) => act(async () => { el.dispatchEvent(new window.Event("click", { bubbles: true })); });
const radios = () => [...document.querySelectorAll<HTMLElement>('[data-testid="teaching-style-picker"] [role="radiogroup"] > div > [role="radio"]')];
const checked = () => radios().filter((r) => r.getAttribute("aria-checked") === "true").map((r) => r.dataset.testid);
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 5)); });

async function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
	const proto = el instanceof window.HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
	Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
	await act(async () => {
		el.dispatchEvent(new window.Event("focusin", { bubbles: true }));
		el.dispatchEvent(new window.Event("keyup", { bubbles: true }));
	});
}

async function typeTopic(text: string) {
	const root = q("[data-file-path-input]")!;
	const fire = (type: string) => act(async () => {
		const e = new window.Event(type, { bubbles: true, cancelable: true });
		Object.assign(e, { inputType: "insertText", isComposing: false });
		root.dispatchEvent(e);
	});
	await fire("beforeinput");
	root.replaceChildren(document.createTextNode(text));
	await fire("input");
}

async function withNewSession(s: ReturnType<typeof server>, run: (f: Awaited<ReturnType<typeof mountPluginChrome>>) => Promise<void>, mode: "teach" | "practice" = "teach") {
	const f = await mountPluginChrome({ activate() {} }, <NewSession initialConfigured mode={mode} />, { pathname: "/chat/new", fetch: s.f });
	try { await settle(); await run(f); } finally { await f.close(); }
}

it("renders the cards from the API, preselects socratic, and the new-style card is last", async () => {
	const s = server({ users: [MINE] });
	await withNewSession(s, async () => {
		assert.deepEqual(radios().map((r) => r.dataset.testid), ["teaching-style-socratic", "teaching-style-guided-lesson", "teaching-style-worked-examples", "teaching-style-user-mine-0001"]);
		assert.deepEqual(checked(), ["teaching-style-socratic"]);
		assert.equal(q('[data-testid="teaching-style-picker"]')!.lastElementChild, tid("teaching-style-new"));
		assert.equal(tid("teaching-style-guided-lesson").getAttribute("title"), "Structured walkthrough", "the full description stays in the tooltip, not on the card");
	});
});

it("preselects lastStyleId when listed, falls back to socratic when not", async () => {
	await withNewSession(server({ last: "guided-lesson" }), async () => assert.deepEqual(checked(), ["teaching-style-guided-lesson"]));
	await withNewSession(server({ last: "user-gone-0001" }), async () => assert.deepEqual(checked(), ["teaching-style-socratic"]));
});


it("selecting a card (click or arrow key) changes the styleId sent on creation", async () => {
	const s = server();
	await withNewSession(s, async (f) => {
		await click(tid("teaching-style-worked-examples"));
		assert.deepEqual(checked(), ["teaching-style-worked-examples"]);
		const group = q('[role="radiogroup"][aria-label="Teaching style"]')!;
		const key = (k: string) => act(async () => {
			const e = new window.Event("keydown", { bubbles: true });
			Object.defineProperty(e, "key", { value: k });
			(document.activeElement ?? tid("teaching-style-worked-examples")).dispatchEvent(e);
		});
		tid("teaching-style-worked-examples").focus();
		await key("ArrowLeft");
		assert.deepEqual(checked(), ["teaching-style-guided-lesson"]);
		assert.ok(group.contains(document.activeElement), "focus follows the arrow key");
		await typeTopic("orbital mechanics");
		await act(async () => { q('button[aria-label="Send"]')!.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
		await settle();
		const create = s.calls.find((c) => c.method === "POST" && c.url === "/api/chats")!;
		assert.deepEqual(create.body, { title: "orbital mechanics", styleId: "guided-lesson" });
	});
});

it("plus creates via POST, then the new card appears and is selected", async () => {
	const s = server();
	await withNewSession(s, async () => {
		await click(tid("teaching-style-new"));
		await type(tid("teaching-style-name") as HTMLInputElement, "Fresh");
		await type(tid("teaching-style-description") as HTMLInputElement, "A fresh one");
		await click(tid("teaching-style-icon-Target"));
		await type(tid("teaching-style-body") as HTMLTextAreaElement, "Be fresh.");
		await click(tid("teaching-style-save"));
		await settle();
		const post = s.calls.find((c) => c.method === "POST" && c.url === "/api/styles")!;
		assert.deepEqual(post.body, { name: "Fresh", description: "A fresh one", icon: "Target", base: true, body: "Be fresh." });
		assert.equal(q('[data-testid="teaching-style-dialog"]'), null);
		assert.deepEqual(checked(), ["teaching-style-user-new-0001"]);
	});
});

it("Start from fills body and base from the chosen style", async () => {
	await withNewSession(server(), async () => {
		await click(tid("teaching-style-new"));
		const select = tid("teaching-style-start-from") as HTMLSelectElement;
		await act(async () => { Object.defineProperty(select, "value", { configurable: true, value: "socratic" }); select.dispatchEvent(new window.Event("change", { bubbles: true })); });
		await settle();
		assert.equal((tid("teaching-style-body") as HTMLTextAreaElement).value, "body of socratic");
	});
});

it("client validation and server errors are shown inline and keep the dialog open", async () => {
	const s = server({ failWrite: "A style with that name already exists" });
	await withNewSession(s, async () => {
		await click(tid("teaching-style-new"));
		await click(tid("teaching-style-save"));
		assert.match(tid("teaching-style-error").textContent!, /name/);
		assert.equal(s.calls.some((c) => c.method === "POST"), false);
		await type(tid("teaching-style-name") as HTMLInputElement, "Dup");
		await type(tid("teaching-style-description") as HTMLInputElement, "d");
		await click(tid("teaching-style-save"));
		await settle();
		assert.equal(tid("teaching-style-error").textContent, "A style with that name already exists");
		assert.ok(tid("teaching-style-dialog"));
	});
});

it("all cards (built-in and user) offer Edit, Duplicate, Delete", async () => {
	await withNewSession(server({ users: [MINE] }), async () => {
		await click(tid("teaching-style-actions-socratic"));
		await settle();
		const labels = () => [...document.querySelectorAll('[role="menuitem"]')].map((e) => e.textContent);
		assert.deepEqual(labels(), ["Edit", "Duplicate", "Delete"]);
		await click(tid("teaching-style-actions-socratic"));
		await click(tid("teaching-style-actions-user-mine-0001"));
		await settle();
		assert.deepEqual(labels(), ["Edit", "Duplicate", "Delete"]);
	});
});

it("deleting socratic falls back to next style, Start from recovers it, and 0 cards keeps + New style", async () => {
	const s = server();
	await withNewSession(s, async () => {
		// Delete socratic -> falls back to guided-lesson
		await click(tid("teaching-style-actions-socratic")); await settle();
		await click(tid("teaching-style-delete")); await settle();
		await click(tid("teaching-style-delete-confirm")); await settle();
		assert.deepEqual(checked(), ["teaching-style-guided-lesson"]);

		// Recover socratic via + New style -> Start from
		await click(tid("teaching-style-new")); await settle();
		const select = tid("teaching-style-start-from") as HTMLSelectElement;
		assert.ok([...select.options].some((o) => o.value === "socratic"), "deleted built-in stays in Start from");
		await act(async () => { Object.defineProperty(select, "value", { configurable: true, value: "socratic" }); select.dispatchEvent(new window.Event("change", { bubbles: true })); });
		await settle();
		assert.equal((tid("teaching-style-body") as HTMLTextAreaElement).value, "body of socratic");
		await click(tid("teaching-style-cancel")); await settle();

		// Delete remaining styles -> + New style still visible
		for (const id of ["guided-lesson", "worked-examples"]) {
			await click(tid(`teaching-style-actions-${id}`)); await settle();
			await click(tid("teaching-style-delete")); await settle();
			await click(tid("teaching-style-delete-confirm")); await settle();
		}
		assert.equal(radios().length, 0);
		assert.ok(tid("teaching-style-new"));
	});
});

it("Edit PUTs the changes; Duplicate POSTs a prefilled copy and selects it", async () => {
	const s = server({ users: [MINE] });
	await withNewSession(s, async () => {
		await click(tid("teaching-style-actions-user-mine-0001")); await settle();
		await click(tid("teaching-style-edit")); await settle();
		assert.equal((tid("teaching-style-name") as HTMLInputElement).value, "Mine");
		await type(tid("teaching-style-name") as HTMLInputElement, "Mine 2");
		await click(tid("teaching-style-save")); await settle();
		const put = s.calls.find((c) => c.method === "PUT")!;
		assert.equal(put.url, "/api/styles/user-mine-0001");
		assert.equal(put.body.name, "Mine 2");
		assert.deepEqual(checked(), ["teaching-style-socratic"], "editing does not change the selection");

		await click(tid("teaching-style-actions-guided-lesson")); await settle();
		await click(tid("teaching-style-duplicate")); await settle();
		assert.equal((tid("teaching-style-name") as HTMLInputElement).value, "Guided lesson copy");
		assert.equal((tid("teaching-style-body") as HTMLTextAreaElement).value, "body of guided-lesson");
		await click(tid("teaching-style-save")); await settle();
		const post = s.calls.find((c) => c.method === "POST" && c.url === "/api/styles")!;
		assert.equal(post.body.name, "Guided lesson copy");
		assert.deepEqual(checked(), ["teaching-style-user-new-0001"]);
	});
});

it("Delete confirms, deletes, and a deleted selected style falls back to socratic", async () => {
	const s = server({ users: [MINE], last: "user-mine-0001" });
	await withNewSession(s, async () => {
		assert.deepEqual(checked(), ["teaching-style-user-mine-0001"]);
		await click(tid("teaching-style-actions-user-mine-0001")); await settle();
		await click(tid("teaching-style-delete")); await settle();
		assert.equal(s.calls.some((c) => c.method === "DELETE"), false, "needs confirmation first");
		await click(tid("teaching-style-delete-confirm")); await settle();
		assert.ok(s.calls.some((c) => c.method === "DELETE" && c.url === "/api/styles/user-mine-0001"));
		assert.equal(radios().length, 3);
		assert.deepEqual(checked(), ["teaching-style-socratic"]);
	});
});

it("home: cards show in Teach, hide in Practice, and the selection rides the creation", async () => {
	const s = server({ last: "worked-examples" });
	const f = await mountPluginChrome({ activate() {} }, <Home initialConfigured rendering={false} />, { pathname: "/", fetch: s.f });
	try {
		await settle();
		assert.deepEqual(checked(), ["teaching-style-worked-examples"]);
		await click(tid("home-mode-practice"));
		assert.equal(q('[data-testid="teaching-style-picker"]'), null);
		await click(tid("home-mode-teach"));
		assert.deepEqual(checked(), ["teaching-style-worked-examples"]);
		await typeTopic("orbits");
		await act(async () => { q("form[data-attachment-composer]")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
		await settle();
		const create = s.calls.find((c) => c.method === "POST" && c.url === "/api/chats")!;
		assert.deepEqual(create.body, { title: "orbits", styleId: "worked-examples" });
	} finally { await f.close(); }
});

const keyEscape = () => act(async () => {
	const e = new window.Event("keydown", { bubbles: true, cancelable: true });
	Object.defineProperty(e, "key", { value: "Escape" });
	(document.activeElement ?? document.body).dispatchEvent(e);
});

it("closing a dirty editor asks first; clean close is immediate", async () => {
	await withNewSession(server(), async () => {
		await click(tid("teaching-style-new"));
		await click(tid("teaching-style-cancel"));
		assert.equal(q('[data-testid="teaching-style-dialog"]'), null, "clean cancel closes at once");

		await click(tid("teaching-style-new"));
		await type(tid("teaching-style-name") as HTMLInputElement, "Draft");
		await click(tid("teaching-style-cancel"));
		assert.ok(tid("teaching-style-confirm-dialog"), "dirty cancel asks");
		assert.ok(tid("teaching-style-dialog"));
		await click(tid("teaching-style-confirm-cancel"));
		assert.equal(q('[data-testid="teaching-style-confirm-dialog"]'), null);
		assert.equal((tid("teaching-style-name") as HTMLInputElement).value, "Draft");

		await keyEscape();
		await settle();
		assert.ok(q('[data-testid="teaching-style-confirm-dialog"]') || q('[data-testid="teaching-style-dialog"]'), "escape never silently drops the draft");
		assert.ok(tid("teaching-style-dialog"));

		if (!q('[data-testid="teaching-style-confirm-dialog"]')) await click(tid("teaching-style-cancel"));
		await click(tid("teaching-style-confirm-accept"));
		await settle();
		assert.equal(q('[data-testid="teaching-style-dialog"]'), null);
	});
});

it("Start from asks before replacing edited instructions, and keeps them on cancel", async () => {
	await withNewSession(server(), async () => {
		await click(tid("teaching-style-new"));
		const select = tid("teaching-style-start-from") as HTMLSelectElement;
		const pick = (id: string) => act(async () => { Object.defineProperty(select, "value", { configurable: true, value: id }); select.dispatchEvent(new window.Event("change", { bubbles: true })); });
		await pick("socratic"); await settle();
		assert.equal(q('[data-testid="teaching-style-confirm-dialog"]'), null, "empty body: no prompt");
		assert.equal((tid("teaching-style-body") as HTMLTextAreaElement).value, "body of socratic");

		await pick("guided-lesson"); await settle();
		assert.equal(q('[data-testid="teaching-style-confirm-dialog"]'), null, "untouched loaded body: no prompt");
		assert.equal((tid("teaching-style-body") as HTMLTextAreaElement).value, "body of guided-lesson");

		await type(tid("teaching-style-body") as HTMLTextAreaElement, "my own words");
		await pick("worked-examples"); await settle();
		assert.ok(tid("teaching-style-confirm-dialog"));
		assert.equal((tid("teaching-style-body") as HTMLTextAreaElement).value, "my own words");
		await click(tid("teaching-style-confirm-cancel"));
		assert.equal((tid("teaching-style-body") as HTMLTextAreaElement).value, "my own words");

		await pick("worked-examples"); await settle();
		await click(tid("teaching-style-confirm-accept")); await settle();
		assert.equal((tid("teaching-style-body") as HTMLTextAreaElement).value, "body of worked-examples");
	});
});

it("a 400 unknown-style on creation falls back to Socratic, shows the message, and keeps the draft", async () => {
	const s = server({ users: [MINE], last: "user-mine-0001", unknownStyleOnCreate: true });
	await withNewSession(s, async () => {
		assert.deepEqual(checked(), ["teaching-style-user-mine-0001"]);
		await typeTopic("orbital mechanics");
		const submit = () => act(async () => { q('button[aria-label="Send"]')!.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
		s.styles.splice(s.styles.findIndex((x) => x.id === "user-mine-0001"), 1);
		await submit(); await settle();
		assert.match(q('[data-testid="teaching-style-gone"]')!.textContent!, /no longer exists\. Switched to an available style/);
		assert.equal(q('[data-testid="teaching-style-picker"] [role="radio"][aria-checked="true"]')!.dataset.testid, "teaching-style-socratic");
		assert.match(q("[data-file-path-input]")!.textContent!, /orbital mechanics/, "draft kept");
	});
});
