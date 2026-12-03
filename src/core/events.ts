// Notifications are not a durable replay log: consumers fetch authoritative
// state after a notification and refetch on reconnect.

export interface ServerEvents {
	/** Includes sends, wake turns and turns started from another window. */
	"turn-started": { chatId: string };
	/** After persistence; does not mean extraction or background work has finished. */
	"turn-settled": { chatId: string };
	/** chatId when known. */
	"jobs-changed": { chatId?: string };
	"activity-changed": Record<string, never>;
	"chats-changed": Record<string, never>;
	"sources-changed": Record<string, never>;
	/** No account or credential data on the bus. */
	"subscriptions-changed": Record<string, never>;
	/** A record changed without a turn (e.g. a dismissal write). */
	"record-changed": { chatId: string };
	/** While running, the server gates model interaction. Live state, not persisted. */
	"compaction-changed": { chatId: string; running: boolean };
	/** Closing a side chat never deletes it. */
	"side-chats-changed": { chatId: string };
	"runtime-changed": Record<string, never>;
}

export type ServerEventType = keyof ServerEvents;

// Types are erased, so the client wires one listener per name from this list.
export const SERVER_EVENT_TYPES = [
	"turn-started",
	"turn-settled",
	"jobs-changed",
	"activity-changed",
	"chats-changed",
	"sources-changed",
	"subscriptions-changed",
	"record-changed",
	"compaction-changed",
	"side-chats-changed",
	"runtime-changed",
] as const satisfies readonly ServerEventType[];

// Distributes over the vocabulary so narrowing `type` narrows the payload.
export type ServerEvent<K extends ServerEventType = ServerEventType> = {
	[T in K]: { type: T } & ServerEvents[T];
}[K];

export type ServerEventListener = (event: ServerEvent) => void;

interface LhEventsGlobal {
	__lhEventBus?: Set<ServerEventListener>;
}

// globalThis-backed so every Next module entry sees one bus. Emitters never queue.
function listeners(): Set<ServerEventListener> {
	const g = globalThis as typeof globalThis & LhEventsGlobal;
	return (g.__lhEventBus ??= new Set());
}

export function subscribe(listener: ServerEventListener): () => void {
	const set = listeners();
	set.add(listener);
	return () => set.delete(listener);
}

// One listener throwing must not break the others or the emitter.
export function emit<K extends ServerEventType>(type: K, payload: ServerEvents[K]): void {
	// Copy: listeners may (un)subscribe mid-emit.
	for (const listener of [...listeners()]) {
		try {
			listener({ type, ...payload } as ServerEvent);
		} catch (err) {
			console.error(`[events] listener failed on ${type}:`, err);
		}
	}
}
