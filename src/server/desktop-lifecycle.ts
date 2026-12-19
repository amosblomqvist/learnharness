import { webSubscriptionsEnabled } from "../agent/subscription-runtime.ts";

export const DESKTOP_SHUTDOWN_MESSAGE = "lh-shutdown";

const LIFECYCLE_KEY = Symbol.for("lh.desktopLifecycle");

export interface DesktopLifecycleProcess {
	readonly env: Record<string, string | undefined>;
	readonly connected?: boolean;
	readonly send?: NodeJS.Process["send"];
	on(event: "message", listener: (message: unknown) => void): unknown;
	once(event: "disconnect", listener: () => void): unknown;
	exit(code?: number): unknown;
}

export interface DesktopLifecycleOptions {
	proc?: DesktopLifecycleProcess;
	webSubscriptionsActive?: () => boolean;
	registry?: Record<symbol, unknown>;
}

/**
 * Bind graceful IPC shutdown for Electron-owned standalone server children.
 * Activates only when all four desktop transport markers hold so standalone,
 * `next dev`, and test processes never self-exit on unrelated IPC channels.
 */
export function initializeDesktopLifecycle(options: DesktopLifecycleOptions = {}): boolean {
	const proc: DesktopLifecycleProcess = options.proc ?? process;
	const isWebMode = options.webSubscriptionsActive ?? webSubscriptionsEnabled;
	const registry = options.registry ?? (globalThis as Record<symbol, unknown>);

	if (
		proc.env.LH_DESKTOP_SERVER !== "1" ||
		(proc.env.LH_DESKTOP_API_SECRET?.length ?? 0) < 64 ||
		isWebMode() ||
		typeof proc.send !== "function"
	) {
		return false;
	}

	if (registry[LIFECYCLE_KEY]) return true;

	let exiting = false;
	const gracefulExit = () => {
		if (exiting) return;
		exiting = true;
		proc.exit(0);
	};

	// Close the cold-boot disconnect race: if Electron already disconnected or
	// crashed before Next.js instrumentation ran, exit cleanly right now.
	if (proc.connected !== true) {
		registry[LIFECYCLE_KEY] = true;
		gracefulExit();
		return true;
	}

	registry[LIFECYCLE_KEY] = true;
	proc.on("message", (message: unknown) => {
		if (message === DESKTOP_SHUTDOWN_MESSAGE) gracefulExit();
	});
	proc.once("disconnect", gracefulExit);
	return true;
}
