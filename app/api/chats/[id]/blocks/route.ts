/**
 * POST /api/chats/:id/blocks — EDIT ONE MARKDOWN BLOCK IN A STORED ASSISTANT
 * MESSAGE (owner-approved manual transcript correction).
 *
 * Body (JSON):
 *   {
 *     messageId: string,       // the stored assistant message's record id
 *     contentIndex: number,    // which text content block of that message
 *     kind: "code" | "mermaid" | "display-math" | "inline-math",
 *     index: number,           // which block of that kind inside the text
 *     expectedSource: string,  // the source the client rendered (CAS guard)
 *     source: string           // the replacement block source
 *   }
 *
 * WHY THIS WRITES THE RECORD: the stored native message content IS the
 * model-facing history (Wave B: replay is state.messages = record.messages),
 * so an edit is a real history change, never a display override. Persisting
 * through ChatStore.saveMessages also invalidates the Antigravity resume
 * reference whenever the synchronized prefix changed — the next turn then
 * rebuilds context from the edited record instead of trusting a stale native
 * session. updatedAt is deliberately preserved ({ preserveUpdatedAt: true }):
 * a manual correction is not conversation activity and must not reorder the
 * sidebar. No chats-changed event fires (content writers are silent by the
 * events law); record-changed tells other surfaces the transcript moved.
 *
 * WHY BUSY IS REJECTED: a running turn (or an in-flight compaction) owns the
 * record and the native session. Admitting an edit mid-flight would race the
 * turn's own saveMessages write and could split the prefix the native
 * settlement verifies — so the edit is a retryable 409 until the chat idles.
 *
 * Response: 200 { ok: true, messages } — the durable record projected exactly
 * like GET /api/chats/[id] (the client's own post-edit truth). 400 invalid
 * body/block, 404 unknown chat or message, 409 stale/foreign target or busy
 * chat, 500 write failure.
 */
import { emit, replaceEditableMarkdownBlock, type EditableMarkdownBlockKind, type LhMessage } from "@/src/core";
import { compactionInFlight, getChat, isTurnRunning, projectNativePoseMessages, stores } from "@/src/server";

/** Replacement/`expectedSource` ceiling. A Markdown block is teaching prose
 *  or code; anything this large is not a block edit and must not be written
 *  into the model's history. */
const MAX_SOURCE_CHARS = 200_000;

const KINDS: readonly EditableMarkdownBlockKind[] = ["code", "mermaid", "display-math", "inline-math"];

interface BlockEditBody {
	messageId: string;
	contentIndex: number;
	kind: EditableMarkdownBlockKind;
	index: number;
	expectedSource: string;
	source: string;
}

function asObject(value: unknown): Record<string, unknown> | null {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** Defensive schema gate: a malformed body is a 400, never a partial write. */
function parseBody(value: unknown): { ok: true; body: BlockEditBody } | { ok: false; error: string } {
	const raw = asObject(value);
	if (!raw) return { ok: false, error: "Expected a JSON object body" };
	const { messageId, contentIndex, kind, index, expectedSource, source } = raw;
	if (typeof messageId !== "string" || messageId.length === 0) return { ok: false, error: "messageId must be a non-empty string" };
	if (typeof contentIndex !== "number" || !Number.isSafeInteger(contentIndex) || contentIndex < 0) {
		return { ok: false, error: "contentIndex must be a non-negative integer" };
	}
	if (typeof kind !== "string" || !KINDS.includes(kind as EditableMarkdownBlockKind)) {
		return { ok: false, error: `kind must be one of ${KINDS.join(", ")}` };
	}
	if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0) {
		return { ok: false, error: "index must be a non-negative integer" };
	}
	if (typeof expectedSource !== "string") return { ok: false, error: "expectedSource must be a string" };
	if (typeof source !== "string") return { ok: false, error: "source must be a string" };
	if (source.length > MAX_SOURCE_CHARS) return { ok: false, error: `source must be at most ${MAX_SOURCE_CHARS} characters` };
	if (expectedSource.length > MAX_SOURCE_CHARS) return { ok: false, error: `expectedSource must be at most ${MAX_SOURCE_CHARS} characters` };
	return { ok: true, body: { messageId, contentIndex, kind: kind as EditableMarkdownBlockKind, index, expectedSource, source } };
}

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
	const { id } = await ctx.params;
	// Existence first (404), then the body gate (400). The body read awaits,
	// so the record is re-read below before any decision is made.
	if (!getChat(id)) return Response.json({ error: "Unknown chat" }, { status: 404 });

	const parsed = parseBody(await req.json().catch(() => null));
	if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });
	const { messageId, contentIndex, kind, index, expectedSource, source } = parsed.body;

	// Re-read after the body await: a turn may have settled (or the session
	// been deleted) while the JSON was arriving.
	const record = stores.chatStore.getChat(id);
	if (!record) return Response.json({ error: "Unknown chat" }, { status: 404 });
	if (isTurnRunning(id)) {
		return Response.json({ error: "A turn is running in this session — try again when it finishes", code: "turn_in_flight" }, { status: 409 });
	}
	if (compactionInFlight(id)) {
		return Response.json({ error: "This session is compacting — try again when it finishes", code: "compaction_in_flight" }, { status: 409 });
	}

	const messageIndex = record.messages.findIndex((message) => message.id === messageId);
	if (messageIndex < 0) return Response.json({ error: "Message not found" }, { status: 404 });
	const message = record.messages[messageIndex]!;
	// Only a stored assistant native message owns editable markdown. Synthetic
	// projected pose errors are never in the record, so they cannot match an
	// id here; anything else is a foreign target.
	if (message.role !== "assistant") return Response.json({ error: "Only assistant messages have editable blocks" }, { status: 400 });
	if (!Array.isArray(message.content)) return Response.json({ error: "Message content is not an array" }, { status: 400 });
	const block = message.content[contentIndex];
	if (!block || block.type !== "text" || typeof block.text !== "string") {
		return Response.json({ error: "contentIndex must address a text content block" }, { status: 400 });
	}
	// Compare-and-swap: the client edits what it rendered. The helper itself
	// is the only authority on the block's identity, so when a replacement
	// fails we probe a no-op edit against the client's expectedSource: if
	// THAT succeeds the block was found and matched, making the failure a
	// validity error in the new source (400); otherwise the stored block
	// changed underneath the client or the index no longer addresses one
	// (retryable 409 — reload and try again).
	const replaced = replaceEditableMarkdownBlock(block.text, { kind, index, expectedSource, source });
	if (!replaced.ok) {
		const probe = replaceEditableMarkdownBlock(block.text, { kind, index, expectedSource, source: expectedSource });
		if (probe.ok) return Response.json({ error: replaced.error }, { status: 400 });
		return Response.json({ error: replaced.error, code: "stale_source" }, { status: 409 });
	}

	// Clone only the target message and its content: usage, tool calls,
	// thinking blocks and every other message stay exactly as stored.
	const content = message.content.map((part, i) => i === contentIndex && part.type === "text" ? { ...part, text: replaced.markdown } : part);
	const updatedMessages: LhMessage[] = record.messages.slice();
	updatedMessages[messageIndex] = { ...message, content } as LhMessage;

	try {
		// preserveUpdatedAt: persist the edit + resume invalidation without
		// counting it as conversation activity (sidebar order must not churn).
		stores.chatStore.saveMessages(id, updatedMessages, { preserveUpdatedAt: true });
	} catch (error) {
		console.error(`[chat ${id}] could not persist a transcript block edit`, error);
		return Response.json({ error: "Could not persist the edit" }, { status: 500 });
	}

	// The record is the truth; other surfaces refresh on this (GET's own
	// projection is the reference shape).
	emit("record-changed", { chatId: id });
	return Response.json({ ok: true, messages: projectNativePoseMessages({ ...record, messages: updatedMessages }) });
}
