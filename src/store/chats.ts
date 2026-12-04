/**
 * ChatStore — the fs JSON adapter (one file per chat in data/chats/).
 *
 * Implements core/ports.ts ChatStore; the record shapes live in
 * core/contracts.ts (ChatRecord/ChatSummary). Idioms: sync fs, tiny
 * records, id-guarded filenames, JSON with tab indentation. Wired in the
 * composition root (src/server/stores.ts); nothing else constructs it.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { PATHS } from "../../config.ts";
import { emit } from "../core/events.ts";
import type { ChatStore } from "../core/ports.ts";
import type { AssistantCheck, ChatRecord, ChatSettings, ChatSummary, ChatTitleSource, ExtractionRunUsage, ImageSnapshot, MemorySnapshot, PlanTree, ProjectInstructionsSnapshot, QuestionAssistEntry, SideChatThread, TurnUsage } from "../core/contracts.ts";
import type { QuestionAttachmentRecords } from "../core/question-attachments.ts";
import { CURRENT_CHAT_VERSION, projectIdOf } from "../core/contracts.ts";
import { canonicalModelRef } from "../core/contracts/claude-code.ts";
import type { LhMessage } from "../core/native-messages.ts";
import { activeProblemOf, danglingQuestionOf } from "../core/native-messages.ts";
import { phaseAt3Lh } from "../core/phases.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";

function chatFile(id: string): string {
	if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error(`Invalid chat id: ${id}`);
	return path.join(/* turbopackIgnore: true */ PATHS.chats, `${id}.json`);
}

/** THE SILENCE LAW (push S6, 2026-10-02): chats-changed announces ONLY
 *  list-SHAPE mutations — createChat, renameChat, deleteChat, moveChat
 *  (below, each emits post-write; setGeneratedTitle is a list-shape write
 *  too and also emits chat-title-changed). The content writers (saveMessages,
 *  appendTurnUsage, appendExtractionUsage, saveSettings, saveTree) are
 *  DELIBERATELY SILENT: saveMessages fires per turn-persist and would
 *  spam the bus, and every list-visible change it causes (title, order,
 *  phase, busy, pendingQuestion) is already announced by turn-started /
 *  turn-settled, which the sidebar refetches on. Silence here is law,
 *  not oversight. */
function createChat(title: string, kind?: "practice" | "intake", projectId?: string): ChatRecord {
	const now = new Date().toISOString();
	const record: ChatRecord = {
		id: `chat_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 8)}`,
		title: title.trim() || "Untitled session",
		titleSource: "prompt",
		createdAt: now,
		updatedAt: now,
		messages: [],
		// Practice sessions carry the marker; teach stays ABSENT (absence
		// reads as teach — pre-practice records never migrate).
		...(kind === "practice" || kind === "intake" ? { kind } : {}),
		// New sessions name their project explicitly; only records written
		// before projects existed lack it (they belong to the default one).
		...(projectId !== undefined ? { projectId } : {}),
	};
	fs.mkdirSync(PATHS.chats, { recursive: true });
	writeChat(record);
	emit("chats-changed", {});
	return { ...record, version: CURRENT_CHAT_VERSION }; // the in-memory twin of what landed on disk
}

/** THE WRITE CHOKE POINT (schema-versioning wave, owner 2026-10-10): every
 *  record persist goes through here and carries the CURRENT version stamp —
 *  lazy migration means existing files only get stamped on their next write.
 *  A future-version guard lives on the read side (getChat). */
function writeChat(record: ChatRecord): void {
	writeFileAtomicSync(chatFile(record.id), JSON.stringify({ ...record, version: CURRENT_CHAT_VERSION }, null, "\t"), { allowInPlaceFallback: true });
}

function getChat(id: string): ChatRecord | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ chatFile(id), "utf-8"));
	} catch {
		return null;
	}
	// Honest refusal (owner ruling 2026-10-10): a record stamped NEWER than
	// this build (the downgrade scenario) reads as absent, never misparsed —
	// the next read-modify-write must not rewrite what it doesn't understand.
	const v = (parsed as { version?: unknown }).version;
	if (typeof v === "number" && v > CURRENT_CHAT_VERSION) {
		console.error(`[chat ${id}] record stamped with schema version ${v} > ${CURRENT_CHAT_VERSION} — this app build is older; refusing to read it`);
		return null;
	}
	const record = parsed as ChatRecord;
	// Old Claude Code alias choices read as the same model's one identity;
	// the next settings write persists it.
	const model = record.settings?.model;
	if (model && typeof model.provider === "string" && typeof model.id === "string") {
		record.settings = { ...record.settings, model: canonicalModelRef(model) };
	}
	return record;
}

function listChats(): ChatSummary[] {
	try {
		fs.mkdirSync(PATHS.chats, { recursive: true });
		return fs
			.readdirSync(/* turbopackIgnore: true */ PATHS.chats)
			.filter((f) => f.endsWith(".json"))
			.map((f) => getChat(f.slice(0, -5)))
			.filter((r): r is ChatRecord => r !== null)
			.map(({ messages, tree, turns, extractions, imageSnapshots: _imageSnapshots, sideChats: _sideChats, questionAssists: _questionAssists, questionAttachments: _questionAttachments, assistantChecks: _assistantChecks, memorySnapshot: _memorySnapshot, projectInstructions: _projectInstructions, ...summary }) => {
				// Per-record isolation (Wave B): a record whose messages fail the
				// projection (e.g. pre-Wave-B UIMessage-format scratch — the
				// zero-back-compat wipe makes these "corrupt") must not blank the
				// whole sidebar — same isolation getChat's per-file catch gives.
				try {
					return {
						// turns and extractions stay out of the list payload (list =
						// summaries; usage aggregates ride the full record, the picker
						// never needs them).
						...summary,
						// Normalized kind: absent record field reads as teach.
						kind: summary.kind ?? "teach",
						// Normalized project: absent reads as the default project.
						projectId: projectIdOf(summary),
						messageCount: messages.length,
						// Record-derived status for the session picker: phase from the
						// transcript's explicit events (probe_done concluded / verdict
						// accepted — docs/archive/probe-teach-split.md §4), pending question
						// from the native dangling-call scan. Wave D: both folds read
						// the NATIVE record (core/phases.ts phaseAt3Lh +
						// native-messages.ts danglingQuestionOf). Liveness (busy) is
						// NOT record-derived — the API route merges it (ChatListItem).
						phase: phaseAt3Lh(messages),
						pendingQuestion: danglingQuestionOf(messages) !== null,
						// Practice: a posed problem with no conclude (the sidebar's
						// "Problem waiting"); false on teaching sessions, which
						// have no problem tool.
						pendingProblem: activeProblemOf(messages) !== null,
					};
				} catch (err) {
					console.error(`[chat ${summary.id}] summary projection failed:`, err);
					return null;
				}
			})
			.filter((s) => s !== null)
			.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	} catch {
		return [];
	}
}

/** Persist the full native message list (the record IS the agent state —
 *  Wave B: replay is state.messages = record.messages). SILENT by the
 *  events law — see the SILENCE LAW comment at createChat. */
function saveMessages(id: string, messages: LhMessage[]): void {
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	// Side-delivery watermarks are part of the appended native entries,
	// so input + updates commit together without mutating thread history.
	record.messages = messages;
	record.updatedAt = new Date().toISOString();
	writeChat(record);
}

/** A synchronous read/merge/write keeps concurrent worker and turn writes from losing snapshots. */
function saveImageSnapshot(id: string, snapshotId: string, image: ImageSnapshot): void {
	if (!/^[a-f0-9]{64}$/.test(snapshotId) || createHash("sha256").update(Buffer.from(image.data, "base64")).digest("hex") !== snapshotId) {
		throw new Error("Invalid image snapshot identity");
	}
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	if (record.imageSnapshots?.[snapshotId]) return;
	record.imageSnapshots = { ...record.imageSnapshots, [snapshotId]: {
		mimeType: image.mimeType, data: image.data, width: image.width, height: image.height,
	} };
	writeChat(record);
}

/** Append one usage entry to the record's turn log — idempotent per
 * turn id: each REQUEST carries its own id, so a replay of the same turn's
 * persist appends once, while continuation turns (which share a response
 *  message id) each keep their usage. */
function appendTurnUsage(id: string, entry: TurnUsage): void {
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	record.turns = record.turns?.some((t) => t.id === entry.id)
		? record.turns
		: [...(record.turns ?? []), entry];
	writeChat(record);
}

/** Append one extraction-run usage entry to the record's extractions
 * log — idempotent per startedAt: a retry that reaches the append twice
 * (abort replays) does not double-count spend. */
function appendExtractionUsage(id: string, entry: ExtractionRunUsage): void {
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	record.extractions = record.extractions?.some((r) => r.startedAt === entry.startedAt)
		? record.extractions
		: [...(record.extractions ?? []), entry];
	writeChat(record);
}

/** Persist the per-chat model/thinking settings — replace-whole (the
 * picker sends the complete object; absent = config defaults). */
function saveSettings(id: string, settings: ChatSettings): void {
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	// Like saveTree: a settings tweak is not conversation activity, so it
	// deliberately does NOT bump updatedAt (sidebar order must not churn).
	record.settings = settings;
	writeChat(record);
}

/** Stamp the birth memory snapshot. Like saveSettings, not conversation
 * activity: updatedAt stays put. */
function saveMemorySnapshot(id: string, snapshot: MemorySnapshot): void {
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	record.memorySnapshot = snapshot;
	writeChat(record);
}

/** Stamp the birth project-instructions snapshot. Silent and not
 * conversation activity, like saveMemorySnapshot. */
function saveProjectInstructions(id: string, snapshot: ProjectInstructionsSnapshot): void {
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	record.projectInstructions = snapshot;
	writeChat(record);
}

/** Move a session to another project: projectId and both frozen snapshots
 * change in one write (an absent snapshot is removed). The graph and
 * folder bookkeeping are the caller's choreography (server/project-move.ts).
 * A list-shape write, so it announces chats-changed; not conversation
 * activity, so updatedAt stays put. */
function moveChat(
	id: string,
	move: { projectId: string; projectInstructions?: ProjectInstructionsSnapshot; memorySnapshot?: MemorySnapshot },
): ChatRecord | null {
	const record = getChat(id);
	if (!record) return null;
	record.projectId = move.projectId;
	if (move.projectInstructions) record.projectInstructions = move.projectInstructions;
	else delete record.projectInstructions;
	if (move.memorySnapshot) record.memorySnapshot = move.memorySnapshot;
	else delete record.memorySnapshot;
	writeChat(record);
	emit("chats-changed", {});
	return record;
}

/** Rename a session (the header's click-to-edit title, 2026-09-17). Like
 * saveSettings, a rename is NOT conversation activity: updatedAt stays put
 * so sidebar order never churns. Same fallback as createChat — the empty
 * string becomes "Untitled session" (the API gate rejects it first; this
 * is the honest floor for any other caller). */
function renameChat(id: string, title: string): ChatRecord {
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	const next = title.trim() || "Untitled session";
	// Only a real change is a rename by hand: opening the rename box and
	// submitting it untouched must not turn off the automatic title.
	if (next !== record.title) {
		record.title = next;
		record.titleSource = "user";
	}
	writeChat(record);
	emit("chats-changed", {});
	return record;
}

/** The title model's write: one synchronous compare-and-set against what the
 * run started from, so a rename (or a second writer) during the model call
 * wins. Not conversation activity: updatedAt stays put. */
function setGeneratedTitle(
	id: string,
	title: string,
	expected: { title: string; titleSource: ChatTitleSource | undefined },
): { status: "written"; record: ChatRecord } | { status: "gone" } | { status: "superseded" } {
	const record = getChat(id);
	if (!record) return { status: "gone" };
	if (record.title !== expected.title || record.titleSource !== expected.titleSource) return { status: "superseded" };
	record.title = title;
	record.titleSource = "generated";
	writeChat(record);
	emit("chats-changed", {});
	emit("chat-title-changed", { chatId: id, title });
	return { status: "written", record };
}

/** Delete the session record file entirely (session-deletion wave 6,
 *  owner 2026-09-22). False when the id is unknown — the route turns that
 *  into a 404. The record's graph traces and jobs are the route's
 *  choreography (core/graph-deletion.ts), not the store's. */
function deleteChat(id: string): boolean {
	try {
		fs.unlinkSync(chatFile(id));
		removeLeftoverTemps(chatFile(id));
		emit("chats-changed", {}); // only a real removal — the present-entry law
		return true;
	} catch {
		return false; // never existed, already deleted, or unreadable — same answer
	}
}

/** Persist the session plan tree (plan tools call this in execute). */
function saveTree(id: string, tree: PlanTree): void {
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	record.tree = tree;
	// Deliberately does NOT bump updatedAt: tree mutations piggyback on the
	// turn's saveMessages, and sidebar ordering shouldn't churn on tree edits.
	writeChat(record);
}

/** Side-question threads (2026-11-02): one synchronous read-modify-write,
 *  so a concurrent turn's saveMessages (which re-reads the record) never
 *  loses a thread and a thread write never loses messages. Null when the
 *  chat is gone (a side answer finishing after session deletion). Silent
 *  and not conversation activity, like saveSettings. */
function updateSideChats(id: string, update: (threads: SideChatThread[]) => SideChatThread[]): SideChatThread[] | null {
	const record = getChat(id);
	if (!record) return null;
	const next = update(record.sideChats ?? []);
	if (next.length > 0) record.sideChats = next;
	else delete record.sideChats;
	writeChat(record);
	return next;
}

/** The question helper's saved calls: the updateSideChats discipline. */
function updateQuestionAssists(id: string, update: (entries: QuestionAssistEntry[]) => QuestionAssistEntry[]): QuestionAssistEntry[] | null {
	const record = getChat(id);
	if (!record) return null;
	const next = update(record.questionAssists ?? []);
	if (next.length > 0) record.questionAssists = next;
	else delete record.questionAssists;
	writeChat(record);
	return next;
}

/** Resolved question attachments: the updateSideChats discipline. */
function updateQuestionAttachments(id: string, update: (records: QuestionAttachmentRecords) => QuestionAttachmentRecords): QuestionAttachmentRecords | null {
	const record = getChat(id);
	if (!record) return null;
	const next = update(record.questionAttachments ?? {});
	if (Object.keys(next).length > 0) record.questionAttachments = next;
	else delete record.questionAttachments;
	writeChat(record);
	return next;
}

/** The teaching assistant's saved checks: the updateSideChats discipline. */
function updateAssistantChecks(id: string, update: (checks: AssistantCheck[]) => AssistantCheck[]): AssistantCheck[] | null {
	const record = getChat(id);
	if (!record) return null;
	const next = update(record.assistantChecks ?? []);
	if (next.length > 0) record.assistantChecks = next;
	else delete record.assistantChecks;
	writeChat(record);
	return next;
}

export const chatStore: ChatStore = {
	createChat,
	getChat,
	listChats,
	saveMessages,
	saveImageSnapshot,
	saveTree,
	saveSettings,
	saveMemorySnapshot,
	saveProjectInstructions,
	moveChat,
	renameChat,
	setGeneratedTitle,
	deleteChat,
	appendTurnUsage,
	appendExtractionUsage,
	updateSideChats,
	updateQuestionAssists,
	updateAssistantChecks,
	updateQuestionAttachments,
};
