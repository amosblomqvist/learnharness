/**
 * How long verify.mjs takes to stop a step's process tree on a signal: SIGTERM (or SIGINT/SIGHUP),
 * KILL_GRACE_MS, then SIGKILL and up to KILL_FORCED_WAIT_MS more. The Stop hook waits longer than
 * VERIFY_KILL_WORST_CASE_MS before it SIGKILLs verify, so verify always releases its lock first.
 */
export const KILL_GRACE_MS = 3000;
export const KILL_FORCED_WAIT_MS = 1000;
export const VERIFY_KILL_WORST_CASE_MS = KILL_GRACE_MS + KILL_FORCED_WAIT_MS;
