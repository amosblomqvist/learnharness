/**
 * POST-less BYOK mint: the renderer never holds the real Deepgram key.
 *
 * The key lives server-side only (auth.json → process.env in the desktop
 * app; .env.local in dev — same seam as OPENROUTER_API_KEY). A dictation
 * run starts here: mint a short-lived access token (TTL 300s — a run can
 * outlast the 30s default), the renderer opens its WebSocket to Deepgram
 * with it, and audio flows renderer → Deepgram directly, never through
 * this server. The token is only checked at the WebSocket handshake, so
 * long dictation sessions survive the TTL fine (Deepgram docs).
 *
 * NOTE: the key needs ≥ Member permission in the Deepgram console to call
 * /auth/grant (their docs, token-based auth FAQ) — plain read/transcribe
 * keys return FORBIDDEN here.
 */
import { keyValue } from "@/src/server";

interface DeepgramErrorBody {
	code?: string;
	msg?: string;
}

/** Extract clean code/message fields from a Deepgram error body without leaking raw JSON. */
function parseDeepgramError(detail: string): DeepgramErrorBody | null {
	const trimmed = detail.trim();
	if (!trimmed.startsWith("{")) return null;
	try {
		const parsed = JSON.parse(trimmed) as Record<string, unknown>;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
		const code = typeof parsed.err_code === "string" && parsed.err_code.trim() ? parsed.err_code.trim() : undefined;
		const rawMsg =
			typeof parsed.err_msg === "string" ? parsed.err_msg : typeof parsed.message === "string" ? parsed.message : undefined;
		const msg = rawMsg?.trim() ? rawMsg.trim() : undefined;
		return { code, msg };
	} catch {
		return null;
	}
}

/** Map an upstream Deepgram /auth/grant non-OK response to an actionable client message. */
function formatTokenGrantError(status: number, detail: string): string {
	if (status === 403) {
		const trimmed = detail.trim();
		const parsed = parseDeepgramError(trimmed);
		const code = parsed?.code ?? "FORBIDDEN";
		const plainReason = !parsed && trimmed && !trimmed.startsWith("{") ? trimmed.slice(0, 120) : undefined;
		const reason = parsed?.msg ?? plainReason;
		const statusLabel = reason ? `403 ${code} — ${reason}` : `403 ${code}`;
		return `Deepgram rejected token minting (${statusLabel}): your API key lacks permission to mint temporary dictation tokens and needs the Member role (or higher) in the Deepgram console.`;
	}
	if (status === 401) {
		return "Deepgram rejected the API key (401): your Deepgram API key is invalid or revoked. Check or replace it in Settings → Keys.";
	}
	return `Deepgram token grant failed (${status}): ${detail.slice(0, 200)}`;
}

export async function GET() {
	const key = keyValue("DEEPGRAM_API_KEY");
	if (!key) {
		return Response.json(
			{ message: "No DEEPGRAM_API_KEY — add it to auth.json (desktop) or .env.local (dev)." },
			{ status: 503 },
		);
	}

	try {
		const res = await fetch("https://api.deepgram.com/v1/auth/grant", {
			method: "POST",
			headers: { Authorization: `Token ${key}`, "Content-Type": "application/json" },
			body: JSON.stringify({ ttl_seconds: 300 }),
		});
		if (!res.ok) {
			const detail = await res.text();
			return Response.json(
				{ message: formatTokenGrantError(res.status, detail) },
				{ status: 502 },
			);
		}
		const data = (await res.json()) as { access_token?: string };
		if (!data.access_token) {
			return Response.json({ message: "Deepgram grant returned no token" }, { status: 502 });
		}
		return Response.json({ token: data.access_token });
	} catch {
		return Response.json({ message: "Deepgram unreachable" }, { status: 502 });
	}
}
