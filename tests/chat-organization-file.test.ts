/**
 * Hanson's fork: pin, archive and project live in <DATA_ROOT>/chat-organization.json
 * (src/store/chat-organization.ts) and are overlaid on reads, so changing one never
 * parses or rewrites the chat's record, while every API answer stays what the old
 * in-record flags gave.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { after, describe, it, mock } from "node:test";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-chat-organization-file-"));
process.env.LH_DATA_DIR = directory;
process.env.LH_AUTH_FILE = path.join(directory, "auth.json");
const { chatStore, setChatOrganization, chatExists } = await import("../src/store/chats.ts");
const { CHAT_ORGANIZATION_FILE, createChatOrganizationStore } = await import("../src/store/chat-organization.ts");
const { projectStore } = await import("../src/store/projects.ts");
const { PATHS } = await import("../config.ts");
const { CURRENT_CHAT_VERSION } = await import("../src/core/contracts.ts");
const route = await import("../app/api/chats/[id]/route.ts");
const listing = await import("../app/api/chats/route.ts");
const projectRoute = await import("../app/api/projects/[id]/route.ts");
after(() => fs.rmSync(directory, { recursive: true, force: true }));

const context = (id: string) => ({ params: Promise.resolve({ id }) });
const put = (id: string, body: unknown) =>
	route.PUT(new Request(`http://test/api/chats/${id}`, { method: "PUT", body: JSON.stringify(body) }), context(id));
const chatPath = (id: string) => path.join(PATHS.chats, `${id}.json`);
const listed = async () => (await (await listing.GET()).json()).chats as Array<Record<string, unknown>>;
const row = async (id: string) => (await listed()).find((chat) => chat.id === id);
const titleAnswer = async (id: string) => (await route.GET(new Request(`http://test/api/chats/${id}?only=title`), context(id))).json();
const organizationFile = () => JSON.parse(fs.readFileSync(CHAT_ORGANIZATION_FILE, "utf-8"));

/** Reads of any chat record file while fn runs. */
async function chatFileReads(fn: () => Promise<void> | void): Promise<number> {
	let reads = 0;
	const realRead = fs.readFileSync;
	const counting = mock.method(fs, "readFileSync", ((target: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
		if (String(target).startsWith(PATHS.chats)) reads++;
		return (realRead as (...args: unknown[]) => unknown)(target, ...rest);
	}) as typeof fs.readFileSync);
	syncBuiltinESMExports();
	try {
		await fn();
	} finally {
		counting.mock.restore();
		syncBuiltinESMExports();
	}
	return reads;
}

function fileState(id: string) {
	const stat = fs.statSync(chatPath(id));
	return { ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs, bytes: fs.readFileSync(chatPath(id), "utf-8") };
}

/** A record written straight to disk, as an older build or the old code left it. */
function writeRecord(id: string, fields: Record<string, unknown>, updatedAt = "2026-11-01T00:00:00.000Z") {
	fs.mkdirSync(PATHS.chats, { recursive: true });
	const record = {
		id,
		title: `Chat ${id}`,
		createdAt: "2026-10-01T00:00:00.000Z",
		updatedAt,
		messages: [{ id: `${id}-u`, role: "user", content: "A question.", timestamp: 1 }],
		...fields,
		version: CURRENT_CHAT_VERSION,
	};
	replaceFile(chatPath(id), JSON.stringify(record, null, "\t"));
}

/** Replace with a new inode, as the app's atomic writes do. */
function replaceFile(file: string, text: string) {
	const temp = `${file}.tmp-test`;
	fs.writeFileSync(temp, text);
	fs.renameSync(temp, file);
}

describe("organization never touches the chat record", () => {
	it("archive, restore, pin and move leave the record file alone and never read it", async () => {
		const first = projectStore.create("Untouched A");
		const chat = chatStore.createChat("Large lesson");
		chatStore.saveMessages(chat.id, [{ id: "u1", role: "user", content: "x".repeat(200_000), timestamp: 1 }]);
		await listed(); // the summary is cached, as in a running server
		const before = fileState(chat.id);
		const reads = await chatFileReads(async () => {
			assert.equal((await put(chat.id, { archived: true })).status, 200); // drops the record from memory
			assert.equal((await row(chat.id))?.archived, true);
			assert.equal((await put(chat.id, { archived: false })).status, 200);
			assert.equal((await put(chat.id, { pinned: true })).status, 200);
			assert.equal((await put(chat.id, { projectId: first.id })).status, 200);
			assert.equal((await put(chat.id, { pinned: false, archived: true, projectId: null })).status, 200);
			const listedRow = await row(chat.id);
			assert.deepEqual([listedRow?.pinned, listedRow?.archived, listedRow?.projectId], [false, true, undefined]);
			setChatOrganization(chat.id, { archived: false, projectId: first.id });
		});
		assert.equal(reads, 0, "no organization change or list read the record");
		assert.deepEqual(fileState(chat.id), before, "bytes, inode and times unchanged");
		const record = chatStore.getChat(chat.id)!;
		assert.deepEqual([record.pinned, record.archived, record.projectId, record.messages.length], [false, false, first.id, 1]);
	});

	it("answers 404 for an unknown chat and 400 for bad bodies, as before", async () => {
		const chat = chatStore.createChat("Bad bodies");
		const missing = await put("chat_missing", { archived: true });
		assert.equal(missing.status, 404);
		assert.deepEqual(await missing.json(), { error: "Not found" });
		assert.equal((await put("chat_missing", { title: "x" })).status, 404);
		assert.equal((await put("../escape", { pinned: true })).status, 404);
		const bad: Array<[unknown, string]> = [
			[{ archived: "yes" }, "Invalid archive state."],
			[{ pinned: 1 }, "Invalid pin state."],
			[{ projectId: "project_missing" }, "Project not found."],
			[{ projectId: 7 }, "Project not found."],
			[{ style: "slow" }, "Invalid teaching style."],
			[{ title: "  " }, "Enter a title."],
			[null, "Invalid chat settings."],
		];
		for (const [body, error] of bad) {
			const response = await put(chat.id, body);
			assert.equal(response.status, 400, JSON.stringify(body));
			assert.deepEqual(await response.json(), { error });
		}
		assert.equal(chatExists(chat.id), true);
		assert.equal(chatExists("chat_missing"), false);
		assert.equal(chatExists("../escape"), false, "an invalid id is not a chat, not a throw");
		assert.throws(() => setChatOrganization("chat_missing", { pinned: true }), /Chat not found/);
	});
});

describe("overlay precedence", () => {
	it("an entry overrides the record's flags; without one the record's flags stand", async () => {
		const project = projectStore.create("Record project");
		writeRecord("chat_overlay_a", { pinned: true, archived: true, projectId: project.id });
		assert.deepEqual(
			[
				chatStore.getChat("chat_overlay_a")!.pinned,
				chatStore.getChat("chat_overlay_a")!.archived,
				chatStore.getChat("chat_overlay_a")!.projectId,
			],
			[true, true, project.id],
			"no entry: the record's flags",
		);
		assert.deepEqual(await titleAnswer("chat_overlay_a"), { title: "Chat chat_overlay_a", archived: true });
		setChatOrganization("chat_overlay_a", { archived: false });
		assert.equal(chatStore.getChat("chat_overlay_a")!.archived, false, "entry says restored");
		assert.equal(chatStore.getChat("chat_overlay_a")!.pinned, true, "fields the entry lacks come from the record");
		assert.equal((await row("chat_overlay_a"))?.archived, false);
		assert.deepEqual(await titleAnswer("chat_overlay_a"), { title: "Chat chat_overlay_a", archived: false });
		setChatOrganization("chat_overlay_a", { projectId: null });
		const record = chatStore.getChat("chat_overlay_a")!;
		assert.equal(Object.hasOwn(record, "projectId"), false, "projectId null removes the record's project");
		assert.equal(Object.hasOwn((await row("chat_overlay_a"))!, "projectId"), false);
		const full = await (await route.GET(new Request("http://test/api/chats/chat_overlay_a"), context("chat_overlay_a"))).json();
		assert.deepEqual([full.pinned, full.archived, Object.hasOwn(full, "projectId")], [true, false, false]);
		const onDisk = JSON.parse(fs.readFileSync(chatPath("chat_overlay_a"), "utf-8"));
		assert.deepEqual([onDisk.archived, onDisk.projectId], [true, project.id], "the record itself was not rewritten");
	});

	it("pinned chats sort first by the overlaid pin, and the cached record is never changed", async () => {
		writeRecord("chat_sort_old", {}, "2026-01-01T00:00:00.000Z");
		writeRecord("chat_sort_new", { pinned: true }, "2026-01-02T00:00:00.000Z");
		const order = async () => (await listed()).map((chat) => chat.id).filter((id) => String(id).startsWith("chat_sort_"));
		assert.deepEqual(await order(), ["chat_sort_new", "chat_sort_old"]);
		const cached = chatStore.getChat("chat_sort_new")!;
		setChatOrganization("chat_sort_new", { pinned: false });
		setChatOrganization("chat_sort_old", { pinned: true });
		assert.deepEqual(await order(), ["chat_sort_old", "chat_sort_new"]);
		assert.equal(cached.pinned, true, "a record handed out earlier is not changed in place");
		assert.equal(chatStore.getChat("chat_sort_new")!.pinned, false);
	});
});

describe("rollback safety", () => {
	it("the next ordinary record write stores the current flags in the record", () => {
		const project = projectStore.create("Rollback project");
		const chat = chatStore.createChat("Rollback");
		setChatOrganization(chat.id, { pinned: true, archived: true, projectId: project.id });
		assert.equal(JSON.parse(fs.readFileSync(chatPath(chat.id), "utf-8")).archived, undefined, "organization alone leaves the record");
		chatStore.saveMessages(chat.id, [{ id: "u1", role: "user", content: "More work.", timestamp: 1 }]);
		let onDisk = JSON.parse(fs.readFileSync(chatPath(chat.id), "utf-8"));
		assert.deepEqual([onDisk.pinned, onDisk.archived, onDisk.projectId], [true, true, project.id]);
		setChatOrganization(chat.id, { archived: false, projectId: null });
		chatStore.saveSettings(chat.id, { thinkingLevel: "high" } as never);
		onDisk = JSON.parse(fs.readFileSync(chatPath(chat.id), "utf-8"));
		assert.deepEqual([onDisk.pinned, onDisk.archived, Object.hasOwn(onDisk, "projectId")], [true, false, false]);
		assert.deepEqual(chatStore.getChat(chat.id)!.settings, { thinkingLevel: "high" });
	});

	it("cram style still lives in the record, beside the flags", () => {
		const chat = chatStore.createChat("Cram");
		setChatOrganization(chat.id, { pinned: true, style: "cram" });
		const onDisk = JSON.parse(fs.readFileSync(chatPath(chat.id), "utf-8"));
		assert.deepEqual([onDisk.style, onDisk.pinned], ["cram", true]);
		setChatOrganization(chat.id, { style: null });
		assert.equal(Object.hasOwn(chatStore.getChat(chat.id)!, "style"), false);
		assert.equal(chatStore.getChat(chat.id)!.pinned, true);
	});
});

describe("a missing, corrupt or foreign organization file", () => {
	it("falls back to the record's flags, and the next organization write heals the file", async () => {
		writeRecord("chat_corrupt", { pinned: true, archived: true });
		setChatOrganization("chat_corrupt", { pinned: false, archived: false });
		assert.equal((await row("chat_corrupt"))?.archived, false);
		const foreign: string[] = [
			"{ not json",
			"[]",
			"null",
			JSON.stringify({ version: 2, chats: { chat_corrupt: { pinned: false, archived: false } } }),
			JSON.stringify({ version: 1, chats: [] }),
			JSON.stringify({ version: 1, chats: { chat_corrupt: { pinned: "no", archived: 0, projectId: 5, extra: true } } }),
			JSON.stringify({ version: 1, chats: { "chat corrupt": { archived: false }, "../chat_corrupt": { archived: false } } }),
		];
		for (const text of foreign) {
			replaceFile(CHAT_ORGANIZATION_FILE, text);
			const listedRow = await row("chat_corrupt");
			assert.deepEqual([listedRow?.pinned, listedRow?.archived], [true, true], text);
			assert.deepEqual([chatStore.getChat("chat_corrupt")!.pinned, chatStore.getChat("chat_corrupt")!.archived], [true, true], text);
		}
		fs.rmSync(CHAT_ORGANIZATION_FILE);
		assert.equal((await row("chat_corrupt"))?.archived, true, "missing file");
		replaceFile(CHAT_ORGANIZATION_FILE, "{ not json");
		setChatOrganization("chat_corrupt", { archived: false });
		assert.deepEqual(organizationFile(), { version: 1, chats: { chat_corrupt: { archived: false } } });
		assert.deepEqual([(await row("chat_corrupt"))?.pinned, (await row("chat_corrupt"))?.archived], [true, false]);
	});

	it("keeps ids like __proto__ as plain entries", () => {
		const file = path.join(directory, "proto-organization.json");
		const store = createChatOrganizationStore(file);
		store.update("__proto__", { pinned: true });
		store.update("constructor", { archived: true });
		assert.deepEqual(store.entry("__proto__"), { pinned: true });
		assert.deepEqual(store.entry("constructor"), { archived: true });
		assert.equal(store.entry("toString"), undefined);
		const again = createChatOrganizationStore(file);
		assert.deepEqual(again.entry("__proto__"), { pinned: true });
		assert.throws(() => store.update("../x", { pinned: true }), /Invalid chat id/);
	});
});

describe("two server processes on one data folder", () => {
	it("two organization stores on one file see each other's writes at once", () => {
		const file = path.join(directory, "shared-organization.json");
		const a = createChatOrganizationStore(file);
		const b = createChatOrganizationStore(file);
		assert.equal(b.entry("chat_x"), undefined);
		a.update("chat_x", { archived: true });
		assert.deepEqual(b.entry("chat_x"), { archived: true });
		b.update("chat_x", { pinned: true });
		assert.deepEqual(a.entry("chat_x"), { archived: true, pinned: true });
		b.update("chat_x", { projectId: null });
		assert.deepEqual(a.entry("chat_x"), { archived: true, pinned: true, projectId: null });
		a.remove("chat_x");
		assert.equal(b.entry("chat_x"), undefined);
	});

	it("two chat stores (each with its own caches) see each other's organization changes", async () => {
		const specifier = "../src/store/chats.ts?second=1"; // a second module instance: its own caches, as in another process
		const other = (await import(specifier)) as typeof import("../src/store/chats.ts");
		assert.notEqual(other.chatStore, chatStore, "a separate module instance");
		const chat = chatStore.createChat("Shared");
		assert.equal(other.chatStore.listChats().find((c) => c.id === chat.id)?.archived, undefined);
		setChatOrganization(chat.id, { archived: true });
		assert.equal(other.chatStore.listChats().find((c) => c.id === chat.id)?.archived, true);
		assert.equal(other.chatStore.getChat(chat.id)!.archived, true);
		other.setChatOrganization(chat.id, { archived: false, pinned: true });
		assert.equal(chatStore.listChats().find((c) => c.id === chat.id)?.archived, false);
		assert.equal(chatStore.getChat(chat.id)!.pinned, true);
	});
});

describe("deletion", () => {
	it("deleting a chat removes its entry", () => {
		const chat = chatStore.createChat("Doomed");
		setChatOrganization(chat.id, { pinned: true });
		assert.ok(Object.hasOwn(organizationFile().chats, chat.id));
		assert.equal(chatStore.deleteChat(chat.id), true);
		assert.equal(Object.hasOwn(organizationFile().chats, chat.id), false);
	});

	it("deleting a project unassigns its chats without rewriting or reading any chat file", async () => {
		const doomed = projectStore.create("Doomed project");
		const kept = projectStore.create("Kept project");
		const ids = ["Doomed one", "Doomed two", "Doomed archived"].map((title) => chatStore.createChat(title).id);
		const elsewhere = chatStore.createChat("Elsewhere").id;
		writeRecord("chat_doomed_in_record", { projectId: doomed.id });
		for (const id of ids) setChatOrganization(id, { projectId: doomed.id });
		setChatOrganization(ids[2]!, { archived: true });
		setChatOrganization(elsewhere, { projectId: kept.id });
		await listed();
		const all = [...ids, elsewhere, "chat_doomed_in_record"];
		const before = all.map(fileState);
		const reads = await chatFileReads(async () => {
			assert.equal(
				(await projectRoute.DELETE!(new Request("http://test/api", { method: "DELETE" }), context(doomed.id))).status,
				200,
			);
			const rows = await listed();
			for (const id of [...ids, "chat_doomed_in_record"])
				assert.equal(Object.hasOwn(rows.find((chat) => chat.id === id)!, "projectId"), false, id);
			assert.equal(rows.find((chat) => chat.id === elsewhere)?.projectId, kept.id);
			assert.equal(rows.find((chat) => chat.id === ids[2])?.archived, true);
		});
		assert.equal(reads, 0);
		assert.deepEqual(all.map(fileState), before, "no chat file was rewritten");
	});
});

/** Deterministic pseudo-random numbers (mulberry32). */
function random(seed: number) {
	return () => {
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), seed | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

describe("parity with the old in-record flags", () => {
	it("random organization operations give the same API answers as applying them inside the records", async () => {
		const projectA = projectStore.create("Parity A");
		const projectB = projectStore.create("Parity B");
		const ids = ["chat_parity_0", "chat_parity_1", "chat_parity_2", "chat_parity_3", "chat_parity_4"];
		const seeds: Array<Record<string, unknown>> = [
			{},
			{ pinned: true },
			{ archived: true, projectId: projectA.id },
			{ projectId: projectB.id, pinned: false },
			{ archived: false },
		];
		ids.forEach((id, index) => writeRecord(id, seeds[index]!, `2026-11-0${index + 1}T00:00:00.000Z`));
		const next = random(20261130);
		const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
		type Op =
			| { kind: "put"; id: string; body: Record<string, unknown> }
			| { kind: "write"; id: string }
			| { kind: "deleteProject"; projectId: string };
		const bodies = (): Record<string, unknown> => {
			const body: Record<string, unknown> = {};
			const fields = pick([
				["archived"],
				["pinned"],
				["projectId"],
				["pinned", "archived"],
				["archived", "projectId"],
				["pinned", "archived", "projectId"],
				["title"],
				["bad"],
			]);
			for (const field of fields) {
				if (field === "archived" || field === "pinned") body[field] = next() < 0.5;
				if (field === "projectId") body.projectId = pick([projectA.id, projectB.id, null]);
				if (field === "title") body.title = `Renamed ${Math.floor(next() * 1000)}`;
				if (field === "bad") Object.assign(body, pick([{ archived: "yes" }, { pinned: 0 }, { projectId: "project_missing" }]));
			}
			return body;
		};
		const ops: Op[] = [];
		for (let i = 0; i < 60; i++) {
			const roll = next();
			if (roll < 0.8) ops.push({ kind: "put", id: pick([...ids, "chat_parity_missing"]), body: bodies() });
			else ops.push({ kind: "write", id: pick(ids) });
		}
		ops.push({ kind: "deleteProject", projectId: projectA.id });
		for (let i = 0; i < 10; i++) ops.push({ kind: "put", id: pick(ids), body: bodies() });

		const observe = async () => {
			const chats = (await listed()).filter((chat) => ids.includes(String(chat.id)));
			const records: unknown[] = [];
			for (const id of ids) {
				records.push(await (await route.GET(new Request(`http://test/api/chats/${id}`), context(id))).json());
				records.push(await titleAnswer(id));
			}
			const projects: unknown[] = [];
			for (const id of [projectA.id, projectB.id]) {
				const response = await projectRoute.GET(new Request(`http://test/api/projects/${id}`), context(id));
				const view = await response.json();
				projects.push({ status: response.status, view, chats: chats.filter((chat) => chat.projectId === id).length });
			}
			return { chats, records, projects };
		};

		const snapshot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-parity-snapshot-"));
		const projectsDir = path.join(PATHS.data, "projects");
		const parityFiles = () => ids.map((id) => `${id}.json`);
		for (const file of parityFiles()) fs.copyFileSync(path.join(PATHS.chats, file), path.join(snapshot, file));
		fs.cpSync(projectsDir, path.join(snapshot, "projects"), { recursive: true });
		const organizationBefore = fs.existsSync(CHAT_ORGANIZATION_FILE) ? fs.readFileSync(CHAT_ORGANIZATION_FILE, "utf-8") : null;
		const restore = () => {
			for (const file of parityFiles())
				replaceFile(path.join(PATHS.chats, file), fs.readFileSync(path.join(snapshot, file), "utf-8"));
			fs.rmSync(projectsDir, { recursive: true, force: true });
			fs.cpSync(path.join(snapshot, "projects"), projectsDir, { recursive: true });
			// The reference has no organization entries for these chats.
			if (organizationBefore === null) fs.rmSync(CHAT_ORGANIZATION_FILE, { force: true });
			else replaceFile(CHAT_ORGANIZATION_FILE, organizationBefore);
		};
		const write = (id: string) => chatStore.saveSettings(id, { thinkingLevel: "medium" } as never);

		// The new code, through the real routes.
		const actual: unknown[] = [];
		restore();
		actual.push(await observe());
		for (const op of ops) {
			let answer: unknown = null;
			if (op.kind === "put") {
				const response = await put(op.id, op.body);
				answer = { status: response.status, body: await response.json() };
			} else if (op.kind === "write") write(op.id);
			else
				assert.equal(
					(await projectRoute.DELETE!(new Request("http://test/api", { method: "DELETE" }), context(op.projectId))).status,
					200,
				);
			actual.push({ answer, observed: await observe() });
		}

		// The reference: the old way, each flag written into the chat's record.
		const expected: unknown[] = [];
		restore();
		const inRecord = (id: string, edit: (record: Record<string, unknown>) => void) => {
			const record = JSON.parse(fs.readFileSync(chatPath(id), "utf-8"));
			edit(record);
			replaceFile(chatPath(id), JSON.stringify({ ...record, version: CURRENT_CHAT_VERSION }, null, "\t"));
		};
		const projectsAlive = new Set([projectA.id, projectB.id]);
		expected.push(await observe());
		for (const op of ops) {
			let answer: unknown = null;
			if (op.kind === "put") {
				const { id, body } = op;
				if (!ids.includes(id)) answer = { status: 404, body: { error: "Not found" } };
				else if (body.pinned !== undefined && typeof body.pinned !== "boolean")
					answer = { status: 400, body: { error: "Invalid pin state." } };
				else if (body.archived !== undefined && typeof body.archived !== "boolean")
					answer = { status: 400, body: { error: "Invalid archive state." } };
				else if (body.projectId !== undefined && body.projectId !== null && !projectsAlive.has(String(body.projectId)))
					answer = { status: 400, body: { error: "Project not found." } };
				else {
					if (body.title !== undefined) chatStore.renameChat(id, String(body.title));
					inRecord(id, (record) => {
						if (body.pinned !== undefined) record.pinned = body.pinned;
						if (body.archived !== undefined) record.archived = body.archived;
						if (body.projectId === null) delete record.projectId;
						else if (body.projectId !== undefined) record.projectId = body.projectId;
					});
					answer = { status: 200, body: { ok: true } };
				}
			} else if (op.kind === "write") write(op.id);
			else {
				for (const id of ids)
					if (JSON.parse(fs.readFileSync(chatPath(id), "utf-8")).projectId === op.projectId)
						inRecord(id, (record) => delete record.projectId);
				projectStore.remove(op.projectId);
				projectsAlive.delete(op.projectId);
			}
			expected.push({ answer, observed: await observe() });
		}
		fs.rmSync(snapshot, { recursive: true, force: true });

		assert.equal(actual.length, expected.length);
		for (let step = 0; step < actual.length; step++)
			assert.deepEqual(actual[step], expected[step], `after ${step === 0 ? "nothing" : JSON.stringify(ops[step - 1])}`);
		// The operations must have exercised every kind of change.
		const puts = ops.filter((op): op is Extract<Op, { kind: "put" }> => op.kind === "put").map((op) => op.body);
		for (const key of ["archived", "pinned", "projectId", "title"])
			assert.ok(
				puts.some((body) => key in body),
				key,
			);
		assert.ok(puts.some((body) => body.projectId === null));
	});
});
