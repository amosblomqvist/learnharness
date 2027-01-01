import path from "node:path";
import { getDictationModelsDir } from "../../../config.ts";
import type { LocalSttStatus } from "../../core/local-stt.ts";
import { createLocalSttModel, PARAKEET_V3, type LocalSttModel } from "./model.ts";
import { createLocalTranscriber, type LocalTranscriber } from "./runtime.ts";

export interface LocalSttDeps {
	model: LocalSttModel;
	transcriber: LocalTranscriber;
	removal?: Promise<void>;
}

// The gate and child must be shared across route bundles and dev reloads.
const GLOBAL_KEY = Symbol.for("learnharness.localStt");
function localSttDeps(): LocalSttDeps {
	const store = globalThis as unknown as Record<symbol, LocalSttDeps | undefined>;
	return (store[GLOBAL_KEY] ??= {
		model: createLocalSttModel({ spec: PARAKEET_V3, dir: path.join(/* turbopackIgnore: true */ getDictationModelsDir(), PARAKEET_V3.id) }),
		transcriber: createLocalTranscriber(),
	});
}

const headers = { "Cache-Control": "no-store" };

export function localSttStatusResponse(deps: LocalSttDeps = localSttDeps()): Response {
	const status: LocalSttStatus = { model: { ...deps.model.status(), id: deps.model.spec.id, label: deps.model.spec.label } };
	return Response.json(status, { headers });
}

/** Only the explicit model-download action starts network I/O. */
export function localSttDownloadResponse(deps: LocalSttDeps = localSttDeps()): Response {
	if (deps.removal) return Response.json({ error: "Model removal is in progress" }, { status: 409, headers });
	// Errors and progress are exposed in model status, not this response.
	deps.model.download().catch(() => {});
	return localSttStatusResponse(deps);
}

/** Fence admission before waiting for worker exit and pending download cleanup. */
export async function localSttRemoveResponse(deps: LocalSttDeps = localSttDeps()): Promise<Response> {
	deps.removal ??= (async () => {
		await deps.transcriber.stop();
		await deps.model.remove();
	})().finally(() => { deps.removal = undefined; });
	try {
		await deps.removal;
		return localSttStatusResponse(deps);
	} catch {
		return Response.json({ error: "Could not remove the on-device speech model" }, { status: 500, headers });
	}
}

export async function transcribeParakeet(pcm: Uint8Array, signal: AbortSignal, deps: LocalSttDeps = localSttDeps()): Promise<string> {
	signal.throwIfAborted();
	if (deps.removal) throw new Error("Model removal is in progress");
	const dir = deps.model.directory();
	if (!dir) throw new Error("The on-device speech model is not downloaded");
	return deps.transcriber.transcribe(dir, pcm, signal);
}
