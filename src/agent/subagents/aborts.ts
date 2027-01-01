/**
 * Job abort registry — WHO can actually kill a running sub-agent.
 *
 * The runner creates one AbortController per running job and registers it
 * here; the abort path (src/server/jobs.ts abortJob, driven by the dock's
 * END button via POST /api/jobs/[jobId]/abort) fires it through fireJobAbort.
 * Two module trees meet: the runner (src/agent) and the endpoint
 * (src/server) — the registry lives on globalThis for the same reason as
 * the turn registry and the wake pipeline: Next dev gives each route entry
 * its own module instances, so a module-level Map would be a different
 * object in each. Placed under src/agent (server→agent imports are an
 * established direction; agent→server is not — see chat-handler).
 *
 * 2026-09 abort semantics (user-decided): REAL KILL, not mark-and-abandon —
 * the controller aborts the in-flight model call (agent.generate /
 * generateText abortSignal); headless tool runs are best-effort (the next
 * model call is where a hung one dies). The route owns the bookkeeping
 * (status error "Aborted by learner" + the abort steer); the runner only unwinds.
 */

export interface JobDeliveryAuthority {
	current: () => boolean;
	signal?: AbortSignal;
}

interface JobAbortRegistration {
	controller: AbortController;
	deliveryAuthority?: JobDeliveryAuthority;
}

interface LhAbortGlobal {
	__lhJobAborts?: Map<string, JobAbortRegistration>;
}

function registry(): Map<string, JobAbortRegistration> {
	const g = globalThis as typeof globalThis & LhAbortGlobal;
	return (g.__lhJobAborts ??= new Map());
}

/** The runner registers its controller at job start (idempotent overwrite). */
export function registerJobAbort(jobId: string, controller: AbortController, current?: () => boolean, signal?: AbortSignal): void {
	registry().set(jobId, { controller, deliveryAuthority: current && { current, signal } });
}

/** END is local; only this original worker's capture may authorize its notice. */
export function jobAbortAuthority(jobId: string): JobDeliveryAuthority | undefined {
	return registry().get(jobId)?.deliveryAuthority;
}

/** The runner unregisters in its finally block (job settled or unwound). */
export function unregisterJobAbort(jobId: string): void {
	registry().delete(jobId);
}

/** True while the job's loop is EXECUTING (a controller is registered) —
 *  the liveness gate for the stale-job sweep: a "running" record with a
 *  live registration belongs to a loop this process owns (hung or slow, it
 *  is the one truth — never re-spawn beside it); without one the record is
 *  an orphan of a process death and recovers immediately. The registration
 *  spans computation and cleanup only. Finished outcomes have independent,
 *  persisted delivery obligations; no worker waits for their consumption. */
export function isJobLive(jobId: string): boolean {
	return registry().has(jobId);
}

/** Jobs whose loop is currently executing (the workspace busy-guard's read). */
export function activeJobAbortCount(): number {
	return registry().size;
}

/** Forget every registration without firing controllers (workspace switch
 *  teardown — the busy-guard has already established quiescence; the
 *  runners hold their own controllers, this only drops the index). */
export function clearAllJobAborts(): void {
	registry().clear();
}

/** Abort a running job's loop. Returns false when no controller is live —
 * the job's loop is not executing. The endpoint separately refuses abort
 * for a finished worker, even while its session delivery remains pending. */
export function fireJobAbort(jobId: string): boolean {
	const registration = registry().get(jobId);
	if (!registration) return false;
	registry().delete(jobId);
	registration.controller.abort();
	return true;
}
