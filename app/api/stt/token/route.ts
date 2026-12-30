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
import { isIP } from "node:net";
import { keyValue, serverLocale, serverTranslateFor } from "@/src/server";

/** Map an upstream Deepgram /auth/grant non-OK response to an actionable client message. */
function formatTokenGrantError(translate: ReturnType<typeof serverTranslateFor>, status: number, detail: string): string {
	if (status === 403) {
		return translate("dictationTokenErrors.deepgramMintForbidden");
	}
	if (status === 401) {
		return translate("dictationTokenErrors.deepgramAuthRejected");
	}
	return translate("dictationTokenErrors.tokenGrantFailed", { status, detail: detail.slice(0, 200) });
}

const NETWORK_CODES = new Set([
	"ETIMEDOUT", "ENETUNREACH", "EHOSTUNREACH", "ECONNREFUSED", "ECONNRESET",
	"ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT",
]);

/** Error messages and arbitrary cause fields can contain private data. Only
 * describe recognized network failures, with bounded numeric endpoints. */
function formatConnectFailures(cause: unknown): string[] {
	const attempts: unknown[] = cause instanceof AggregateError ? cause.errors : [cause];
	return attempts.slice(0, 8).flatMap((attempt) => {
		if (typeof attempt !== "object" || attempt === null) return [];
		const { code, address, port, hostname } = attempt as Record<string, unknown>;
		if (typeof code !== "string" || !NETWORK_CODES.has(code)) return [];
		if (typeof address === "string" && address.length <= 45 && !address.includes("%") &&
			typeof port === "number" && Number.isInteger(port) && port > 0 && port <= 65535) {
			const family = isIP(address);
			if (family === 4) return [`${code} ${address}:${port}`];
			if (family === 6) return [`${code} [${address}]:${port}`];
		}
		if (hostname === "api.deepgram.com") return [`${code} api.deepgram.com`];
		return [code];
	});
}

export async function GET() {
	const t = serverTranslateFor(serverLocale());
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
				{ message: formatTokenGrantError(t, res.status, detail) },
				{ status: 502 },
			);
		}
		const data = (await res.json()) as { access_token?: string };
		if (!data.access_token) {
			return Response.json({ message: t("dictationTokenErrors.grantNoToken") }, { status: 502 });
		}
		return Response.json({ token: data.access_token });
	} catch (error) {
		const detail = error instanceof Error ? formatConnectFailures(error.cause).join(", ") : "";
		const message = detail ? t("dictationTokenErrors.unreachableWithDetail", { detail }) : t("dictationTokenErrors.unreachableBare");
		console.error(`[stt] ${message}`);
		return Response.json({ message }, { status: 502 });
	}
}
