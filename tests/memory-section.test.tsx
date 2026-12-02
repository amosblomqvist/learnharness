/**
 * Settings → Memory and home's intake invitation, mounted in linkedom with
 * a stubbed fetch: the list, opening a topic, the learner's own edits, the
 * settings rows, clearing, and the instruction box.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { parseHTML } from "linkedom";
import type { MemorySettings, MemoryTopic, MemoryView } from "../src/core/index.ts";

const NOW = new Date().toISOString();
const limits = { capacityTokens: 500_000, topicTokens: 8000, profileTokens: 2000, entryChars: 600, topicNameChars: 40, topicDescriptionChars: 120, topics: 300 };
const entry = (id: string, text: string, actor: "intake" | "user" = "intake") => ({
	id, text, createdAt: NOW, updatedAt: NOW, source: { actor, ...(actor === "intake" ? { chatId: "chat_1" } : {}) }, ...(actor === "user" ? { userEdited: true } : {}),
});
const PROFILE: MemoryTopic = { id: "profile", name: "Profile", description: "Identity and background facts", updatedAt: NOW, entries: [entry("e_1", "Third-year EE undergraduate")] };
const PROB: MemoryTopic = { id: "t_1", name: "Probability", description: "Conditional probability trips them up", updatedAt: NOW, entries: [entry("e_2", "Confuses P(A|B) with P(B|A)")] };
const viewOf = (topics: MemoryTopic[], spend = { runs: 0, dollars: 0, unpricedRuns: 0 }): MemoryView => ({
	topics: topics.map((t) => ({ id: t.id, name: t.name, description: t.description, updatedAt: t.updatedAt, entryCount: t.entries.length, tokens: 10 })),
	entryCount: topics.reduce((n, t) => n + t.entries.length, 0),
	tokens: 1234,
	limits,
	spend,
});

/** The overview for the default project, as the section fetches it. */
const VIEW = "/api/memory?projectId=default";

interface Call { url: string; method: string; body: unknown }

async function fixture(
	respond: (call: Call) => Response | undefined,
	run: (f: {
		render: (node: React.ReactNode) => Promise<void>;
		$: (testid: string) => HTMLElement | null;
		click: (testid: string) => Promise<void>;
		type: (testid: string, value: string) => Promise<void>;
		submit: (testid: string) => Promise<void>;
		settle: () => Promise<void>;
		calls: Call[];
	}) => Promise<void>,
) {
	const dom = parseHTML("<!doctype html><html><head></head><body><div id='root'></div></body></html>");
	Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
	const calls: Call[] = [];
	const globals = {
		window: dom.window, self: dom.window, document: dom.document,
		HTMLElement: dom.window.HTMLElement, HTMLInputElement: dom.window.HTMLInputElement,
		Element: dom.window.Element, Node: dom.window.Node, CustomEvent: dom.window.CustomEvent,
		IS_REACT_ACT_ENVIRONMENT: true,
		fetch: (async (url: unknown, init?: RequestInit) => {
			const call = { url: String(url), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined };
			calls.push(call);
			const res = respond(call);
			assert.ok(res, `unexpected fetch: ${call.method} ${call.url}`);
			return res;
		}) as typeof fetch,
	};
	const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.querySelector("#root")!);
	const settle = async () => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); }); };
	const $ = (testid: string) => document.querySelector<HTMLElement>(`[data-testid="${testid}"]`);
	const need = (testid: string) => { const el = $(testid); assert.ok(el, `missing ${testid}`); return el; };
	try {
		await run({
			render: async (node) => { await act(async () => { root.render(node); }); await settle(); },
			$,
			click: async (testid) => {
				await act(async () => { need(testid).dispatchEvent(new dom.window.Event("click", { bubbles: true, cancelable: true })); });
				await settle();
			},
			type: async (testid, value) => {
				await act(async () => {
					const el = need(testid) as HTMLInputElement;
					el.value = value;
					// React compares against its own record of the last value; a
					// scripted assignment updates that record too, so stale it.
					(el as unknown as { _valueTracker?: { setValue(v: string): void } })._valueTracker?.setValue("__stale__");
					el.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
				});
			},
			submit: async (testid) => {
				await act(async () => { need(testid).dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })); });
				await settle();
			},
			settle,
			calls,
		});
	} finally {
		await act(async () => { root.unmount(); });
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	}
}

const { MemorySection } = await import("../components/settings/memory-section.tsx");
const { MemoryInvite } = await import("../components/memory-invite.tsx");

it("lists the Profile and topics, and loads a topic's entries when it is opened", async () => {
	await fixture((call) => {
		if (call.url === VIEW) return Response.json(viewOf([PROFILE, PROB], { runs: 3, dollars: 0.0123, unpricedRuns: 1 }));
		if (call.url === "/api/memory/topics/t_1?projectId=default") return Response.json({ topic: PROB });
		return undefined;
	}, async ({ render, $, click, calls }) => {
		await render(<MemorySection memory={undefined} projectId="default" onSectionChange={() => true} />);
		assert.ok($("memory-topic-profile"));
		assert.match($("memory-topic-toggle-t_1")!.textContent!, /Probability.*Conditional probability trips them up/);
		assert.match($("memory-row-capacity")!.textContent!, /1\.2k of 500k tok used/);
		assert.match($("memory-spend")!.textContent!, /\$0\.0123 over 3 runs \(1 unpriced\)/);
		assert.equal($("memory-topic-body-t_1"), null, "entries are not fetched until a topic is opened");
		assert.deepEqual(calls.map((c) => c.url), [VIEW]);
		await click("memory-topic-toggle-t_1");
		assert.match($("memory-entry-e_2")!.textContent!, /Confuses P\(A\|B\) with P\(B\|A\).*Intake/);
		assert.ok($("memory-topic-delete"), "an ordinary topic can be deleted");
		await click("memory-topic-toggle-profile");
		assert.equal($("memory-topic-body-t_1"), null, "one topic open at a time");
	});
});

it("the learner's edits go through /api/memory/ops and a rejection is shown", async () => {
	let topic = PROFILE;
	let reject = false;
	await fixture((call) => {
		if (call.url === VIEW) return Response.json(viewOf([topic]));
		if (call.url === "/api/memory/topics/profile?projectId=default") return Response.json({ topic });
		if (call.url === "/api/memory/ops") {
			if (reject) return Response.json({ results: [{ ok: false, op: "add_entry", error: "The Profile is full." }], memory: viewOf([topic]) });
			const [op] = (call.body as { operations: { op: string; text?: string; entry?: string }[] }).operations;
			if (op!.op === "add_entry") topic = { ...topic, entries: [...topic.entries, entry("e_9", op!.text!, "user")] };
			if (op!.op === "delete_entry") topic = { ...topic, entries: topic.entries.filter((e) => e.id !== op!.entry) };
			return Response.json({ results: [{ ok: true, op: op!.op, topicId: "profile", topicName: "Profile", summary: "ok" }], memory: viewOf([topic]) });
		}
		return undefined;
	}, async ({ render, $, click, type, submit, calls }) => {
		await render(<MemorySection memory={undefined} projectId="default" onSectionChange={() => true} />);
		await click("memory-topic-toggle-profile");
		assert.equal($("memory-topic-delete"), null, "the Profile cannot be deleted");
		await type("memory-entry-add-profile", "  Prefers examples first ");
		await submit("memory-entry-add-profile");
		assert.deepEqual(calls.find((c) => c.url === "/api/memory/ops")!.body, { operations: [{ op: "add_entry", topic: "profile", text: "Prefers examples first" }], projectId: "default" });
		assert.match($("memory-entry-e_9")!.textContent!, /Prefers examples first.*You/);
		assert.equal(($("memory-entry-add-profile") as HTMLInputElement).value, "", "the field clears once saved");
		await click("memory-entry-delete");
		assert.equal($("memory-entry-e_1"), null);
		reject = true;
		await type("memory-entry-add-profile", "One more");
		await submit("memory-entry-add-profile");
		assert.equal($("memory-action-error")!.textContent, "The Profile is full.");
		assert.equal(($("memory-entry-add-profile") as HTMLInputElement).value, "One more", "a rejected entry stays in the field");
	});
});

it("a topic can be created by hand, and a rejected name keeps the form open", async () => {
	let topics = [PROFILE];
	let reject = true;
	await fixture((call) => {
		if (call.url === VIEW) return Response.json(viewOf(topics));
		if (call.url === "/api/memory/ops") {
			if (reject) return Response.json({ results: [{ ok: false, op: "create_topic", error: 'A topic named "Profile" already exists (id profile).' }], memory: viewOf(topics) });
			topics = [PROFILE, { ...PROB, entries: [] }];
			return Response.json({ results: [{ ok: true, op: "create_topic", topicId: "t_1", topicName: "Probability", summary: "ok" }], memory: viewOf(topics) });
		}
		return undefined;
	}, async ({ render, $, click, type, submit, calls }) => {
		await render(<MemorySection memory={undefined} projectId="default" onSectionChange={() => true} />);
		await click("memory-topic-new");
		assert.equal(($("memory-topic-new-save") as HTMLButtonElement).disabled, true, "both fields are required");
		await type("memory-topic-new-name", " Probability ");
		await type("memory-topic-new-description", "Conditional probability trips them up");
		await submit("memory-topic-new-form");
		assert.deepEqual(calls.find((c) => c.url === "/api/memory/ops")!.body, { operations: [{ op: "create_topic", name: "Probability", description: "Conditional probability trips them up" }], projectId: "default" });
		assert.match($("memory-action-error")!.textContent!, /already exists/);
		assert.ok($("memory-topic-new-form"), "the form stays open with its text");
		reject = false;
		await submit("memory-topic-new-form");
		assert.ok($("memory-topic-t_1"));
		assert.equal($("memory-topic-new-form"), null);
	});
});

it("the switches compose over the stored section, and auto-update dims with memory off", async () => {
	const writes: MemorySettings[] = [];
	await fixture((call) => call.url === VIEW ? Response.json(viewOf([PROFILE])) : undefined, async ({ render, $, click }) => {
		const stored: MemorySettings = { capacityTokens: 20_000, enabled: false };
		await render(<MemorySection memory={stored} projectId="default" onSectionChange={(next) => { writes.push(next); return true; }} />);
		assert.equal($("toggle-memory-enabled")!.getAttribute("aria-checked"), "false");
		assert.equal(($("toggle-memory-auto-update") as HTMLButtonElement).disabled, true);
		await click("toggle-memory-enabled");
		assert.deepEqual(writes, [{ capacityTokens: 20_000, enabled: true }]);
	});
});

it("Clear project topics asks first, then deletes the project's topics and keeps the Profile", async () => {
	let cleared: unknown = null;
	await fixture((call) => {
		if (call.url === "/api/memory" && call.method === "DELETE") { cleared = call.body; return Response.json(viewOf([PROFILE])); }
		if (call.url === VIEW) return Response.json(viewOf([PROFILE, PROB]));
		return undefined;
	}, async ({ render, $, click }) => {
		await render(<MemorySection memory={undefined} projectId="default" onSectionChange={() => true} />);
		assert.equal($("memory-run-intake")!.textContent, "Run intake again");
		assert.equal($("memory-run-intake")!.getAttribute("href"), "/chat/new?mode=intake");
		assert.equal($("memory-clear")!.textContent, "Clear project topics");
		await click("memory-clear");
		assert.equal(cleared, null, "the first click only asks");
		assert.match($("memory-clear-confirm")!.textContent!, /Delete every topic in this project\? The Profile stays\./);
		await click("memory-clear-yes");
		assert.deepEqual(cleared, { projectId: "default" });
		assert.equal($("memory-topic-t_1"), null);
		assert.ok($("memory-topic-profile"), "the Profile stays");
		assert.equal($("memory-topics-empty")!.textContent, "No topics yet.");
		assert.equal(($("memory-clear") as HTMLButtonElement).disabled, true, "nothing left to clear");
	});
});

it("nothing to clear while the project has no topics, even with a Profile", async () => {
	await fixture((call) => call.url === VIEW ? Response.json(viewOf([PROFILE])) : undefined, async ({ render, $ }) => {
		await render(<MemorySection memory={undefined} projectId="default" onSectionChange={() => true} />);
		assert.equal(($("memory-clear") as HTMLButtonElement).disabled, true);
	});
});

it("every request names the section's project", async () => {
	const VIEW_PHYSICS = "/api/memory?projectId=physics";
	await fixture((call) => {
		if (call.url === VIEW_PHYSICS) return Response.json(viewOf([PROFILE, PROB]));
		if (call.url === "/api/memory/topics/t_1?projectId=physics") return Response.json({ topic: PROB });
		if (call.url === "/api/memory/ops") return Response.json({ results: [{ ok: true, op: "delete_entry", topicId: "t_1", topicName: "Probability", summary: "ok" }], memory: viewOf([PROFILE, PROB]) });
		if (call.url === "/api/memory/instruct") return Response.json({ reply: "Done.", results: [] });
		if (call.url === "/api/memory" && call.method === "DELETE") return Response.json(viewOf([PROFILE]));
		return undefined;
	}, async ({ render, click, type, submit, calls }) => {
		await render(<MemorySection memory={undefined} projectId="physics" onSectionChange={() => true} />);
		await click("memory-topic-toggle-t_1");
		await click("memory-entry-delete");
		await type("memory-instruct-input", "tidy up");
		await submit("memory-instruct-form");
		await click("memory-clear");
		await click("memory-clear-yes");
		const bodies = calls.filter((c) => c.method !== "GET").map((c) => [c.url, c.method, (c.body as { projectId?: string }).projectId]);
		assert.deepEqual(bodies, [
			["/api/memory/ops", "POST", "physics"],
			["/api/memory/instruct", "POST", "physics"],
			["/api/memory", "DELETE", "physics"],
		]);
		assert.ok(calls.filter((c) => c.method === "GET").every((c) => c.url.endsWith("?projectId=physics")));
	});
});

it("the instruction box runs one instruction, shows the reply and refreshes the list", async () => {
	let topics = [PROFILE];
	await fixture((call) => {
		if (call.url === VIEW) return Response.json(viewOf(topics));
		if (call.url === "/api/memory/instruct") {
			topics = [PROFILE, PROB];
			return Response.json({ reply: "Added a Probability topic.", results: [{ ok: true, op: "create_topic", topicId: "t_1", topicName: "Probability", summary: "ok" }, { ok: false, op: "add_entry", error: "too long" }] });
		}
		return undefined;
	}, async ({ render, $, type, submit, calls }) => {
		await render(<MemorySection memory={undefined} projectId="default" onSectionChange={() => true} />);
		assert.equal(($("memory-instruct-send") as HTMLButtonElement).disabled, true);
		await type("memory-instruct-input", "note that probability is hard for me");
		await submit("memory-instruct-form");
		assert.deepEqual(calls.find((c) => c.url === "/api/memory/instruct")!.body, { instruction: "note that probability is hard for me", projectId: "default" });
		assert.match($("memory-instruct-reply")!.textContent!, /Added a Probability topic\..*1 change · 1 rejected/);
		assert.ok($("memory-topic-t_1"), "the list refetched");
		assert.equal(($("memory-instruct-input") as HTMLTextAreaElement).value, "");
	});
});

it("a model that is not ready is said plainly, and the instruction is kept", async () => {
	await fixture((call) => {
		if (call.url === VIEW) return Response.json(viewOf([PROFILE]));
		if (call.url === "/api/memory/instruct") return Response.json({ error: "models_not_configured", missing: ["strong"] }, { status: 503 });
		return undefined;
	}, async ({ render, $, type, submit }) => {
		await render(<MemorySection memory={undefined} projectId="default" onSectionChange={() => true} />);
		await type("memory-instruct-input", "merge my topics");
		await submit("memory-instruct-form");
		assert.match($("memory-instruct-error")!.textContent!, /Strong model is not ready/);
		assert.equal(($("memory-instruct-input") as HTMLTextAreaElement).value, "merge my topics");
	});
});

it("an unreadable memory shows the reason instead of an empty list", async () => {
	await fixture((call) => call.url === VIEW ? Response.json({ error: "Could not read memory. Its data is invalid or newer than this app." }, { status: 500 }) : undefined, async ({ render, $ }) => {
		await render(<MemorySection memory={undefined} projectId="default" onSectionChange={() => true} />);
		assert.match($("memory-load-error")!.textContent!, /invalid or newer/);
		assert.equal($("memory-group-topics"), null);
		assert.ok($("memory-row-enabled"), "the switches still render");
	});
});

it("home's invitation offers Start and Not now", async () => {
	const pressed: string[] = [];
	await fixture(() => undefined, async ({ render, $, click }) => {
		await render(<MemoryInvite onStart={() => pressed.push("start")} onDismiss={() => pressed.push("dismiss")} />);
		assert.match($("memory-invite")!.textContent!, /Start with an intake/);
		await click("memory-invite-start");
		await click("memory-invite-dismiss");
		assert.deepEqual(pressed, ["start", "dismiss"]);
	});
});

it("an empty project view shows the intake empty state and nothing to clear", async () => {
	await fixture((call) => {
		if (call.url === VIEW) return Response.json(viewOf([{ ...PROFILE, entries: [] }]));
		return undefined;
	}, async ({ render, $ }) => {
		await render(<MemorySection memory={undefined} projectId="default" onSectionChange={() => true} />);
		assert.match($("memory-topics-empty")!.textContent!, /^Nothing yet\. Run an intake/);
		assert.equal($("memory-run-intake")!.textContent, "Run intake");
		assert.equal(($("memory-clear") as HTMLButtonElement).disabled, true);
	});
});

it("switching project folds the open topic and the confirmation, and a late answer for the old project is ignored", async () => {
	const MECH: MemoryTopic = { id: "t_2", name: "Mechanics", description: "Physics", updatedAt: NOW, entries: [entry("e_3", "F=ma")] };
	let release: (() => void) | null = null;
	let slowDefault = false;
	await fixture((call) => {
		if (call.url === VIEW) {
			const res = Response.json(viewOf([PROFILE, PROB]));
			if (!slowDefault) return res;
			return new Promise<Response>((resolve) => { release = () => resolve(res); }) as unknown as Response;
		}
		if (call.url === "/api/memory?projectId=physics") return Response.json(viewOf([PROFILE, MECH]));
		if (call.url === "/api/memory/topics/t_1?projectId=default") return Response.json({ topic: PROB });
		return undefined;
	}, async ({ render, $, click, settle }) => {
		const section = (projectId: string) => <MemorySection memory={undefined} projectId={projectId} onSectionChange={() => true} />;
		await render(section("default"));
		await click("memory-topic-toggle-t_1");
		assert.ok($("memory-topic-body-t_1"));
		await click("memory-clear");
		assert.ok($("memory-clear-confirm"));
		await render(section("physics"));
		assert.equal($("memory-topic-body-t_1"), null, "the open topic folded");
		assert.equal($("memory-clear-confirm"), null, "the confirmation reset");
		assert.ok($("memory-topic-t_2"));
		assert.equal($("memory-topic-t_1"), null);
		slowDefault = true;
		await render(section("default"));
		await render(section("physics"));
		assert.ok(release, "the default load is pending");
		(release as unknown as () => void)();
		await settle();
		assert.ok($("memory-topic-t_2"), "the late default view did not replace physics");
		assert.equal($("memory-topic-t_1"), null);
	});
});
