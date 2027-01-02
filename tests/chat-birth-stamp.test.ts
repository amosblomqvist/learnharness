/**
 * The BIRTH STAMP (per-session models, owner ruling 2026-09-28): every
 * session owns its model + thinking level from birth — POST /api/chats
 * stamps the newborn chat verbatim from the settings record's STRONG
 * slot, the new-session default. From then on the strong slot never
 * reaches the session again (in-session picks write the session's own
 * record; resolveConversationSpec prefers chat.settings.model).
 *
 * This pin drives the actual route handler (framework-free
 * Request/Response) under an isolated LH_DATA_DIR — the seam must be set
 * before the first import that transitively loads config.ts, so every
 * app-module import is dynamic (the prompt-overrides discipline).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

// ── the seam, BEFORE any config-loading import ──────────────────────────────
const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-birth-stamp-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { POST } = await import("../app/api/chats/route.ts");
const { readSettings, writeSettings } = await import("../src/store/settings.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { sourceOrganizationStore } = await import("../src/store/source-organization.ts");
const { sourceDirectory, SourceOrganizationInputError } = await import("../src/server/source-organization.ts");
const { FolderDeletionPendingError, protectFolderScope } = await import("../src/server/folder-deletion-scope.ts");
const { folderDeletionScope } = await import("../src/core/session-folders.ts");
const { SOURCE_ORGANIZATION_FILE } = await import("../config.ts");

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

function post(title = "teach me the chain rule"): Promise<Response> {
	return POST(new Request("http://test/api/chats", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ title }),
	}));
}

it("POST /api/chats returns and persists the generated title or its existing fallback", async () => {
	const cases = [
		{ prompt: `a${"😀".repeat(40)}`, expected: `a${"😀".repeat(35)}…` },
		{ prompt: `a${"\u0301".repeat(82)}`, expected: "Untitled session" },
	];
	for (const { prompt, expected } of cases) {
		const res = await post(prompt);
		assert.equal(res.status, 200);
		const { id, title } = (await res.json()) as { id: string; title: string };
		assert.equal(title, expected);
		assert.equal(chatStore.getChat(id)?.title, expected);
	}
});

describe("POST /api/chats — the birth stamp", () => {
	it("stamps the newborn verbatim from the strong slot (model + thinking level)", async () => {
		writeSettings({
			version: 1,
			models: {
				strong: {
					model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" },
					thinkingLevel: "low",
				},
			},
		});
		const res = await post();
		assert.equal(res.status, 200);
		const { id } = (await res.json()) as { id: string };
		const record = chatStore.getChat(id);
		assert.ok(record);
		assert.deepEqual(record.settings, {
			model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" },
			thinkingLevel: "low",
		});
	});

	it("no strong slot configured (fresh BYOK boot) → NO stamp; the turn gate refuses downstream", async () => {
		fs.rmSync(path.join(TMP_DATA, "settings.json"), { force: true });
		assert.equal(readSettings(), null);
		const res = await post();
		assert.equal(res.status, 200);
		const { id } = (await res.json()) as { id: string };
		const record = chatStore.getChat(id);
		assert.ok(record);
		assert.equal(record.settings, undefined, "nothing stamped — nothing to lie about");
	});

	it("an unset thinking level rides as-is — the session's level resolves (strong's, then the model's ladder)", async () => {
		writeSettings({
			version: 1,
			models: { strong: { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } } },
		});
		const res = await post();
		const { id } = (await res.json()) as { id: string };
		const record = chatStore.getChat(id);
		assert.ok(record);
		assert.equal(record.settings?.thinkingLevel, undefined);
		assert.deepEqual(record.settings, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
	});

	it("changing the strong slot afterward NEVER touches existing sessions — the stamp is a copy, not a live view", async () => {
		writeSettings({
			version: 1,
			models: { strong: { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" }, thinkingLevel: "low" } },
		});
		const first = (await (await post()).json()) as { id: string };
		writeSettings({
			version: 1,
			models: { strong: { model: { provider: "openai", id: "gpt-6-luna" }, thinkingLevel: "low" } },
		});
		const second = (await (await post()).json()) as { id: string };
		// The pre-change session keeps its stamp; the post-change session
		// carries the new default. This is the regression pin for the
		// reported bug (2026-09-28): both UIs showed the strong slot while
		// every chat ran a fossil stamp.
		const firstRecord = chatStore.getChat(first.id);
		const secondRecord = chatStore.getChat(second.id);
		assert.ok(firstRecord && secondRecord);
		assert.equal(firstRecord.settings?.model?.id, "z-ai/glm-5.3-flash");
		assert.equal(secondRecord.settings?.model?.id, "gpt-6-luna");
	});
});

describe("POST /api/chats — request bodies", () => {
	const postRaw = (body: string): Promise<Response> =>
		POST(new Request("http://test/api/chats", { method: "POST", headers: { "Content-Type": "application/json" }, body }));

	it("a JSON null body is a 400 and creates no chat", async () => {
		const before = chatStore.listChats().length;
		const res = await postRaw("null");
		assert.equal(res.status, 400);
		assert.equal(chatStore.listChats().length, before);
	});

	it("an unparseable body still creates an untitled session", async () => {
		const res = await postRaw("{");
		assert.equal(res.status, 200);
		const { id } = (await res.json()) as { id: string };
		assert.equal(chatStore.getChat(id)?.title, "Untitled session");
	});
});

describe("POST /api/chats — folder placement and rollback", () => {
	const postJson = (payload: Record<string, unknown>): Promise<Response> =>
		POST(new Request("http://test/api/chats", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(payload),
		}));

	it("omitting folderId/folderName does not read source-organization.json even when corrupt", async () => {
		fs.mkdirSync(path.dirname(SOURCE_ORGANIZATION_FILE), { recursive: true });
		fs.writeFileSync(SOURCE_ORGANIZATION_FILE, "{corrupt json");
		try {
			const res = await postJson({ title: "No folder specified" });
			assert.equal(res.status, 200);
			const resNull = await postJson({ title: "Explicit null folder", folderId: null });
			assert.equal(resNull.status, 200);
		} finally {
			fs.rmSync(SOURCE_ORGANIZATION_FILE, { force: true });
		}
	});

	it("rejects both folderId and folderName together and unknown folderId with 400 before creating a chat", async () => {
		const beforeCount = chatStore.listChats().length;
		const both = await postJson({ title: "Conflict", folderId: "f1", folderName: "Biology" });
		assert.equal(both.status, 400);
		const missing = await postJson({ title: "Missing folder", folderId: "does_not_exist" });
		assert.equal(missing.status, 400);
		assert.equal(chatStore.listChats().length, beforeCount, "0 chats created on invalid folder target");
	});

	it("places new chats by folderName (creating or reusing root folder) and by folderId", async () => {
		const r1 = await postJson({ title: "Bio 1", folderName: "Biology" });
		assert.equal(r1.status, 200);
		const c1 = (await r1.json()) as { id: string; folderId?: string };
		const org1 = sourceOrganizationStore.read();
		const bioId = org1.placements[c1.id]?.folderId;
		assert.ok(bioId);
		assert.equal(org1.folders.find((f) => f.id === bioId)?.name, "Biology");

		// Case-insensitive reuse via folderName
		const r2 = await postJson({ title: "Bio 2", folderName: "biology" });
		assert.equal(r2.status, 200);
		const c2 = (await r2.json()) as { id: string };
		const org2 = sourceOrganizationStore.read();
		assert.equal(org2.placements[c2.id]?.folderId, bioId);
		assert.equal(org2.folders.length, org1.folders.length);

		// Explicit folderId placement
		const r3 = await postJson({ title: "Bio 3", folderId: bioId });
		assert.equal(r3.status, 200);
		const c3 = (await r3.json()) as { id: string };
		assert.equal(sourceOrganizationStore.read().placements[c3.id]?.folderId, bioId);
	});

	it("rolls back the created chat via deleteChat when placeChat throws after createChat (0 orphan chats)", async () => {
		const beforeIds = new Set(chatStore.listChats().map((c) => c.id));
		const origPlace = sourceDirectory.placeChat;
		sourceDirectory.placeChat = () => { throw new Error("synthetic disk failure"); };
		try {
			const res = await postJson({ title: "Should rollback", folderName: "Biology" });
			assert.equal(res.status, 500);
			const afterIds = new Set(chatStore.listChats().map((c) => c.id));
			assert.deepEqual(afterIds, beforeIds, "0 orphan chats left on disk after placement failure");
		} finally {
			sourceDirectory.placeChat = origPlace;
		}

		// Also verify 400 rollback when placeChat throws SourceOrganizationInputError (race condition)
		sourceDirectory.placeChat = () => { throw new SourceOrganizationInputError("Folder no longer exists."); };
		try {
			const res = await postJson({ title: "Should rollback 400", folderName: "Biology" });
			assert.equal(res.status, 400);
			const afterIds = new Set(chatStore.listChats().map((c) => c.id));
			assert.deepEqual(afterIds, beforeIds, "0 orphan chats left on disk after 400 race failure");
		} finally {
			sourceDirectory.placeChat = origPlace;
		}
	});

	it("returns 409 folder_deletion_pending from placeChat and POST /api/chats during pending folder deletion with 0 orphan chats", async () => {
		const { createdFolderId: outerId } = sourceDirectory.change({ action: "create-folder", name: "DeletingSubject", parentId: null });
		assert.ok(outerId);
		const { createdFolderId: innerId } = sourceDirectory.change({ action: "create-folder", name: "Week 1", parentId: outerId });
		assert.ok(innerId);
		const scope = folderDeletionScope(sourceDirectory.read(), outerId);
		assert.ok(scope);
		const release = protectFolderScope(outerId, scope);
		const beforeIds = new Set(chatStore.listChats().map((c) => c.id));
		try {
			// Direct placeChat guard
			assert.throws(
				() => sourceDirectory.placeChat("chat_direct_409", { folderId: innerId }),
				(err: unknown) => err instanceof FolderDeletionPendingError && err.status === 409 && err.code === "folder_deletion_pending",
			);
			// Route pre-validation by folderId and folderName refuses before createChat / createBoundPluginSession
			for (const payload of [
				{ title: "Blocked by id", folderId: innerId },
				{ title: "Blocked by root name", folderName: "DeletingSubject" },
			]) {
				const res = await postJson(payload);
				assert.equal(res.status, 409);
				const json = (await res.json()) as { code?: string };
				assert.equal(json.code, "folder_deletion_pending");
			}
			// Route post-create race rollback maps FolderDeletionPendingError -> 409 and deletes the chat
			const origValidate = sourceDirectory.validateChatFolderTarget;
			sourceDirectory.validateChatFolderTarget = () => {};
			try {
				const res = await postJson({ title: "Race during deletion", folderId: innerId });
				assert.equal(res.status, 409);
				const json = (await res.json()) as { code?: string };
				assert.equal(json.code, "folder_deletion_pending");
			} finally {
				sourceDirectory.validateChatFolderTarget = origValidate;
			}
			const afterIds = new Set(chatStore.listChats().map((c) => c.id));
			assert.deepEqual(afterIds, beforeIds, "0 orphan chats created while folder deletion is pending");
		} finally {
			release();
		}
		// Once the folder deletion scope releases, creation into that folder works again
		const okRes = await postJson({ title: "Allowed after release", folderId: innerId });
		assert.equal(okRes.status, 200);
	});
});
