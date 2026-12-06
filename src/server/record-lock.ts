import { AsyncLocalStorage } from "node:async_hooks";

/** Process-wide FIFO for writes to one plugin record kind. Extraction batches
 * and deletion hooks share this queue even across Next route modules. */
interface RecordLocks { __lhRecordWriteLocks?: Map<string, Promise<void>> }

export async function withRecordLock<T>(recordKindId: string, signal: AbortSignal, write: () => Promise<T>): Promise<T> {
	signal.throwIfAborted();
	const g = globalThis as typeof globalThis & RecordLocks;
	const locks = (g.__lhRecordWriteLocks ??= new Map());
	const previous = locks.get(recordKindId) ?? Promise.resolve();
	const slot = Promise.withResolvers<void>();
	const tail = previous.then(() => slot.promise);
	locks.set(recordKindId, tail);
	// A canceled waiter releases its own slot immediately, but must not
	// remove the queue while its predecessor is still writing.
	void tail.then(() => { if (locks.get(recordKindId) === tail) locks.delete(recordKindId); });
	try {
		await new Promise<void>((resolve, reject) => {
			const onAbort = () => reject(signal.reason);
			signal.addEventListener("abort", onAbort, { once: true });
			void previous.then(() => { signal.removeEventListener("abort", onAbort); resolve(); });
		});
		signal.throwIfAborted();
		// Once admitted, hold the slot until the writer actually settles, even
		// if canceled. An abort signal can't force plugin code to stop writing.
		return await write();
	} finally {
		slot.resolve();
	}
}

/** Marks the plugin's own record hooks (extract, purge) while they run, so a
 * host call made from inside one can refuse instead of waiting on the queue
 * the hook already holds. Process-wide like the locks. A flag, not presence:
 * work the hook schedules for later inherits the async context but runs
 * normally once the hook has settled. */
interface RecordHooks { __lhRecordHookScope?: AsyncLocalStorage<{ active: boolean }> }
function hookScope(): AsyncLocalStorage<{ active: boolean }> {
	const g = globalThis as typeof globalThis & RecordHooks;
	return (g.__lhRecordHookScope ??= new AsyncLocalStorage());
}
export async function runRecordHook<T>(hook: () => T | Promise<T>): Promise<Awaited<T>> {
	const state = { active: true };
	try { return await hookScope().run(state, hook); }
	finally { state.active = false; }
}
export function insideRecordHook(): boolean {
	return hookScope().getStore()?.active === true;
}
