/**
 * Shared tool-call ID uniquification primitives (the Lacan fix, 2026-10-04).
 *
 * Some providers (e.g. DeepSeek via OpenRouter) reset tool-call IDs on every
 * response (`call_0`, `call_1`, ...). Both the pre-execution stream wrapper
 * (`uniquifyToolCallStream` in `src/agent/teacher-agent.ts`) and the wire/
 * settlement fallback (`ToolCallIdUniquifier` in `src/server/pi/call-ids.ts`)
 * share this exact minting scheme (`${orig}~2`, `~3`, ...) so tool execution,
 * job dispatch dedup, wire events, and persisted history always agree on one
 * canonical ID per call.
 */

/** Structurally walk any message's content for tool-call blocks. */
export function callBlocksOf(message: unknown): Array<{ id: string } & Record<string, unknown>> {
	const content = (message as { content?: unknown } | undefined)?.content;
	if (!Array.isArray(content)) return [];
	return content.filter(
		(b): b is { id: string } & Record<string, unknown> =>
			(b as { type?: string } | null)?.type === "toolCall" && typeof (b as { id?: unknown }).id === "string",
	);
}

/** The ids every consumer may already have seen: all call ids and result
 *  ids in a message list (the chat record — including its legacy dupes,
 *  which is the point: membership is what drives minting). */
export function collectToolCallIds(messages: readonly unknown[]): string[] {
	const ids: string[] = [];
	for (const m of messages) {
		const role = (m as { role?: string }).role;
		if (role === "assistant") {
			for (const b of callBlocksOf(m)) ids.push(b.id);
		} else if (role === "toolResult") {
			const id = (m as { toolCallId?: unknown }).toolCallId;
			if (typeof id === "string") ids.push(id);
		}
	}
	return ids;
}

/** Keep `orig` if never used; otherwise mint an unused `${orig}~n`. */
export function claimUniqueToolCallId(seen: Set<string>, orig: string): string {
	if (!seen.has(orig)) {
		seen.add(orig);
		return orig;
	}
	for (let n = 2; ; n++) {
		const candidate = `${orig}~${n}`;
		if (!seen.has(candidate)) {
			seen.add(candidate);
			return candidate;
		}
	}
}

/** Rewrite one assistant message's tool-call blocks using its per-message
 *  mapping table and per-turn seen-set. Idempotent across repeated streaming
 *  partials; returns a shallow clone only when at least one id changed. */
export function remapAssistantToolCalls<T>(
	message: T,
	table: Map<string, string>,
	seen: Set<string>,
): T {
	if ((message as { role?: string } | null)?.role !== "assistant") return message;
	const rawContent = (message as { content?: unknown }).content;
	if (!Array.isArray(rawContent)) return message;

	let changed = false;
	const content = rawContent.map((block) => {
		if ((block as { type?: string } | null)?.type !== "toolCall") return block;
		const orig = (block as { id?: unknown }).id;
		if (typeof orig !== "string" || orig.length === 0) return block;
		let mapped = table.get(orig);
		if (mapped === undefined) {
			mapped = claimUniqueToolCallId(seen, orig);
			table.set(orig, mapped);
		}
		if (mapped === orig) return block;
		changed = true;
		return { ...(block as object), id: mapped };
	});
	return changed ? ({ ...(message as object), content } as T) : message;
}
