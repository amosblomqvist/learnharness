import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { renderWithInteractionLayers } from "./interaction-layer-render.tsx";

const data = mkdtempSync(path.join(os.tmpdir(), "lh-quick-notes-"));
process.env.LH_DATA_DIR = data;
process.env.LH_AUTH_FILE = path.join(data, "auth.json");

const { chatStore } = await import("../src/store/chats.ts");
const { createNotesAgent } = await import("../src/agent/teacher-agent.ts");
const { setFileAccessPolicy } = await import("../src/agent/tools/file-access.ts");
const { sessionMarkdown } = await import("../src/core/session-markdown.ts");
const { newUserMessage } = await import("../src/core/native-messages.ts");
const { buildSessionTree } = await import("../src/core/session-folders.ts");
const { POST } = await import("../app/api/chats/route.ts");
const { GET: exportMarkdown } = await import("../app/api/chats/[id]/markdown/route.ts");
const { POST: extractCoverage } = await import("../app/api/graph/coverage/extract/route.ts");
const { DraftShell, NewSessionModeBar, startDraftSession } = await import("../components/new-session.tsx");

after(() => {
	setFileAccessPolicy(() => ({ restricted: false, folders: [] }));
	rmSync(data, { recursive: true, force: true });
});

describe("Quick revision notes", () => {
	it("creates notes sessions, runs immediate generation + follow-up, and exports clean Markdown while preserving legacy kinds", async () => {
		const res = await POST(
			new Request("http://localhost/api/chats", {
				method: "POST",
				body: JSON.stringify({ title: "Vectors", kind: "notes" }),
			}),
		);
		assert.equal(res.status, 200);
		const { id } = (await res.json()) as { id: string };
		assert.equal(chatStore.getChat(id)?.kind, "notes");
		assert.equal(chatStore.listChats().find((c) => c.id === id)?.kind, "notes");

		const legacy = chatStore.createChat("Legacy");
		const legacyPath = path.join(data, "chats", `${legacy.id}.json`);
		const legacyRecord = JSON.parse(readFileSync(legacyPath, "utf8")) as Record<string, unknown>;
		delete legacyRecord.kind;
		delete legacyRecord.version;
		writeFileSync(legacyPath, JSON.stringify(legacyRecord));
		assert.equal(chatStore.getChat(legacy.id)?.kind, undefined);
		assert.equal(chatStore.listChats().find((c) => c.id === legacy.id)?.kind, "teach");

		const practice = chatStore.createChat("Practice", "practice");
		assert.equal(chatStore.getChat(practice.id)?.kind, "practice");

		const sheet = "## Dot product\n\n$u \\cdot v$\n\n```mermaid\ngraph LR\nA-->B\n```\n\n```python\nprint(1)\n```\n\n## Rapid recap\n- Combine components\n- Check dimensions\n- Check signs";
		const faux = createFauxCore({});
		faux.setResponses([
			fauxAssistantMessage([fauxText(sheet)]),
			fauxAssistantMessage([fauxText("A scalar is a single number.")]),
		]);
		const agent = createNotesAgent(
			{ chatId: id, chatStore, jobStore: {} as never, spawn: () => {}, searchAvailable: () => false },
			{ chatId: id, engine: { model: faux.getModel(), streamFn: faux.streamSimple } },
		);
		assert.match(agent.state.systemPrompt, /Immediately answer/);
		assert.match(agent.state.systemPrompt, /bounded offset\/limit/);
		assert.doesNotMatch(agent.state.systemPrompt, /install understanding/);
		assert.ok(!agent.state.tools.some((t) => ["quiz", "ask_user_question", "probe_done", "plan_init", "problem", "conclude"].includes(t.name)));
		for (const toolName of ["read", "ls", "find", "grep", "show_image", "pdf"]) {
			assert.ok(agent.state.tools.some((t) => t.name === toolName), `expected tool ${toolName}`);
		}

		await agent.prompt("Vectors\n\nRevision density: Cheat Sheet");
		assert.ok(agent.state.messages.some((m) => m.role === "assistant"));
		await agent.prompt("What is a scalar?");
		const messages = agent.state.messages.map((m, i) => ({ ...m, id: `notes_${i}` }));
		chatStore.saveMessages(id, messages as unknown as import("../src/core/native-messages.ts").LhMessage[]);

		const exported = await exportMarkdown(
			new Request(`http://localhost/api/chats/${id}/markdown`),
			{ params: Promise.resolve({ id }) },
		);
		const markdown = await exported.text();
		assert.ok(markdown.includes(sheet));
		assert.match(markdown, /A scalar is a single number/);
		assert.doesNotMatch(markdown, /### (Teacher|Learner)/);
		assert.equal(sessionMarkdown([newUserMessage("topic")], { notes: true }), "");

		const legacyExport = await exportMarkdown(
			new Request(`http://localhost/api/chats/${legacy.id}/markdown`),
			{ params: Promise.resolve({ id: legacy.id }) },
		);
		assert.equal(legacyExport.status, 200);
		assert.equal(await legacyExport.text(), "# Legacy");
	});

	it("respects the global file policy with bounded source reads and retains context on reopen", async () => {
		const allowedDir = mkdtempSync(path.join(data, "allowed-"));
		const deniedDir = mkdtempSync(path.join(data, "denied-"));
		const sourcePath = path.join(allowedDir, "lecture.md");
		const deniedPath = path.join(deniedDir, "secret.md");
		writeFileSync(sourcePath, Array.from({ length: 3000 }, (_, i) => `Lecture line ${i + 1}`).join("\n"));
		writeFileSync(deniedPath, "Outside allowed folders");

		setFileAccessPolicy(() => ({ restricted: true, folders: [allowedDir] }));
		try {
			const created = await POST(
				new Request("http://localhost/api/chats", {
					method: "POST",
					body: JSON.stringify({ title: "Vectors — Cheat Sheet", kind: "notes" }),
				}),
			);
			assert.equal(created.status, 200);
			const { id } = (await created.json()) as { id: string };
			const ctx = { chatId: id, chatStore, jobStore: {} as never, spawn: () => {}, searchAvailable: () => false };
			const faux = createFauxCore({});
			const sheet = "## Vectors\n\nA vector has magnitude and direction.\n\n## Rapid recap\n- Magnitude\n- Direction\n- Components";
			faux.setResponses([
				fauxAssistantMessage([fauxToolCall("ls", { path: allowedDir, limit: 10 })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxToolCall("read", { path: sourcePath, offset: 1, limit: 3 })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxToolCall("read", { path: deniedPath, offset: 1, limit: 3 })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText(sheet)]),
			]);
			const agent = createNotesAgent(ctx, { chatId: id, engine: { model: faux.getModel(), streamFn: faux.streamSimple } });
			await agent.prompt("Vectors — Cheat Sheet");
			const results = agent.state.messages.filter((m) => m.role === "toolResult");
			assert.equal(results.length, 3);
			assert.equal(results[0]?.isError, false);
			assert.equal(results[1]?.isError, false);
			assert.equal(results[2]?.isError, true, "global file access policy denies reading outside allowed folders");
			const listing = JSON.stringify(results.find((m) => m.toolName === "ls")?.content);
			assert.ok(listing.includes("lecture.md"));
			const read = results.find((m) => m.toolName === "read" && !m.isError);
			assert.equal(read?.details, "Lecture line 1\nLecture line 2\nLecture line 3\n\n[2997 more lines in file. Use offset=4 to continue.]");

			const persisted = agent.state.messages.map((m, i) => ({ ...m, id: `source_notes_${i}` })) as unknown as import("../src/core/native-messages.ts").LhMessage[];
			chatStore.saveMessages(id, persisted);
			const reopened = chatStore.getChat(id)!;

			const followup = createFauxCore({});
			followup.setResponses([
				(context) => {
					assert.ok(JSON.stringify(context.messages).includes(sheet.replaceAll("\n", "\\n")), "the resumed model receives the generated notes");
					return fauxAssistantMessage([fauxText("For example, (3, 4) has magnitude 5.")]);
				},
			]);
			const resumed = createNotesAgent(ctx, { chatId: id, messages: reopened.messages, engine: { model: followup.getModel(), streamFn: followup.streamSimple } });
			await resumed.prompt("Go deeper with a worked example.");
			chatStore.saveMessages(
				id,
				resumed.state.messages.map((m, i) => ({ ...m, id: `resumed_notes_${i}` })) as unknown as import("../src/core/native-messages.ts").LhMessage[],
			);

			const exported = await exportMarkdown(
				new Request(`http://localhost/api/chats/${id}/markdown`),
				{ params: Promise.resolve({ id }) },
			);
			assert.equal(exported.status, 200);
			assert.match(exported.headers.get("content-disposition")!, /attachment; filename=/);
			const markdown = await exported.text();
			assert.ok(markdown.includes(sheet));
			assert.match(markdown, /magnitude 5/);
			assert.doesNotMatch(markdown, /Lecture line|more lines in file|### Tool|### Learner|### Teacher/);
		} finally {
			setFileAccessPolicy(() => ({ restricted: false, folders: [] }));
		}
	});

	it("preserves Claude send_to_user delivery and clean export for notes agents", async () => {
		const created = chatStore.createChat("Claude Notes", "notes");
		const faux = createFauxCore({});
		const claudeModel = { ...faux.getModel(), provider: "anthropic", id: "claude-sonnet-4-5" };
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("send_to_user", { message: "## Claude sheet\n\nDirect explanation." })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxText("")]),
		]);
		const agent = createNotesAgent(
			{ chatId: created.id, chatStore, jobStore: {} as never, spawn: () => {}, searchAvailable: () => false },
			{ chatId: created.id, engine: { model: claudeModel, streamFn: faux.streamSimple } },
		);
		assert.ok(agent.state.tools.some((t) => t.name === "send_to_user"));
		await agent.prompt("Summarize limits");
		const md = sessionMarkdown(
			agent.state.messages.map((m, i) => ({ ...m, id: `claude_${i}` })) as unknown as import("../src/core/native-messages.ts").LhMessage[],
			{ title: created.title, anchors: false, notes: true },
		);
		assert.ok(md.includes("## Claude sheet"));
		assert.doesNotMatch(md, /### Teacher/);
	});

	it("excludes notes and practice sessions from manual coverage extraction", async () => {
		const notesChat = chatStore.createChat("Notes coverage check", "notes");
		const practiceChat = chatStore.createChat("Practice coverage check", "practice");
		for (const chat of [notesChat, practiceChat]) {
			const res = await extractCoverage(
				new Request("http://localhost/api/graph/coverage/extract", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ chatId: chat.id }),
				}),
			);
			assert.equal(res.status, 400);
		}
	});

	it("renders notes mode/density controls, starts notes drafts, and stays visible in sidebar All filter", async () => {
		const storageMap = new Map<string, string>();
		const prevStorage = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
		Object.defineProperty(globalThis, "sessionStorage", {
			configurable: true,
			value: {
				getItem: (k: string) => storageMap.get(k) ?? null,
				setItem: (k: string, v: string) => { storageMap.set(k, v); },
				removeItem: (k: string) => { storageMap.delete(k); },
			},
		});
		try {
			let sentBody: Record<string, unknown> | null = null;
			const f = (async (_url: string, init?: RequestInit) => {
				sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
				return new Response(JSON.stringify({ id: "c_notes_draft" }), { status: 200 });
			}) as unknown as typeof fetch;
			const target = await startDraftSession("Linear maps\n\nRevision density: Exam Cram", f, "notes");
			assert.equal(target, "/chat/c_notes_draft");
			assert.deepEqual(sentBody, { title: "Linear maps\n\nRevision density: Exam Cram", kind: "notes" });
		} finally {
			if (prevStorage) Object.defineProperty(globalThis, "sessionStorage", prevStorage);
			else Reflect.deleteProperty(globalThis, "sessionStorage");
		}

		const draftHtml = renderWithInteractionLayers(
			React.createElement(DraftShell, {
				busy: false,
				text: "",
				onChange: () => {},
				onSend: () => {},
				mode: "notes",
			}),
		);
		assert.ok(draftHtml.includes("Quick revision notes"));
		assert.ok(draftHtml.includes("What topic should the revision sheet cover?"));

		const modeBarNotes = renderToStaticMarkup(
			React.createElement(NewSessionModeBar, {
				mode: "notes",
				density: "Structured Summary",
				onModeChange: () => {},
				onDensityChange: () => {},
			}),
		);
		assert.ok(modeBarNotes.includes('aria-label="Session mode"'));
		assert.ok(modeBarNotes.includes('aria-label="Notes density"'));
		assert.ok(modeBarNotes.includes("Cheat Sheet"));
		assert.ok(modeBarNotes.includes("Structured Summary"));
		assert.ok(modeBarNotes.includes("Exam Cram"));

		const modeBarTeach = renderToStaticMarkup(
			React.createElement(NewSessionModeBar, {
				mode: "teach",
				density: "Structured Summary",
				onModeChange: () => {},
				onDensityChange: () => {},
			}),
		);
		assert.ok(modeBarTeach.includes('aria-label="Session mode"'));
		assert.ok(!modeBarTeach.includes('aria-label="Notes density"'));

		const sessions = [
			{ id: "c_t", title: "Teach topic", kind: "teach" as const, updatedAt: "2026-12-01T00:00:00.000Z" },
			{ id: "c_p", title: "Practice topic", kind: "practice" as const, updatedAt: "2026-12-01T00:01:00.000Z" },
			{ id: "c_n", title: "Notes topic", kind: "notes" as const, updatedAt: "2026-12-01T00:02:00.000Z" },
		];
		const allRows = buildSessionTree(sessions, undefined, { query: "" });
		assert.deepEqual(
			allRows.map((r) => (r.type === "session" ? r.session.id : r.folder.id)),
			["c_n", "c_p", "c_t"],
		);
		const teachRows = buildSessionTree(sessions, undefined, { query: "", include: (s) => (s.kind ?? "teach") === "teach" });
		assert.deepEqual(
			teachRows.map((r) => (r.type === "session" ? r.session.id : r.folder.id)),
			["c_t"],
		);
	});
});
