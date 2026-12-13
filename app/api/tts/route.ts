import type { LocalTtsEngine } from "@/src/core";
import { synthesizeLocalTts } from "@/src/server";

export const dynamic = "force-dynamic";

const ALLOWED_ENGINES = new Set<string>(["edge-neural", "kokoro", "macos-say"]);

export async function POST(request: Request) {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ error: "Invalid JSON body" }, { status: 400 });
	}

	if (!body || typeof body !== "object") {
		return Response.json({ error: "Body must be a JSON object" }, { status: 400 });
	}

	const rec = body as Record<string, unknown>;
	const text = typeof rec.text === "string" ? rec.text.trim() : "";
	if (!text) {
		return Response.json({ error: "text is required" }, { status: 400 });
	}
	if (text.length > 600) {
		return Response.json({ error: "text must be <= 600 characters" }, { status: 400 });
	}

	const engineRaw = typeof rec.engine === "string" ? rec.engine : "edge-neural";
	const engine = (ALLOWED_ENGINES.has(engineRaw) ? engineRaw : "edge-neural") as LocalTtsEngine;
	const voice = typeof rec.voice === "string" ? rec.voice : "auto";
	const rate = typeof rec.rate === "number" && Number.isFinite(rec.rate) ? rec.rate : 1.04;

	try {
		const result = await synthesizeLocalTts({ text, engine, voice, rate });
		const headers = new Headers({
			"Content-Type": result.contentType,
			"Content-Length": String(result.audio.byteLength),
			"Cache-Control": "no-store",
			"X-TTS-Engine": result.engine,
		});
		if (result.fallbackReason) {
			headers.set("X-TTS-Fallback", result.fallbackReason);
		}
		return new Response(new Uint8Array(result.audio), { status: 200, headers });
	} catch (err) {
		const message = err instanceof Error ? err.message : "Local TTS synthesis failed";
		return Response.json({ error: message }, { status: 503 });
	}
}
