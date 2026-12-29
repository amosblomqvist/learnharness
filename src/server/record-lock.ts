import { AsyncLocalStorage } from "node:async_hooks";
import type { PluginStorageAuthority } from "../store/plugin-storage.ts";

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
interface RecordHookAuthority extends PluginStorageAuthority {
	/** The activation token of the owning record plugin (not the session plugin). */
	readonly storageOwner: object;
	/** Only extract hooks bind direct inference by this plugin activation. */
	readonly extractOwnerSignal?: AbortSignal;
}
interface RecordHookScope { active: boolean; authority: RecordHookAuthority; extractLifetime?: AbortController }
interface RecordHooks { __lhRecordHookScope?: AsyncLocalStorage<RecordHookScope> }
function hookScope(): AsyncLocalStorage<RecordHookScope> {
	const g = globalThis as typeof globalThis & RecordHooks;
	return (g.__lhRecordHookScope ??= new AsyncLocalStorage());
}
export async function runRecordHook<T>(authority: RecordHookAuthority, hook: (signal: AbortSignal) => T | Promise<T>): Promise<Awaited<T>> {
	const state = { active: true, authority, extractLifetime: authority.extractOwnerSignal && new AbortController() };
	const scope = hookScope();
	const visible = new AbortController();
	// EventTarget listeners run on the dispatcher's context, not the context
	// where they were installed. A Stop or settings write on another route
	// must not let a plugin abort listener escape its revoked hook authority.
	const notify = () => scope.run(state, () => visible.abort(authority.signal.reason));
	if (authority.signal.aborted) notify();
	else authority.signal.addEventListener("abort", notify, { once: true });
	try { return await scope.run(state, () => hook(visible.signal)); }
	finally {
		state.active = false;
		authority.signal.removeEventListener("abort", notify);
		state.extractLifetime?.abort();
	}
}
export function insideRecordHook(): boolean {
	return hookScope().getStore()?.active === true;
}

/** Capture even an expired inherited extract context so detached callbacks
 * cannot silently fall back to ordinary inference. Other activations and purge
 * hooks do not acquire this inference authority. */
export function captureRecordExtractAuthority(owner: AbortSignal): PluginStorageAuthority | undefined {
	const state = hookScope().getStore();
	if (!state?.extractLifetime || state.authority.extractOwnerSignal !== owner) return undefined;
	return {
		signal: AbortSignal.any([state.authority.signal, state.extractLifetime.signal]),
		requireActive() {
			if (!state.active || state.authority.signal.aborted) throw new DOMException("Record extraction cancelled", "AbortError");
			state.authority.requireActive();
		},
	};
}

/** A storage call captures the exact ambient hook, including when a detached
 * callback inherits an expired hook. Caller options can only narrow it. The
 * supplied requireActive is the seam for source/deletion reservation checks. */
export function captureRecordStorageAuthority(storageOwner: object): PluginStorageAuthority | undefined {
	const state = hookScope().getStore();
	if (!state) return undefined;
	return {
		signal: state.authority.signal,
		requireActive() {
			if (!state.active || state.authority.storageOwner !== storageOwner) throw new Error("Plugin storage record hook is no longer authorized");
			state.authority.requireActive();
		},
	};
}
