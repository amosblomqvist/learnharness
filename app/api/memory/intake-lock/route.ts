/**
 * /api/memory/intake-lock — the intake lock's live state (server/memory.ts
 * intakeLockState): teaching and practice stay closed while memory is on,
 * the model slots are saved and the whole memory is empty.
 *
 *   GET → 200 { locked, resumeChatId }: resumeChatId is the latest intake
 *         session that never saved anything, or null.
 *
 * The lock screen re-reads it when memory or settings change.
 */

import { intakeLockState } from "@/src/server";

export const dynamic = "force-dynamic";

export function GET() {
	return Response.json(intakeLockState());
}
