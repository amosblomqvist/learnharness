import { closeAllLiveAcpSessions } from "../agent/antigravity/acp-agent.ts";
import { inspectAntigravityInstallation } from "../agent/antigravity/installation.ts";
import { createAntigravitySignIn, type SignInStatus } from "../agent/antigravity/sign-in.ts";
import { discoverAntigravityModels } from "../agent/antigravity/session-models.ts";
import { externalCliEnv } from "../core/auth-env.ts";
import { initAuthEnv } from "./keys.ts";
import { subscriptionRequestOrigin } from "./web-subscription-http.ts";
import { antigravityEnabled } from "./antigravity-config.ts";

/** The Settings status seam: initialize provenance before any child env is copied. */
export async function antigravityInstallationStatus() {
	initAuthEnv();
	return inspectAntigravityInstallation();
}

export interface AntigravitySignInService {
	status(): SignInStatus;
	start(): SignInStatus;
	submit(code: string): SignInStatus;
	cancel(): SignInStatus;
	signOut(): Promise<SignInStatus>;
	takeBrowserLink(id: string): string | undefined;
}

const SIGN_IN_KEY = Symbol.for("lh.antigravity.sign-in");

/** One sign-in per server process: the flow outlives a single request. */
export function antigravitySignIn(): AntigravitySignInService {
	const global = globalThis as typeof globalThis & { [SIGN_IN_KEY]?: AntigravitySignInService };
	return global[SIGN_IN_KEY] ??= createAntigravitySignIn({
		baseEnv: () => { initAuthEnv(); return externalCliEnv(); },
		closeLiveSessions: closeAllLiveAcpSessions,
		discoverModels: () => { initAuthEnv(); return discoverAntigravityModels({ baseEnv: externalCliEnv() }); },
	});
}

const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const MAX_BODY_BYTES = 16_384;
const LINK_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function error(message: string, status: number): Response {
	return Response.json({ error: message }, { status, headers: HEADERS });
}

/** One-use same-origin navigation to Google's sign-in page, as for the
 *  subscription sign-ins: the link goes only to a top-level redirect, never to
 *  status JSON or application JS. GET is the app's own tab; POST is the
 *  desktop app's main process, which opens the page in the system browser. */
export async function antigravityBrowserResponse(
	request: Request,
	signIn: Pick<AntigravitySignInService, "takeBrowserLink"> = antigravitySignIn(),
	enabled = antigravityEnabled,
): Promise<Response> {
	const headers = { ...HEADERS, "Referrer-Policy": "no-referrer" };
	const allowed = request.method === "POST"
		? sameOriginRefusal(request) === null
		: request.method === "GET" && subscriptionRequestOrigin(request) !== undefined && request.headers.get("sec-fetch-site") === "same-origin";
	if (!allowed || !enabled()) return Response.json({ error: "Open Antigravity sign-in from LearnHarness." }, { status: 403, headers });
	const id = new URL(request.url).searchParams.get("id") ?? "";
	const target = LINK_ID.test(id) ? signIn.takeBrowserLink(id) : undefined;
	if (!target) return Response.json({ error: "This sign-in link is no longer available. Open it again from Settings." }, { status: 410, headers });
	return new Response(null, { status: 303, headers: { ...headers, Location: target } });
}

/** Same-origin browser intent, not user authentication. No CORS grants.
 *  A read may omit Origin (browsers do on same-origin GET); an action may not. */
function sameOriginRefusal(request: Request): Response | null {
	const origin = subscriptionRequestOrigin(request);
	const supplied = request.headers.get("origin");
	if (!origin
		|| request.headers.get("x-learnharness-antigravity") !== "1"
		|| request.headers.get("sec-fetch-site") === "cross-site"
		|| (request.method === "GET" ? supplied !== null && supplied !== origin : supplied !== origin)) {
		return error("Antigravity checks require a same-origin LearnHarness request.", 403);
	}
	return null;
}

/** GET: installation/version plus the sign-in state (token presence only; never read).
 *  `?only=sign-in` skips the version check, for following a sign-in in progress. */
export async function antigravityInstallationResponse(
	request: Request,
	inspect = antigravityInstallationStatus,
	enabled = antigravityEnabled,
	signIn: Pick<AntigravitySignInService, "status"> = antigravitySignIn(),
): Promise<Response> {
	if (request.method !== "GET") return error("Method not allowed.", 405);
	const refused = sameOriginRefusal(request);
	if (refused) return refused;
	if (!enabled()) return error("Antigravity is disabled.", 403);
	if (new URL(request.url).searchParams.get("only") === "sign-in") return Response.json({ signIn: signIn.status() }, { headers: HEADERS });
	return Response.json({ ...(await inspect()), signIn: signIn.status() }, { headers: HEADERS });
}

class RequestTooLarge extends Error {}

/** Bounds both the advertised and the streamed size before parsing. */
async function readSmallJson(request: Request): Promise<unknown> {
	if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) throw new RequestTooLarge();
	const reader = request.body?.getReader();
	if (!reader) return undefined;
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		for (;;) {
			const next = await reader.read();
			if (next.done) break;
			size += next.value.byteLength;
			if (size > MAX_BODY_BYTES) { await reader.cancel(); throw new RequestTooLarge(); }
			chunks.push(next.value);
		}
	} finally { reader.releaseLock(); }
	return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/** POST {op: "start" | "submit" | "cancel" | "sign-out", code?}: drive the in-app sign-in. */
export async function antigravitySignInResponse(
	request: Request,
	signIn: AntigravitySignInService = antigravitySignIn(),
	enabled = antigravityEnabled,
): Promise<Response> {
	const refused = sameOriginRefusal(request);
	if (refused) return refused;
	if (!enabled()) return error("Antigravity is disabled.", 403);
	if (request.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json") return error("Expected JSON.", 415);
	let body: { op?: unknown; code?: unknown };
	try {
		const parsed = await readSmallJson(request);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return error("Invalid JSON body", 400);
		body = parsed as typeof body;
	} catch (caught) {
		return caught instanceof RequestTooLarge ? error("Request too large.", 413) : error("Invalid JSON body", 400);
	}
	try {
		switch (body.op) {
			case "start": return Response.json(signIn.start(), { headers: HEADERS });
			case "submit":
				if (typeof body.code !== "string") return error("code must be a string", 400);
				return Response.json(signIn.submit(body.code), { headers: HEADERS });
			case "cancel": return Response.json(signIn.cancel(), { headers: HEADERS });
			case "sign-out": return Response.json(await signIn.signOut(), { headers: HEADERS });
			default: return error("Unknown sign-in action.", 400);
		}
	} catch {
		return error("Antigravity sign-in could not be changed. Close other Antigravity windows, then try again.", 500);
	}
}
