import { closeAllLiveAcpSessions } from "../agent/antigravity/acp-agent.ts";
import { inspectAntigravityInstallation } from "../agent/antigravity/installation.ts";
import { createAntigravitySignIn, type SignInStatus } from "../agent/antigravity/sign-in.ts";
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
}

const SIGN_IN_KEY = Symbol.for("lh.antigravity.sign-in");

/** One sign-in per server process: the flow outlives a single request. */
export function antigravitySignIn(): AntigravitySignInService {
	const global = globalThis as typeof globalThis & { [SIGN_IN_KEY]?: AntigravitySignInService };
	return global[SIGN_IN_KEY] ??= createAntigravitySignIn({
		baseEnv: () => { initAuthEnv(); return externalCliEnv(); },
		closeLiveSessions: closeAllLiveAcpSessions,
	});
}

const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

/** Same-origin browser intent, not user authentication. No CORS grants. */
function sameOriginRefusal(request: Request): Response | null {
	const origin = subscriptionRequestOrigin(request);
	const supplied = request.headers.get("origin");
	if (!origin
		|| request.headers.get("x-learnharness-antigravity") !== "1"
		|| request.headers.get("sec-fetch-site") === "cross-site"
		|| (supplied !== null && supplied !== origin)) {
		return Response.json({ error: "Antigravity checks require a same-origin LearnHarness request." }, { status: 403, headers: HEADERS });
	}
	return null;
}

/** GET: installation/version plus the sign-in state (token presence only; never read). */
export async function antigravityInstallationResponse(
	request: Request,
	inspect = antigravityInstallationStatus,
	enabled = antigravityEnabled,
	signIn: Pick<AntigravitySignInService, "status"> = antigravitySignIn(),
): Promise<Response> {
	if (request.method !== "GET") return Response.json({ error: "Method not allowed." }, { status: 405, headers: HEADERS });
	const refused = sameOriginRefusal(request);
	if (refused) return refused;
	if (!enabled()) return Response.json({ error: "Antigravity is disabled." }, { status: 403, headers: HEADERS });
	return Response.json({ ...(await inspect()), signIn: signIn.status() }, { headers: HEADERS });
}

/** POST {op: "start" | "submit" | "cancel" | "sign-out", code?}: drive the in-app sign-in. */
export async function antigravitySignInResponse(
	request: Request,
	signIn: AntigravitySignInService = antigravitySignIn(),
	enabled = antigravityEnabled,
): Promise<Response> {
	const refused = sameOriginRefusal(request);
	if (refused) return refused;
	if (!enabled()) return Response.json({ error: "Antigravity is disabled." }, { status: 403, headers: HEADERS });
	let body: { op?: unknown; code?: unknown };
	try { body = await request.json() as typeof body; } catch { return Response.json({ error: "Invalid JSON body" }, { status: 400, headers: HEADERS }); }
	switch (body.op) {
		case "start": return Response.json(signIn.start(), { headers: HEADERS });
		case "submit":
			if (typeof body.code !== "string") return Response.json({ error: "code must be a string" }, { status: 400, headers: HEADERS });
			return Response.json(signIn.submit(body.code), { headers: HEADERS });
		case "cancel": return Response.json(signIn.cancel(), { headers: HEADERS });
		case "sign-out": return Response.json(await signIn.signOut(), { headers: HEADERS });
		default: return Response.json({ error: "Unknown sign-in action." }, { status: 400, headers: HEADERS });
	}
}
