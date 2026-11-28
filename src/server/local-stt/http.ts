/**
 * Route handlers for on-device dictation (app/api/stt/local/**). proxy.ts
 * gates every method under /api, so these add only shape checks. Handlers
 * take their dependencies so tests run them without a model or a child.
 */
import path from "node:path";
import { DICTATION_MODELS_DIR } from "../../../config.ts";
import { keyValue } from "../keys.ts";
import { readSettings } from "../../store/settings.ts";
import { LOCAL_STT_MAX_BYTES, LOCAL_STT_MAX_SECONDS, type AppleSpeechStatus, type LocalSttStatus } from "../../core/dictation.ts";
import { createAppleSpeech, type AppleSpeech } from "./apple.ts";
import { createLocalSttModel, PARAKEET_V3, type LocalSttModel } from "./model.ts";
import { createLocalTranscriber, type LocalTranscriber } from "./runtime.ts";

export interface LocalSttDeps {
	model: LocalSttModel;
	transcriber: LocalTranscriber;
	hasDeepgramKey: () => boolean;
	/** Apple's recognizer, used instead of the model wherever macOS has it. */
	apple: AppleSpeech;
	/** The saved Apple dictation language, if any. */
	appleLocale: () => string | undefined;
}

// One model and one child per server process, safe across dev hot reloads.
const GLOBAL_KEY = Symbol.for("learnharness.localStt");
export function localSttDeps(): LocalSttDeps {
	const store = globalThis as unknown as Record<symbol, LocalSttDeps | undefined>;
	return (store[GLOBAL_KEY] ??= {
		model: createLocalSttModel({ spec: PARAKEET_V3, dir: path.join(/* turbopackIgnore: true */ DICTATION_MODELS_DIR, PARAKEET_V3.id) }),
		transcriber: createLocalTranscriber(),
		hasDeepgramKey: () => Boolean(keyValue("DEEPGRAM_API_KEY")),
		apple: createAppleSpeech(),
		appleLocale: () => readSettings()?.appleDictation?.locale,
	});
}

const noStore = { "Cache-Control": "no-store" };

/** For the settings write: whether this Mac's recognizer offers the language. */
export function appleDictationSupports(locale: string, deps: LocalSttDeps = localSttDeps()): Promise<boolean> {
	return deps.apple.supports(locale);
}

export async function localSttStatus(deps: LocalSttDeps = localSttDeps()): Promise<LocalSttStatus> {
	const apple = await deps.apple.status(deps.appleLocale());
	return {
		deepgramKey: deps.hasDeepgramKey(),
		engine: apple ? "apple" : "parakeet",
		model: { ...deps.model.status(), id: deps.model.spec.id, label: deps.model.spec.label },
		...(apple ? { apple } : {}),
	};
}

export async function localSttStatusResponse(deps: LocalSttDeps = localSttDeps()): Promise<Response> {
	return Response.json(await localSttStatus(deps), { headers: noStore });
}

/** Starts the download and answers at once; progress is read from status.
 *  With Apple's recognizer, macOS downloads the chosen language's model. */
export async function localSttDownloadResponse(deps: LocalSttDeps = localSttDeps()): Promise<Response> {
	const apple = await deps.apple.status(deps.appleLocale());
	if (apple) {
		if (apple.state === "missing") deps.apple.install(apple.locale);
	} else {
		deps.model.download().catch(() => {
			// Kept as the status's error (or a cancel); nothing awaits this here.
		});
	}
	return localSttStatusResponse(deps);
}

/** Cancels a download in progress, or removes the installed model. Apple's
 *  models belong to macOS, so for them this only stops a download. */
export async function localSttRemoveResponse(deps: LocalSttDeps = localSttDeps()): Promise<Response> {
	const apple = await deps.apple.status(deps.appleLocale());
	if (apple) {
		if (apple.state === "downloading") deps.apple.cancel(apple.locale);
	} else if (deps.model.status().state === "downloading") deps.model.cancel();
	else {
		await deps.transcriber.stop();
		await deps.model.remove();
	}
	return localSttStatusResponse(deps);
}

async function readBounded(req: Request, limit: number): Promise<Uint8Array | null> {
	if (!req.body) return new Uint8Array(0);
	const reader = req.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (total > limit) {
			await reader.cancel().catch(() => {});
			return null;
		}
		chunks.push(value);
	}
	const out = new Uint8Array(total);
	let at = 0;
	for (const chunk of chunks) {
		out.set(chunk, at);
		at += chunk.byteLength;
	}
	return out;
}

/** Body: raw mono 16 kHz signed 16-bit little-endian PCM. Answers {text}. */
export async function localSttTranscribeResponse(req: Request, deps: LocalSttDeps = localSttDeps()): Promise<Response> {
	const type = req.headers.get("content-type") ?? "";
	if (!type.startsWith("application/octet-stream")) {
		return Response.json({ error: "body must be application/octet-stream PCM" }, { status: 415, headers: noStore });
	}
	const apple: AppleSpeechStatus | null = await deps.apple.status(deps.appleLocale());
	const dir = apple ? null : deps.model.directory();
	if (apple && apple.state !== "ready") {
		return Response.json({ error: `The ${apple.label} speech model is not downloaded` }, { status: 409, headers: noStore });
	}
	if (!apple && !dir) return Response.json({ error: "The on-device speech model is not downloaded" }, { status: 409, headers: noStore });
	const pcm = await readBounded(req, LOCAL_STT_MAX_BYTES);
	if (!pcm) return Response.json({ error: `Recordings are limited to ${LOCAL_STT_MAX_SECONDS / 60} minutes` }, { status: 413, headers: noStore });
	if (pcm.byteLength % 2 !== 0) return Response.json({ error: "Audio must be 16-bit PCM samples" }, { status: 400, headers: noStore });
	if (pcm.byteLength === 0) return Response.json({ text: "" }, { headers: noStore });
	try {
		const text = apple ? await deps.apple.transcribe(apple.locale, pcm) : await deps.transcriber.transcribe(dir!, pcm);
		return Response.json({ text }, { headers: noStore });
	} catch (error) {
		const message = error instanceof Error ? error.message : "On-device transcription failed";
		return Response.json({ error: message.slice(0, 300) }, { status: 500, headers: noStore });
	}
}
