/** Process-local source exclusion, shared across Next route module instances.
 * This is a reservation, not deletion intent to resume after a restart. */
interface DeletionReservations { __lhChatDeletionReservations?: Map<string, object> }
const host = globalThis as typeof globalThis & DeletionReservations;
const reservations = host.__lhChatDeletionReservations ??= new Map();

export const deletionPending = { code: "chat_deletion_pending", error: "This session is being deleted — try again when deletion finishes." } as const;
export const chatDeletionReserved = (id: string): boolean => reservations.has(id);
/** Forget every reservation (workspace switch: the busy-guard has already
 *  established quiescence, so any entry here names an old-workspace chat). */
export const clearAllChatDeletionReservations = (): void => { reservations.clear(); };
export const deletionPendingResponse = () => Response.json(deletionPending, { status: 409 });

export interface ChatDeletionReservation {
	requireActive(chatId?: string): void;
	release(): void;
}

/** All keys or none, on one stack, before resolving a plugin or yielding. */
export function reserveChatDeletion(chatIds: readonly string[]): ChatDeletionReservation | undefined {
	const ids = new Set(chatIds);
	if ([...ids].some(chatDeletionReserved)) return undefined;
	const owner = {};
	for (const id of ids) reservations.set(id, owner);
	let live = true;
	return {
		requireActive(id) {
			if (!live || (id !== undefined && reservations.get(id) !== owner)) throw new DOMException("Deletion is no longer reserved", "AbortError");
		},
		release() {
			live = false;
			for (const id of ids) if (reservations.get(id) === owner) reservations.delete(id);
		},
	};
}
