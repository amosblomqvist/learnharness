import { NATIVE_SUBSCRIPTIONS } from "../core/contracts/subscriptions.ts";
import { subscriptionRequestOrigin } from "./desktop-access.ts";
import { serverLocale, serverTranslate } from "./i18n.ts";
import { webSubscriptionOwner, webSubscriptionsEnabled, webSubscriptionStatus } from "./web-subscriptions.ts";

// Lives in desktop-access.ts so proxy.ts can share it without loading the
// subscription runtime; re-exported for existing callers.
export { subscriptionRequestOrigin };

const HEADERS = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" };
function authorized(request: Request): boolean {
	const origin = subscriptionRequestOrigin(request);
	if (!origin || request.headers.get("x-learnharness-subscriptions") !== "1") return false;
	if (request.headers.get("sec-fetch-site") === "cross-site") return false;
	const supplied = request.headers.get("origin");
	return request.method === "GET" ? !supplied || supplied === origin : supplied === origin;
}
function error(message: string, status: number) { return Response.json({ error: message }, { status, headers: HEADERS }); }
// The controls-route bodies stay EN-only by design: the web client throws its
// own message on a non-ok response (it never reads these bodies), and every
// UI call site replaces that with catalog-rendered text, so these raw strings
// are invisible to the learner. Documented in tests/subscription-browser-i18n.test.ts.
export async function subscriptionControlsResponse(request: Request): Promise<Response> {
	if (!webSubscriptionsEnabled()) return error("Web subscription controls are unavailable in desktop-owned mode.", 404);
	if (!authorized(request)) return error("Subscription controls require a same-origin LearnHarness request.", 403);
	try {
		if (request.method === "GET") return Response.json(await webSubscriptionStatus(), { headers: HEADERS });
		if (request.method !== "POST") return error("Unsupported method.", 405);
		if (request.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json") return error("Expected JSON.", 415);
		// Bound both advertised and streamed input before parsing commands.
		if (Number(request.headers.get("content-length")) > 16384) return error("Request too large.", 413);
		const reader = request.body?.getReader();
		if (!reader) return error("Expected a command.", 400);
		const chunks: Uint8Array[] = []; let size = 0;
		try {
			for (;;) {
				const next = await reader.read(); if (next.done) break;
				size += next.value.byteLength;
				if (size > 16384) { await reader.cancel(); return error("Request too large.", 413); }
				chunks.push(next.value);
			}
		} finally { reader.releaseLock(); }
		const command: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
		if (!command || typeof command !== "object" || Array.isArray(command)) return error("Invalid command.", 400);
		const fields = command as Record<string, unknown>;
		const providerId = fields.providerId;
		if (providerId !== "chatgpt" && !NATIVE_SUBSCRIPTIONS.some((provider) => provider.providerId === providerId)) return error("Unsupported connection.", 400);
		const allowed = providerId === "chatgpt" ? ["login", "cancel", "select", "disconnect", "logout", "consent"] : ["login", "cancel", "respond", "open", "retry", "disconnect", "consent"];
		if (typeof fields.op !== "string" || !allowed.includes(fields.op)) return error("Unsupported control.", 400);
		return Response.json(await webSubscriptionOwner().control(providerId as string, fields, subscriptionRequestOrigin(request)!), { headers: HEADERS });
	} catch {
		return error("The subscription connection could not be changed. Retry or reconnect in Providers.", 400);
	}
}
/** One-use same-origin navigation. Full provider authorization URLs go only to
 * a top-level browser redirect, never status JSON, the SSE bus or application JS.
 * The error bodies ARE learner-visible (the sign-in tab renders them raw), so
 * they translate per request from the settings record (variant A): a language
 * switch needs no restart, and the tab shows the language current when it
 * loads. The 410 reuses settings.subscriptions.errors.interaction — the SAME
 * leaf the Electron owner mirror renders (one string, one translation). */
export async function subscriptionBrowserResponse(request: Request): Promise<Response> {
	const locale = serverLocale();
	const t = (key: string) => serverTranslate(locale, key);
	if (!webSubscriptionsEnabled()) return error(t("subscriptionBrowser.unavailable"), 404);
	const origin = subscriptionRequestOrigin(request);
	if (!origin || (request.method === "POST" ? !authorized(request) : request.headers.get("sec-fetch-site") !== "same-origin")) return error(t("subscriptionBrowser.openFromLearnHarness"), 403);
	const id = new URL(request.url).searchParams.get("id");
	if (!id || !/^[0-9a-f-]{36}$/.test(id)) return error(t("settings.subscriptions.errors.interaction"), 410);
	const target = await webSubscriptionOwner().takeBrowserAction(id, origin);
	if (!target) return error(t("settings.subscriptions.errors.interaction"), 410);
	return new Response(null, { status: 303, headers: { ...HEADERS, Location: target } });
}
