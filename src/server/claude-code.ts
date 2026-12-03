import { inspectClaudeInstallation } from "../agent/claude-code/installation.ts";
import { cancelClaudeLogin, ClaudeAuthError, claudeLoginProgress, claudeLogout, readClaudeAuth, startClaudeLogin } from "../agent/claude-code/auth.ts";
import type { ClaudeCodeAuthStatus } from "../core/contracts/claude-code.ts";
import { initAuthEnv } from "./keys.ts";
import { readBoundedJson } from "./custom-provider-body.ts";
import { browserOnlyMode } from "./desktop-access.ts";
import { subscriptionRequestOrigin } from "./web-subscription-http.ts";
import { claudeCodeEnabled } from "./claude-code-config.ts";

/** The Settings status seam: initialize provenance before any child env is copied. */
export async function claudeCodeInstallationStatus() {
	initAuthEnv();
	return inspectClaudeInstallation();
}

const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

/** Same-origin browser intent, not user authentication. No CORS grants.
 * A public/shared server still requires its own access-control boundary. */
function sameOriginRefusal(request: Request): Response | undefined {
	const origin = subscriptionRequestOrigin(request);
	const supplied = request.headers.get("origin");
	if (!origin
		|| request.headers.get("x-learnharness-claude-code") !== "1"
		|| request.headers.get("sec-fetch-site") === "cross-site"
		|| (request.method === "GET" ? supplied !== null && supplied !== origin : supplied !== origin)) {
		return Response.json({ error: "Claude Code checks require a same-origin LearnHarness request." }, { status: 403, headers: HEADERS });
	}
}

export async function claudeCodeInstallationResponse(
	request: Request,
	inspect = claudeCodeInstallationStatus,
	enabled = claudeCodeEnabled,
): Promise<Response> {
	if (request.method !== "GET") return Response.json({ error: "Claude Code checks require a same-origin LearnHarness request." }, { status: 403, headers: HEADERS });
	const refusal = sameOriginRefusal(request);
	if (refusal) return refusal;
	if (!enabled()) return Response.json({ error: "Claude Code is disabled." }, { status: 403, headers: HEADERS });
	return Response.json(await inspect(), { headers: HEADERS });
}

/** Claude Code sign-in through the CLI's own `claude auth` commands.
 * GET: sign-in status (`?progress=1`: only the login progress, without running the CLI).
 * POST {op: "login" | "cancel" | "logout"}: desktop app only, because the CLI and the
 * browser it opens belong to the server's machine and OS user. */
export async function claudeCodeAuthResponse(
	request: Request,
	enabled = claudeCodeEnabled,
	desktop = () => !browserOnlyMode(),
): Promise<Response> {
	const error = (message: string, status: number) => Response.json({ error: message }, { status, headers: HEADERS });
	if (request.method !== "GET" && request.method !== "POST") return error("Unsupported method.", 405);
	const refusal = sameOriginRefusal(request);
	if (refusal) return refusal;
	if (!enabled()) return error("Claude Code is disabled.", 403);
	initAuthEnv();
	if (request.method === "GET" && new URL(request.url).searchParams.get("progress") === "1") {
		return Response.json({ login: claudeLoginProgress() }, { headers: HEADERS });
	}
	if (request.method === "POST") {
		if (!desktop()) return error("Sign in from the LearnHarness desktop app, or run `claude auth login` in a terminal on this machine.", 403);
		if (request.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json") return error("Expected JSON.", 415);
		let op: unknown;
		try {
			const body = await readBoundedJson(request, 1024);
			op = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).op : undefined;
		} catch {
			return error("Invalid request.", 400);
		}
		try {
			if (op === "login") await startClaudeLogin();
			else if (op === "cancel") cancelClaudeLogin();
			else if (op === "logout") await claudeLogout();
			else return error("Unsupported operation.", 400);
		} catch (cause) {
			return error(cause instanceof ClaudeAuthError ? cause.message : "Claude Code's sign-in could not be changed.", 409);
		}
	}
	const status: ClaudeCodeAuthStatus = { ...await readClaudeAuth(), login: claudeLoginProgress(), controls: desktop() };
	return Response.json(status, { headers: HEADERS });
}
