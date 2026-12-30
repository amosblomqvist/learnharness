/**
 * GET /api/search — the search engines' status (search wave, 2026-09-20):
 * the honest availability signal the settings UI explains from (the
 * gray-out affordance) and any client surface can read.
 *
 * { available, engine, reason, free? } — never a key, never a secret: `engine` is
 * the ACTIVE engine when live (auto-detection or the explicit pin), and
 * `reason` is the one-line state explanation (missing search API key or
 * pinned-engine-key-missing case).
 *
 * PUT /api/search {free} — sets only agent.search.free, so a transcript
 * notice can change it without rewriting the rest of the agent section.
 */

import { isFreeSearchSetting } from "@/src/core";
import { readSettingsRecord, searchStatus, writeSettingsRecord } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET() {
	return Response.json(searchStatus());
}

export async function PUT(request: Request) {
	const body = (await request.json().catch(() => null)) as { free?: unknown } | null;
	const free = body?.free;
	if (!isFreeSearchSetting(free)) return Response.json({ error: "free must be a free search engine or \"off\"" }, { status: 400 });
	const record = readSettingsRecord() ?? { version: 1 };
	writeSettingsRecord({ ...record, agent: { ...record.agent, search: { ...record.agent?.search, free } } });
	return Response.json(searchStatus());
}
