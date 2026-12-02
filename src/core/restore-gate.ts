/**
 * Shared restore write-gate state on globalThis.
 * Zero node:* imports — safely importable by src/core, src/agent, src/store,
 * src/server, and app/api without violating boundary rules.
 */

export interface RestoreGateState {
	blocked: boolean;
	swapping: boolean;
	admittedWrites: number;
	topicAssignInFlight: number;
	activeWorkProbes: Map<string, () => boolean>;
}

interface LhRestoreGateGlobal {
	__lhRestoreGate?: RestoreGateState;
}

function getRestoreGate(): RestoreGateState {
	const g = globalThis as typeof globalThis & LhRestoreGateGlobal;
	return (g.__lhRestoreGate ??= {
		blocked: false,
		swapping: false,
		admittedWrites: 0,
		topicAssignInFlight: 0,
		activeWorkProbes: new Map(),
	});
}

export function isRestoreBlocked(): boolean {
	return getRestoreGate().blocked;
}

export function setRestoreBlocked(blocked: boolean): void {
	getRestoreGate().blocked = blocked;
}

export function isRestoreSwapping(): boolean {
	return getRestoreGate().swapping;
}

export function setRestoreSwapping(swapping: boolean): void {
	getRestoreGate().swapping = swapping;
}

/**
 * Atomically checks `isRestoreBlocked()` and admits an in-flight write.
 * Returns a single-use release callback to invoke in `finally`, or `null` if blocked.
 */
export function tryEnterAdmittedWrite(): (() => void) | null {
	const gate = getRestoreGate();
	if (gate.blocked) return null;
	gate.admittedWrites += 1;
	let released = false;
	return () => {
		if (released) return;
		released = true;
		gate.admittedWrites = Math.max(0, gate.admittedWrites - 1);
	};
}

export function hasActiveAdmittedWrites(): boolean {
	return getRestoreGate().admittedWrites > 0;
}

export function incrementTopicAssignInFlight(): void {
	getRestoreGate().topicAssignInFlight += 1;
}

export function decrementTopicAssignInFlight(): void {
	const gate = getRestoreGate();
	gate.topicAssignInFlight = Math.max(0, gate.topicAssignInFlight - 1);
}

export function hasActiveTopicAssigns(): boolean {
	return getRestoreGate().topicAssignInFlight > 0;
}

export function registerActiveWorkProbe(key: string, probe: () => boolean): void {
	getRestoreGate().activeWorkProbes.set(key, probe);
}

export function hasRegisteredActiveWork(): boolean {
	for (const probe of getRestoreGate().activeWorkProbes.values()) {
		if (probe()) return true;
	}
	return false;
}
