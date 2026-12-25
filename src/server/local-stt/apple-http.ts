import type { AppleSpeechStatus } from "../../core/dictation.ts";
import { resolveSettings } from "../../core/settings-resolution.ts";
import { readSettings } from "../../store/settings.ts";
import { createAppleSpeech, type AppleSpeech } from "./apple.ts";

export interface AppleSttDeps {
	apple: AppleSpeech;
	/** The saved Apple Speech language; undefined means the Mac's. */
	locale: () => string | undefined;
}

// One probe cache and install table per server process, across route bundles and dev reloads.
const GLOBAL_KEY = Symbol.for("learnharness.appleStt");
function appleSttDeps(): AppleSttDeps {
	const store = globalThis as unknown as Record<symbol, AppleSttDeps | undefined>;
	return (store[GLOBAL_KEY] ??= {
		apple: createAppleSpeech(),
		locale: () => resolveSettings(readSettings()).dictation.appleLocale || undefined,
	});
}

const headers = { "Cache-Control": "no-store" };

export async function appleSttStatusResponse(deps: AppleSttDeps = appleSttDeps()): Promise<Response> {
	const status: AppleSpeechStatus = await deps.apple.status(deps.locale());
	return Response.json(status, { headers });
}

/** Asks macOS for the saved language's model when it is missing; progress is read from status. */
export async function appleSttInstallResponse(deps: AppleSttDeps = appleSttDeps()): Promise<Response> {
	const status = await deps.apple.status(deps.locale());
	if (!status.available) return Response.json({ error: "Apple Speech isn't available on this computer" }, { status: 409, headers });
	if (status.state === "missing") deps.apple.install(status.locale);
	return appleSttStatusResponse(deps);
}

/** Stops a download in progress. The models themselves belong to macOS. */
export async function appleSttCancelResponse(deps: AppleSttDeps = appleSttDeps()): Promise<Response> {
	const status = await deps.apple.status(deps.locale());
	if (status.available && status.state === "downloading") deps.apple.cancel(status.locale);
	return appleSttStatusResponse(deps);
}

/** For the settings write: whether this Mac's recognizer offers the language. */
export function appleSpeechSupports(locale: string, deps: AppleSttDeps = appleSttDeps()): Promise<boolean> {
	return deps.apple.supports(locale);
}

/** `requested` is the recording's appleLocale ("" means the Mac's language). */
export async function transcribeApple(pcm: Uint8Array, requested: string, signal: AbortSignal, deps: AppleSttDeps = appleSttDeps()): Promise<string> {
	signal.throwIfAborted();
	const status = await deps.apple.status(requested || undefined);
	if (!status.available) throw new Error("Apple Speech isn't available on this computer");
	if (status.state !== "ready") throw new Error(`The ${status.label} speech model is not downloaded`);
	return deps.apple.transcribe(status.locale, pcm, signal);
}
