export type AntigravityLiveProcess = {
	readonly owner: symbol;
	readonly sessionId: string | undefined;
	toolCallIds: string[];
	kill(): void;
};

export const ANTIGRAVITY_LIVE_PROCESS_IDLE_TIMEOUT_MS = 30 * 60_000;
export const ANTIGRAVITY_MAX_LIVE_PROCESSES = 6;

export const antigravityLiveProcessIdleTimeoutMs = { current: ANTIGRAVITY_LIVE_PROCESS_IDLE_TIMEOUT_MS };
export const antigravityMaxLiveProcesses = { current: ANTIGRAVITY_MAX_LIVE_PROCESSES };

const STORE_KEY = Symbol.for("lh.antigravity-cli.live-processes");

function store(): Map<AntigravityLiveProcess, NodeJS.Timeout> {
	const globalObj = globalThis as typeof globalThis & { [STORE_KEY]?: Map<AntigravityLiveProcess, NodeJS.Timeout> };
	if (!globalObj[STORE_KEY]) {
		globalObj[STORE_KEY] = new Map<AntigravityLiveProcess, NodeJS.Timeout>();
	}
	return globalObj[STORE_KEY];
}

export function addAntigravityLiveProcess(process: AntigravityLiveProcess): void {
	removeAntigravityLiveProcess(process);
	const map = store();
	const max = Math.max(1, antigravityMaxLiveProcesses.current);
	while (map.size >= max) {
		const oldest = map.keys().next().value;
		if (!oldest) break;
		removeAntigravityLiveProcess(oldest);
		oldest.kill();
	}
	const timer = setTimeout(() => {
		removeAntigravityLiveProcess(process);
		process.kill();
	}, antigravityLiveProcessIdleTimeoutMs.current);
	timer.unref();
	map.set(process, timer);
}

function hasSameIds(ids: string[], otherIds: string[]): boolean {
	return ids.length === otherIds.length
		&& new Set(otherIds).size === otherIds.length
		&& ids.every((id) => otherIds.includes(id));
}

export function getAntigravityLiveProcessByTools(
	toolCallIds: string[],
	owner: symbol,
	sessionId: string | undefined,
): AntigravityLiveProcess | null {
	if (!sessionId || toolCallIds.length === 0) return null;
	for (const process of store().keys()) {
		if (process.owner === owner && process.sessionId === sessionId && hasSameIds(process.toolCallIds, toolCallIds)) {
			return process;
		}
	}
	return null;
}

export function getAntigravityLiveProcessBySession(
	owner: symbol,
	sessionId: string | undefined,
): AntigravityLiveProcess | null {
	if (!sessionId) return null;
	for (const process of store().keys()) {
		if (process.owner === owner && process.sessionId === sessionId) {
			return process;
		}
	}
	return null;
}

export function removeAntigravityLiveProcess(process: AntigravityLiveProcess): void {
	const map = store();
	clearTimeout(map.get(process));
	map.delete(process);
}
