import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { HexModelInfo, HexSttStatus } from "../core/hex-stt.ts";
import { readBytes } from "./bounded-read.ts";

export interface HexSttDeps {
	fetchFn?: typeof fetch;
	discoveryFile?: string;
}

/** A failure with the LearnHarness response status it maps to: 503 is
 *  setup-fixable, 502 is a transient or upstream fault. */
export class HexSttError extends Error {
	constructor(readonly status: number, message: string) {
		super(message);
	}
}

const DISCOVERY_LIMIT = 16 * 1024;
const RESPONSE_LIMIT = 1024 * 1024;
const ERROR_LIMIT = 16 * 1024;
const NOT_RUNNING = "Hex is not running. Open Hex, then try again.";
const GENERIC = "Hex transcription failed. Check Hex is running and try again.";

function discoveryFile(deps: HexSttDeps): string {
	if (deps.discoveryFile) return deps.discoveryFile;
	const configured = process.env.LH_HEX_DISCOVERY_FILE;
	if (configured) return configured;
	if (process.platform === "darwin") return path.join(os.homedir(), "Library", "Application Support", "hex", "local-api.json");
	if (process.platform === "win32") return path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "hex", "local-api.json");
	return path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"), "hex", "local-api.json");
}

type Discovery =
	| { state: "ready"; url: string; token: string }
	| { state: "incompatible"; apiVersion: string };

/** Read the local API document fresh on every call: Hex rewrites it on each
 *  start, so a cached port or token would outlive the process that issued it. */
async function readDiscovery(deps: HexSttDeps): Promise<Discovery | null> {
	let raw: string;
	try {
		const fd = fs.openSync(discoveryFile(deps), fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
		try {
			if (!fs.fstatSync(fd).isFile()) return null;
			const buffer = Buffer.alloc(DISCOVERY_LIMIT + 1);
			const read = fs.readSync(fd, buffer, 0, buffer.length, 0);
			if (read > DISCOVERY_LIMIT) return null;
			raw = buffer.subarray(0, read).toString("utf8");
		} finally {
			fs.closeSync(fd);
		}
	} catch {
		return null;
	}
	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch {
		return null;
	}
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const { port, token, apiVersion } = value as Record<string, unknown>;
	if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) return null;
	if (typeof token !== "string" || token.length < 1 || token.length > 512) return null;
	if (typeof apiVersion !== "string") return null;
	if (apiVersion !== "2") return { state: "incompatible", apiVersion: apiVersion.slice(0, 32) };
	return { state: "ready", url: `http://127.0.0.1:${port}`, token };
}

/** Keep what the shared model type can represent; an entry without a usable
 *  id is the only reason to drop one. */
function parseModels(body: unknown): HexModelInfo[] {
	const list = Array.isArray(body) ? body
		: body && typeof body === "object" && Array.isArray((body as { models?: unknown }).models) ? (body as { models: unknown[] }).models
			: [];
	const models: HexModelInfo[] = [];
	for (const entry of list) {
		if (!entry || typeof entry !== "object") continue;
		const raw = entry as Record<string, unknown>;
		if (typeof raw.id !== "string" || !raw.id || raw.id.length > 256) continue;
		models.push({
			id: raw.id,
			name: typeof raw.name === "string" ? raw.name : raw.id,
			installed: raw.installed === true,
			languages: Array.isArray(raw.languages) ? raw.languages.filter((item): item is string => typeof item === "string") : [],
			supportsLanguageDetection: raw.supportsLanguageDetection === true,
		});
	}
	return models;
}

/** Probe the local API document and, when it is compatible, its model list.
 *  A missing or unusable document reads as not-running; a compatible document
 *  whose model list cannot be read reads as unreachable. */
export async function hexSttStatus(deps: HexSttDeps = {}): Promise<HexSttStatus> {
	const discovery = await readDiscovery(deps);
	if (!discovery) return { state: "not-running" };
	if (discovery.state === "incompatible") return { state: "incompatible", apiVersion: discovery.apiVersion };
	const signal = AbortSignal.timeout(3000);
	try {
		const upstream = await (deps.fetchFn ?? fetch)(`${discovery.url}/models`, {
			method: "GET",
			redirect: "error",
			cache: "no-store",
			headers: { Authorization: `Bearer ${discovery.token}` },
			signal,
		});
		if (!upstream.ok) {
			void upstream.body?.cancel().catch(() => undefined);
			return { state: "unreachable" };
		}
		const body = JSON.parse(new TextDecoder().decode(await readBytes(upstream, RESPONSE_LIMIT, signal))) as unknown;
		return { state: "ready", models: parseModels(body) };
	} catch {
		return { state: "unreachable" };
	}
}

export async function hexSttStatusResponse(deps: HexSttDeps = {}): Promise<Response> {
	return Response.json(await hexSttStatus(deps), { headers: { "Cache-Control": "no-store" } });
}

/** The port and token never leave this module: callers see only the mapped
 *  status or message. */
export async function transcribeHex(
	audio: Blob,
	model: string,
	languageHint: string | undefined,
	signal: AbortSignal,
	deps: HexSttDeps = {},
): Promise<string> {
	const discovery = await readDiscovery(deps);
	if (!discovery) throw new HexSttError(503, NOT_RUNNING);
	if (discovery.state === "incompatible") throw new HexSttError(503, `This Hex uses local API ${discovery.apiVersion}, not 2. Update Hex or LearnHarness.`);
	signal.throwIfAborted();
	const payload = new Uint8Array(await audio.arrayBuffer());
	const query = new URLSearchParams({ model });
	if (languageHint) query.set("language", languageHint);
	let upstream: Response;
	try {
		upstream = await (deps.fetchFn ?? fetch)(`${discovery.url}/transcriptions?${query}`, {
			method: "POST",
			redirect: "error",
			cache: "no-store",
			signal,
			headers: {
				Authorization: `Bearer ${discovery.token}`,
				"Content-Type": "audio/wav",
				"Content-Length": String(payload.byteLength),
			},
			body: payload,
		});
	} catch (error) {
		if (signal.aborted) throw error;
		const cause = error instanceof Error ? error.cause : undefined;
		const code = cause && typeof cause === "object" && "code" in cause ? cause.code : undefined;
		throw code === "ECONNREFUSED" ? new HexSttError(503, NOT_RUNNING) : new HexSttError(502, GENERIC);
	}
	if (!upstream.ok) {
		let body: unknown;
		try {
			body = JSON.parse(new TextDecoder().decode(await readBytes(upstream, ERROR_LIMIT, signal)));
		} catch {
			signal.throwIfAborted();
		}
		throw transcriptionFailure(upstream.status, errorCode(body), model, languageHint);
	}
	let result: unknown;
	try {
		result = JSON.parse(new TextDecoder().decode(await readBytes(upstream, RESPONSE_LIMIT, signal)));
	} catch {
		signal.throwIfAborted();
		throw new HexSttError(502, GENERIC);
	}
	const transcript = result && typeof result === "object" ? (result as { transcript?: unknown }).transcript : undefined;
	if (typeof transcript !== "string") throw new HexSttError(502, GENERIC);
	return transcript;
}

/** Accept the code where a small local API would put it; never surface any
 *  other upstream field. */
function errorCode(body: unknown): unknown {
	if (!body || typeof body !== "object") return undefined;
	const raw = body as Record<string, unknown>;
	if (typeof raw.error === "string") return raw.error;
	if (raw.error && typeof raw.error === "object") {
		const code = (raw.error as Record<string, unknown>).code;
		if (code !== undefined) return code;
	}
	return raw.code;
}

/** Map only known codes; every message is ours, so upstream text (which may
 *  name paths or models) never reaches the learner. */
function transcriptionFailure(status: number, code: unknown, model: string, languageHint: string | undefined): HexSttError {
	if (status === 401) return new HexSttError(502, "Hex rejected the local connection. Restart Hex and try again.");
	switch (code) {
		case "unknown-model": return new HexSttError(503, `Hex model ${model} is not available. Choose a Hex model in Settings.`);
		case "model-not-ready": return new HexSttError(503, `Install ${model} in Hex, or choose another Hex model in Settings.`);
		case "unsupported-model": return new HexSttError(503, `${model} does not support ${languageHint ?? "that language"}. Change the dictation language or Hex model in Settings.`);
		case "queue-full": return new HexSttError(502, "Hex is busy with another transcription. Try again in a moment.");
		case "cancelled":
		case "service-gone":
		case "shutting-down": return new HexSttError(502, "Hex stopped before finishing. Check Hex is running and try again.");
		case "model-load-failed":
		case "transcription-failed": return new HexSttError(502, "Hex could not transcribe this recording.");
	}
	if (status === 500) return new HexSttError(502, "Hex could not transcribe this recording.");
	return new HexSttError(502, GENERIC);
}
