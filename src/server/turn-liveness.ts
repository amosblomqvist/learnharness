// globalThis: Next dev gives each route its own module copy, so the page would otherwise read an
// empty registry while the chat route holds the live turn. A restart clears it; the TTL guards
// against a turn whose onFinish never fires.

import { emit } from "../core/events.ts";
import { clearTurnFailure } from "./turn-runs.ts";

interface LhGlobal {
	__lhTurnRegistry?: Map<string, number>;
}

function registry(): Map<string, number> {
	const g = globalThis as typeof globalThis & LhGlobal;
	return (g.__lhTurnRegistry ??= new Map<string, number>());
}

const inFlight = registry();
const MAX_TURN_MS = 30 * 60_000;

// Emits after the registry write so listeners see consistent state.
export function beginTurn(chatId: string): boolean {
	if (isTurnRunning(chatId)) return false;
	clearTurnFailure(chatId);
	inFlight.set(chatId, Date.now());
	emit("turn-started", { chatId });
	return true;
}

// Emits only when an entry was present, so a defensive extra call fires no spurious settle.
export function endTurn(chatId: string): void {
	if (inFlight.delete(chatId)) emit("turn-settled", { chatId });
}

// Lazily evicts stale entries without emitting: a read should have no side effects.
export function isTurnRunning(chatId: string): boolean {
	const since = inFlight.get(chatId);
	if (since === undefined) return false;
	if (Date.now() - since > MAX_TURN_MS) {
		inFlight.delete(chatId);
		return false;
	}
	return true;
}
