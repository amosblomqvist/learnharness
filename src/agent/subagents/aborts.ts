// Lives on globalThis because Next dev gives each route entry its own module instances,
// so a module-level Map would differ between the runner and the abort endpoint.

interface LhAbortGlobal {
	__lhJobAborts?: Map<string, AbortController>;
}

function registry(): Map<string, AbortController> {
	const g = globalThis as typeof globalThis & LhAbortGlobal;
	return (g.__lhJobAborts ??= new Map());
}

export function registerJobAbort(jobId: string, controller: AbortController): void {
	registry().set(jobId, controller);
}

export function unregisterJobAbort(jobId: string): void {
	registry().delete(jobId);
}

// A "running" record with no registration is an orphan of a process death; one with a
// registration belongs to a live loop here, so never re-spawn beside it.
export function isJobLive(jobId: string): boolean {
	return registry().has(jobId);
}

// false when the job's loop is not executing.
export function fireJobAbort(jobId: string): boolean {
	const controller = registry().get(jobId);
	if (!controller) return false;
	registry().delete(jobId);
	controller.abort();
	return true;
}
