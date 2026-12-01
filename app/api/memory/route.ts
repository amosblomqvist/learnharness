/**
 * /api/memory — the learner's personal memory, as Settings → Memory reads it.
 *
 *   GET    → 200 MemoryView: topic rows (no entries), size against the
 *            limits, and what the memory agents have spent.
 *   DELETE → 200 MemoryView after deleting every topic and entry.
 *
 * A memory file this build cannot read answers 500 with the reason; it is
 * never treated as empty.
 */

import { clearMemory, memoryView } from "@/src/server";

export const dynamic = "force-dynamic";

const unreadable = (err: unknown) =>
	Response.json({ error: err instanceof Error ? err.message : "Could not read memory." }, { status: 500 });

export async function GET() {
	try {
		return Response.json(memoryView());
	} catch (err) {
		return unreadable(err);
	}
}

export async function DELETE() {
	try {
		clearMemory();
		return Response.json(memoryView());
	} catch (err) {
		return unreadable(err);
	}
}
