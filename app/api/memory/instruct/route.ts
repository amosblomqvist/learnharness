/**
 * POST /api/memory/instruct — one instruction to the memory manager
 * ("I switched major to CS", "merge Probability into Statistics").
 *
 *   Body: { instruction: string }
 *   → 200 { reply, results }: the manager's closing sentence and every
 *     operation it submitted, applied or rejected.
 *   → 400 bad input · 409 an instruction is already running ·
 *     503 the strong model is not configured or its key is missing ·
 *     502 the run failed.
 *
 * One instruction, one run: there is no conversation to continue.
 */

import { memoryManager } from "@/src/server";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
	const body = (await req.json().catch(() => null)) as { instruction?: unknown } | null;
	return memoryManager.instruct(body?.instruction, req.signal);
}
