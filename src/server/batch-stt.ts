import {
	DICTATION_MAX_PCM_BYTES, DICTATION_SAMPLE_RATE, isDictationEngineId, isDictationLanguage, isGroqDictationModel,
} from "../core/dictation.ts";
import { normalizeBaseUrl, type DictationSettings } from "../core/settings.ts";
import { resolveSettings } from "../core/settings-resolution.ts";
import { readSettings } from "../store/settings.ts";
import { apiRequestRefusal } from "./desktop-access.ts";
import { customSttKey } from "./custom-stt-key.ts";
import { keyValue } from "./keys.ts";
import { transcribeParakeet } from "./local-stt/http.ts";

type Config = Required<DictationSettings>;
const HEADER_LIMIT = 8192;
const RESPONSE_LIMIT = 1024 * 1024;
const response = (body: object, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const failure = (message: string, status = 400) => response({ message }, status);
const stale = () => failure("Dictation settings changed during recording. Record again with the current settings.", 409);

function recordingConfig(request: Request): Config | undefined {
	const header = request.headers.get("x-dictation-config");
	if (!header || header.length > HEADER_LIMIT) return;
	try {
		const raw = JSON.parse(decodeURIComponent(header)) as Record<string, unknown>;
		const { engine, language, customBaseUrl, customModel, groqModel } = raw;
		if (!isDictationEngineId(engine) || !isDictationLanguage(language) || !isGroqDictationModel(groqModel)) return;
		if (typeof customBaseUrl !== "string" || customBaseUrl.length > 2048 || normalizeBaseUrl(customBaseUrl) !== customBaseUrl) return;
		if (typeof customModel !== "string" || customModel.length > 256 || customModel.trim() !== customModel) return;
		return { engine, language, customBaseUrl, customModel, groqModel };
	} catch { return; }
}

function stillCurrent(config: Config): boolean {
	const current = resolveSettings(readSettings()).dictation;
	return config.engine === current.engine
		&& (config.engine === "parakeet" || config.language === current.language)
		&& (config.engine !== "groq" || config.groqModel === current.groqModel)
		&& (config.engine !== "custom" || (config.customBaseUrl === current.customBaseUrl && config.customModel === current.customModel));
}

class BodyLimitError extends Error {}

/** Count stream bytes, not just the optional announced size. Cancellation
 * wakes even a pending reader; never wait on cancellation of a remote stream. */
async function readBytes(message: Request | Response, limit: number, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
	signal.throwIfAborted();
	if (Number(message.headers.get("content-length")) > limit) {
		void message.body?.cancel().catch(() => undefined);
		throw new BodyLimitError();
	}
	if (!message.body) return new Uint8Array();
	const reader = message.body.getReader();
	const cancel = () => { void reader.cancel().catch(() => undefined); };
	signal.addEventListener("abort", cancel, { once: true });
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			signal.throwIfAborted();
			if (done) break;
			total += value.byteLength;
			if (total > limit) throw new BodyLimitError();
			chunks.push(value);
		}
	} finally {
		signal.removeEventListener("abort", cancel);
		cancel();
		reader.releaseLock();
	}
	const bytes = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
	return bytes;
}

/** The only media format admitted is the capture worklet's signed 16-bit
 * little-endian mono PCM. The WAV header is generated here, never trusted
 * from the client. No audio is written to disk. */
function wav(pcm: Uint8Array<ArrayBuffer>): Blob {
	const header = new ArrayBuffer(44);
	const view = new DataView(header);
	const ascii = (offset: number, text: string) => {
		for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
	};
	ascii(0, "RIFF"); view.setUint32(4, 36 + pcm.byteLength, true); ascii(8, "WAVE");
	ascii(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
	view.setUint16(22, 1, true); view.setUint32(24, DICTATION_SAMPLE_RATE, true);
	view.setUint32(28, DICTATION_SAMPLE_RATE * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
	ascii(36, "data"); view.setUint32(40, pcm.byteLength, true);
	return new Blob([header, pcm], { type: "audio/wav" });
}

/** POST handler shared by the dynamic batch routes. Dependency injection is
 * limited to the transport and on-device inference for offline tests. */
export async function batchTranscriptionPost(request: Request, engine: string, deps = { fetchFn: fetch, local: transcribeParakeet }): Promise<Response> {
	const refusal = apiRequestRefusal(request);
	if (refusal) return failure(refusal, 403);
	if (!isDictationEngineId(engine) || engine === "deepgram") return failure("Unknown batch dictation engine.", 404);
	if (request.headers.get("content-type") !== "application/octet-stream") return failure("Expected PCM audio.", 415);
	const config = recordingConfig(request);
	if (!config || config.engine !== engine) return failure("Invalid recording settings.");
	if (!stillCurrent(config)) return stale();
	if (engine === "custom" && (!config.customBaseUrl || !config.customModel)) return failure("Configure the custom transcription server and model in Settings first.", 503);

	let pcm: Uint8Array<ArrayBuffer>;
	try {
		pcm = await readBytes(request, DICTATION_MAX_PCM_BYTES, request.signal);
	} catch (error) {
		if (request.signal.aborted) return failure("Dictation cancelled.", 499);
		return error instanceof BodyLimitError ? failure("Recording exceeds the ten-minute limit.", 413) : failure("Could not read dictation audio.");
	}
	const announced = request.headers.get("content-length");
	if (!pcm.byteLength || pcm.byteLength % 2 !== 0 || (announced !== null && Number(announced) !== pcm.byteLength)) return failure("Invalid PCM audio.");
	// Upload yields. Reconfirm the snapshot immediately before choosing
	// routing/credentials; never process a clip under newly saved settings.
	if (!stillCurrent(config)) return stale();
	const signal = AbortSignal.any([request.signal, AbortSignal.timeout(300_000)]);
	try {
		signal.throwIfAborted();
		if (engine === "parakeet") {
			const text = await deps.local(pcm, signal);
			signal.throwIfAborted();
			return response({ text });
		}
		const key = engine === "custom" ? customSttKey(config.customBaseUrl) : keyValue(engine === "openai" ? "OPENAI_API_KEY" : "GROQ_API_KEY");
		const label = engine === "openai" ? "OpenAI" : engine === "groq" ? "Groq" : "Custom transcription server";
		if (engine !== "custom" && !key?.trim()) return failure(`${label} dictation needs an API key in Settings.`, 503);
		const endpoint = engine === "openai" ? "https://api.openai.com/v1/audio/transcriptions"
			: engine === "groq" ? "https://api.groq.com/openai/v1/audio/transcriptions"
				: `${config.customBaseUrl}/audio/transcriptions`;
		const form = new FormData();
		form.append("file", wav(pcm), "dictation.wav");
		form.append("model", engine === "openai" ? "gpt-transcribe" : engine === "groq" ? config.groqModel : config.customModel);
		form.append("response_format", "json");
		if (config.language !== "multi") form.append("language", config.language.split("-")[0]!);
		const upstream = await deps.fetchFn(endpoint, {
			method: "POST", redirect: "error", cache: "no-store", signal,
			headers: key ? { Authorization: `Bearer ${key.trim()}` } : undefined,
			body: form,
		});
		if (!upstream.ok) {
			void upstream.body?.cancel().catch(() => undefined);
			return failure(`${label} transcription failed (${upstream.status}).`, 502);
		}
		const result = JSON.parse(new TextDecoder().decode(await readBytes(upstream, RESPONSE_LIMIT, signal))) as { text?: unknown } | null;
		if (!result || typeof result.text !== "string") return failure(`${label} returned an invalid transcription.`, 502);
		return response({ text: result.text });
	} catch {
		if (request.signal.aborted) return failure("Dictation cancelled.", 499);
		if (signal.aborted) return failure("Transcription timed out.", 504);
		return failure("Transcription could not be completed. Check your dictation provider settings and try again.", 502);
	}
}
