import {
	DICTATION_ENGINES, DICTATION_SAMPLE_RATE, DICTATION_WAV_HEADER_BYTES, batchDictationLanguageHint,
	isDictationEngineId, isDictationLanguage, isGroqDictationModel, isMiMoDictationLanguage,
} from "../core/dictation.ts";
import { FACTORY_SETTINGS, normalizeBaseUrl, type DictationSettings } from "../core/settings.ts";
import { resolveSettings } from "../core/settings-resolution.ts";
import { readSettings } from "../store/settings.ts";
import { apiRequestRefusal } from "./desktop-access.ts";
import { customSttKey } from "./custom-stt-key.ts";
import { keyValue } from "./keys.ts";
import { transcribeParakeet } from "./local-stt/http.ts";

type Config = Required<DictationSettings>;
const HEADER_LIMIT = 8192;
const RESPONSE_LIMIT = 1024 * 1024;
const OPENAI_ERROR_LIMIT = 16 * 1024;
const TRANSCRIPTION_ENDPOINTS = {
	openai: "https://api.openai.com/v1/audio/transcriptions",
	groq: "https://api.groq.com/openai/v1/audio/transcriptions",
	deepseek: "https://api.deepseek.com/v1/tools/asr",
	mimo: "https://api.xiaomimimo.com/v1/chat/completions",
};
const response = (body: object, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const failure = (message: string, status = 400) => response({ message }, status);
const stale = () => failure("Dictation settings changed during recording. Record again with the current settings.", 409);

function recordingConfig(request: Request): Config | undefined {
	const header = request.headers.get("x-dictation-config");
	if (!header || header.length > HEADER_LIMIT) return;
	try {
		const raw = JSON.parse(decodeURIComponent(header)) as Record<string, unknown>;
		const { engine, language, customBaseUrl, customModel, groqModel, mimoLanguage = FACTORY_SETTINGS.dictation.mimoLanguage } = raw;
		if (!isDictationEngineId(engine) || !isDictationLanguage(language) || !isGroqDictationModel(groqModel)) return;
		if (!isMiMoDictationLanguage(mimoLanguage)) return;
		if (typeof customBaseUrl !== "string" || customBaseUrl.length > 2048 || normalizeBaseUrl(customBaseUrl) !== customBaseUrl) return;
		if (typeof customModel !== "string" || customModel.length > 256 || customModel.trim() !== customModel) return;
		return { engine, language, customBaseUrl, customModel, groqModel, mimoLanguage };
	} catch { return; }
}

function stillCurrent(config: Config): boolean {
	const current = resolveSettings(readSettings()).dictation;
	if (config.engine !== current.engine) return false;
	if (config.engine === "parakeet" || config.engine === "deepseek") return true;
	if (config.engine === "mimo") return config.mimoLanguage === current.mimoLanguage;
	return config.language === current.language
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

/** OpenAI documents distinct quota, spend, and rate-limit failures under
 * HTTP 429. Classify only known structured codes/types; never display the
 * upstream text or headers, which may contain account details. Missing,
 * malformed, oversized or slow error bodies retain a helpful fallback. */
async function openAITranscriptionError(upstream: Response, signal: AbortSignal): Promise<string> {
	const status = upstream.status;
	let code: unknown;
	let type: unknown;
	try {
		const errorSignal = AbortSignal.any([signal, AbortSignal.timeout(3000)]);
		const result = JSON.parse(new TextDecoder().decode(await readBytes(upstream, OPENAI_ERROR_LIMIT, errorSignal))) as { error?: { code?: unknown; type?: unknown } } | null;
		code = result?.error?.code;
		type = result?.error?.type;
	} catch {
		// Preserve cancellation of the dictation itself; diagnostic parsing
		// failures alone do not replace the upstream HTTP failure.
		signal.throwIfAborted();
	}
	if (code === "model_not_found") return `OpenAI transcription model is unavailable (${status}). Check that your API project has access to gpt-transcribe; the free API tier is not supported.`;
	if (status !== 429) return `OpenAI transcription failed (${status}).`;
	switch (code) {
		case "credit_balance_exhausted": return "OpenAI API credits exhausted (429). Add credits to your API billing account before recording again.";
		case "organization_spend_limit_exceeded": return "OpenAI organization API spend limit reached (429). Check your organization’s API spend limits.";
		case "project_spend_limit_exceeded": return "OpenAI project API spend limit reached (429). Check your project’s API spend limits.";
		case "api_key_spend_limit_exceeded": return "OpenAI API key spend limit reached (429). Check the key’s API spend limit.";
		case "organization_usage_limit_exceeded": return "OpenAI organization API usage limit reached (429). Check your organization’s approved API usage limit.";
	}
	const quota = "OpenAI API quota exhausted (429). Check API credits, billing and spend limits for the API project; ChatGPT subscription access alone does not guarantee API quota.";
	const rate = "OpenAI API rate limit reached (429). Wait before recording again and check your gpt-transcribe rate limits; the free API tier is not supported.";
	if (code === "insufficient_quota") return quota;
	if (code === "rate_limit_exceeded" || code === "slow_down") return rate;
	if (type === "insufficient_quota") return quota;
	if (type === "rate_limit_error" || type === "rate_limit_exceeded") return rate;
	return "OpenAI rejected transcription (429). Check API credits, billing, rate limits and project access to gpt-transcribe; the free API tier is not supported.";
}

function deepSeekTranscriptionError(status: number): string {
	switch (status) {
		case 400: return "DeepSeek rejected the audio format (400).";
		case 401: return "DeepSeek rejected the API key (401). Check your key in Settings.";
		case 408: return "DeepSeek audio upload timed out (408).";
		case 413: return "The recording exceeds DeepSeek’s 8 MiB file limit (413).";
		case 429: return "DeepSeek’s concurrent request limit was reached (429). Try again shortly.";
		case 503: return "DeepSeek is busy (503). Try again shortly.";
		case 504: return "DeepSeek transcription timed out (504).";
		default: return `DeepSeek transcription failed (${status}).`;
	}
}

/** The only media format admitted is the capture worklet's signed 16-bit
 * little-endian mono PCM. The WAV header is generated here, never trusted
 * from the client. No audio is written to disk. */
function wavHeader(pcmBytes: number): Uint8Array<ArrayBuffer> {
	const header = new ArrayBuffer(DICTATION_WAV_HEADER_BYTES);
	const view = new DataView(header);
	const ascii = (offset: number, text: string) => {
		for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
	};
	ascii(0, "RIFF"); view.setUint32(4, 36 + pcmBytes, true); ascii(8, "WAVE");
	ascii(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
	view.setUint16(22, 1, true); view.setUint32(24, DICTATION_SAMPLE_RATE, true);
	view.setUint32(28, DICTATION_SAMPLE_RATE * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
	ascii(36, "data"); view.setUint32(40, pcmBytes, true);
	return new Uint8Array(header);
}

function transcriptionPayload(config: Config, pcm: Uint8Array<ArrayBuffer>, key: string): Pick<RequestInit, "headers" | "body"> {
	const header = wavHeader(pcm.byteLength);
	if (config.engine === "mimo") {
		const data = Buffer.concat([header, pcm]).toString("base64");
		return {
			headers: { "api-key": key, "Content-Type": "application/json" },
			body: JSON.stringify({
				model: "mimo-v2.5-asr",
				messages: [{ role: "user", content: [{ type: "input_audio", input_audio: { data, format: "wav" } }] }],
				asr_options: { language: config.mimoLanguage },
				stream: false,
			}),
		};
	}
	const form = new FormData();
	form.append("file", new Blob([header, pcm], { type: "audio/wav" }), "dictation.wav");
	if (config.engine !== "deepseek") {
		const model = config.engine === "openai" ? "gpt-transcribe" : config.engine === "groq" ? config.groqModel : config.customModel;
		form.append("model", model);
		form.append("response_format", "json");
		const languageHint = batchDictationLanguageHint(config.language);
		if (languageHint) form.append("language", languageHint);
	}
	return { headers: key ? { Authorization: `Bearer ${key}` } : undefined, body: form };
}

/** POST handler shared by the dynamic batch routes. Dependency injection is
 * limited to the transport and on-device inference for offline tests. */
export async function batchTranscriptionPost(request: Request, engineId: string, deps = { fetchFn: fetch, local: transcribeParakeet }): Promise<Response> {
	const refusal = apiRequestRefusal(request);
	if (refusal) return failure(refusal, 403);
	const engine = DICTATION_ENGINES.find(item => item.id === engineId);
	if (!engine || engine.id === "deepgram") return failure("Unknown batch dictation engine.", 404);
	if (request.headers.get("content-type") !== "application/octet-stream") return failure("Expected PCM audio.", 415);
	const config = recordingConfig(request);
	if (!config || config.engine !== engine.id) return failure("Invalid recording settings.");
	if (!stillCurrent(config)) return stale();
	if (engine.id === "custom" && (!config.customBaseUrl || !config.customModel)) return failure("Configure the custom transcription server and model in Settings first.", 503);

	let pcm: Uint8Array<ArrayBuffer>;
	try {
		pcm = await readBytes(request, engine.maxPcmBytes, request.signal);
	} catch (error) {
		if (request.signal.aborted) return failure("Dictation cancelled.", 499);
		if (!(error instanceof BodyLimitError)) return failure("Could not read dictation audio.");
		if (engine.id === "mimo") return failure("Recording exceeds MiMo’s 10 MB encoded audio limit.", 413);
		if (engine.id === "deepseek") return failure("Recording exceeds DeepSeek’s 120-second limit.", 413);
		return failure("Recording exceeds the ten-minute limit.", 413);
	}
	const announced = request.headers.get("content-length");
	if (!pcm.byteLength || pcm.byteLength % 2 !== 0 || (announced !== null && Number(announced) !== pcm.byteLength)) return failure("Invalid PCM audio.");
	// Upload yields. Reconfirm the snapshot immediately before choosing
	// routing/credentials; never process a clip under newly saved settings.
	if (!stillCurrent(config)) return stale();
	const signal = AbortSignal.any([request.signal, AbortSignal.timeout(300_000)]);
	try {
		signal.throwIfAborted();
		if (engine.id === "parakeet") {
			const text = await deps.local(pcm, signal);
			signal.throwIfAborted();
			return response({ text });
		}
		const { id, label } = engine;
		const key = (id === "custom" ? customSttKey(config.customBaseUrl) : keyValue(engine.keyId))?.trim() ?? "";
		if (id !== "custom" && !key) return failure(`${label} dictation needs an API key in Settings.`, 503);
		const endpoint = id === "custom" ? `${config.customBaseUrl}/audio/transcriptions` : TRANSCRIPTION_ENDPOINTS[id];
		const upstream = await deps.fetchFn(endpoint, {
			method: "POST", redirect: "error", cache: "no-store", signal,
			...transcriptionPayload(config, pcm, key),
		});
		if (!upstream.ok) {
			if (id === "openai" && [403, 404, 429].includes(upstream.status)) {
				return failure(await openAITranscriptionError(upstream, signal), 502);
			}
			void upstream.body?.cancel().catch(() => undefined);
			if (id === "deepseek") return failure(deepSeekTranscriptionError(upstream.status), 502);
			return failure(`${label} transcription failed (${upstream.status}).`, 502);
		}
		const result = JSON.parse(new TextDecoder().decode(await readBytes(upstream, RESPONSE_LIMIT, signal))) as {
			text?: unknown;
			choices?: { message?: { content?: unknown } }[];
		} | null;
		const text = id === "mimo" ? result?.choices?.[0]?.message?.content : result?.text;
		if (typeof text !== "string") return failure(`${label} returned an invalid transcription.`, 502);
		return response({ text });
	} catch {
		if (request.signal.aborted) return failure("Dictation cancelled.", 499);
		if (signal.aborted) return failure("Transcription timed out.", 504);
		return failure("Transcription could not be completed. Check your dictation provider settings and try again.", 502);
	}
}
