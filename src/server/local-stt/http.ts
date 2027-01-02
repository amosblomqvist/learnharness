import path from "node:path";
import { DICTATION_MODELS_DIR } from "../../../config.ts";
import { batchDictationLanguageHint, type DictationLanguage } from "../../core/dictation.ts";
import type { LivePiece, LiveText, LocalSttStatus } from "../../core/local-stt.ts";
import { tinyAsrModelId, tinyAsrPack } from "../../core/tinyasr.ts";
import { createLocalSttModel, PARAKEET_V3, tinyAsrSpec, type LocalSttModel, type LocalSttModelSpec } from "./model.ts";
import { createLocalTranscriber, type LocalTranscriber } from "./runtime.ts";

export interface LocalSttDeps {
	model: LocalSttModel;
	transcriber: LocalTranscriber;
	removal?: Promise<void>;
}

const TRANSCRIBER_KEY = Symbol.for("learnharness.localStt.transcriber");

// The gate and child must be shared across route bundles and dev reloads, and
// by all models: one recording is transcribed at a time.
function localSttDeps(spec: LocalSttModelSpec = PARAKEET_V3): LocalSttDeps {
	const shared = globalThis as unknown as Record<symbol, LocalTranscriber | undefined>;
	const store = globalThis as unknown as Record<symbol, LocalSttDeps | undefined>;
	return (store[Symbol.for(`learnharness.localStt.${spec.id}`)] ??= {
		model: createLocalSttModel({ spec, dir: path.join(/* turbopackIgnore: true */ DICTATION_MODELS_DIR, spec.id) }),
		transcriber: shared[TRANSCRIBER_KEY] ??= createLocalTranscriber(),
	});
}

const headers = { "Cache-Control": "no-store" };

/** `?model=` names a TinyASR language pack; without it the model is Parakeet. */
export function localSttRequest<T>(request: Request, respond: (deps: LocalSttDeps) => T): T | Response {
	const id = new URL(request.url).searchParams.get("model");
	const spec = id === null ? PARAKEET_V3 : tinyAsrSpec(id);
	return spec ? respond(localSttDeps(spec)) : Response.json({ error: "Unknown speech model" }, { status: 404, headers });
}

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
		await deps.transcriber.stop(deps.model.directory());
		await deps.model.remove();
	})().finally(() => { deps.removal = undefined; });
	try {
		await deps.removal;
		return localSttStatusResponse(deps);
	} catch {
		return Response.json({ error: "Could not remove the on-device speech model" }, { status: 500, headers });
	}
}

function modelDirectory(signal: AbortSignal, deps: LocalSttDeps): string {
	signal.throwIfAborted();
	if (deps.removal) throw new Error("Model removal is in progress");
	const dir = deps.model.directory();
	if (!dir) throw new Error("The on-device speech model is not downloaded");
	return dir;
}

export async function transcribeParakeet(pcm: Uint8Array, signal: AbortSignal, deps: LocalSttDeps = localSttDeps()): Promise<string> {
	return deps.transcriber.transcribe(modelDirectory(signal, deps), pcm, signal);
}

function tinyAsrDeps(language: DictationLanguage): LocalSttDeps {
	const pack = tinyAsrPack(language);
	if (!pack) throw new Error("TinyASR does not support this language");
	return localSttDeps(tinyAsrSpec(tinyAsrModelId(pack)));
}

/** On-device transcription; a language selects its TinyASR pack over Parakeet. */
export async function transcribeLocally(pcm: Uint8Array, signal: AbortSignal, language?: DictationLanguage): Promise<string> {
	if (!language) return transcribeParakeet(pcm, signal);
	const deps = tinyAsrDeps(language);
	return deps.transcriber.transcribe(modelDirectory(signal, deps), pcm, signal, batchDictationLanguageHint(language));
}

/** TinyASR text while the learner is still speaking. */
export async function transcribeLive(pcm: Uint8Array, signal: AbortSignal, language: DictationLanguage, piece: LivePiece): Promise<LiveText> {
	const deps = tinyAsrDeps(language);
	return deps.transcriber.live(modelDirectory(signal, deps), pcm, signal, batchDictationLanguageHint(language)!, piece);
}
