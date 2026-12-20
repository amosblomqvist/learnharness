// Opt-in aggregate protocol diagnostics. Never log protocol objects, raw
// names, content, identifiers, arguments, credentials, or error strings.
export function agyDiagnosticEnabled(): boolean {
	return process.env.LH_AGY_DIAGNOSTICS === "1";
}
export function agyDiagnostic(event: string, fields: Record<string, string | number | boolean | null>): void {
	if (!agyDiagnosticEnabled()) return;
	try { console.error(`[agy-diag] ${event} ${JSON.stringify(fields)}`); } catch { /* Observation must not fail a request. */ }
}

const actionKinds = ["read", "edit", "delete", "move", "search", "execute", "think", "fetch", "switch_mode", "other", "unknown"] as const;
type ActionKind = typeof actionKinds[number];
const actionKind = (value: unknown): ActionKind => actionKinds.find(kind => kind === value) ?? "unknown";

/** Observe ACP action notifications without granting any tool authority. Only
 * an exact qualified registered name classifies an action as LH. An update
 * may omit its name or kind, so retain classification by the observed ID
 * within this turn, never emitting those IDs. Unidentifiable events and
 * bounded-table overflow are counted separately, not inferred as calls. */
export function createAgyActionDiagnostics(registeredNames: readonly string[]) {
	const registered = new Set(registeredNames);
	const actions = new Map<string, { own: boolean; kind: ActionKind; completed: boolean; failed: boolean }>();
	let unidentifiableEvents = 0;
	let overflowEvents = 0;
	return {
		observe(value: unknown) {
			if (!value || typeof value !== "object") { unidentifiableEvents++; return; }
			const call = value as Record<string, unknown>;
			const id = call.toolCallId;
			if (typeof id !== "string" || !id || id.length > 1024) { unidentifiableEvents++; return; }
			const previous = actions.get(id);
			if (!previous && actions.size >= 4096) { overflowEvents++; return; }
			const kind = actionKind(call.kind);
			actions.set(id, {
				own: !!previous?.own || (typeof call.name === "string" && registered.has(call.name)),
				kind: kind !== "unknown" ? kind : previous?.kind ?? "unknown",
				completed: !!previous?.completed || call.status === "completed",
				failed: !!previous?.failed || call.status === "failed",
			});
		},
		summary(): Record<string, number> {
			const native = Object.fromEntries(actionKinds.map(kind => [`native_${kind}`, 0]));
			let ownActions = 0, nativeActions = 0, nativeCompleted = 0, nativeFailed = 0;
			for (const action of actions.values()) {
				if (action.own) { ownActions++; continue; }
				nativeActions++;
				const key = `native_${action.kind}`;
				native[key] = (native[key] ?? 0) + 1;
				if (action.completed) nativeCompleted++;
				if (action.failed) nativeFailed++;
			}
			return { ownActions, nativeActions, ...native, nativeCompleted, nativeFailed, unidentifiableEvents, overflowEvents };
		},
	};
}
