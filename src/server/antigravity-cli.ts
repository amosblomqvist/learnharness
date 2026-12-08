import {
	inspectAntigravityAuth,
	launchAntigravityLogin,
	logoutAntigravityCli,
} from "../agent/antigravity-cli/auth.ts";
import { inspectAntigravityInstallation } from "../agent/antigravity-cli/installation.ts";
import { refreshAntigravityModels } from "../agent/antigravity-cli/provider.ts";
import type { AntigravityCliAuthStatus, AntigravityCliStatus } from "../core/contracts/antigravity-cli.ts";
import { readSettings, writeSettings } from "../store/settings.ts";
import { antigravityCliEnabled } from "./antigravity-cli-config.ts";
import { initAuthEnv } from "./keys.ts";
import { subscriptionRequestOrigin } from "./web-subscription-http.ts";

const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

function authorizedAntigravityRequest(request: Request): boolean {
	const origin = subscriptionRequestOrigin(request);
	const supplied = request.headers.get("origin");
	if (!origin || request.headers.get("x-learnharness-antigravity-cli") !== "1") return false;
	if (request.headers.get("sec-fetch-site") === "cross-site") return false;
	return request.method === "GET" ? (supplied === null || supplied === origin) : supplied === origin;
}

export async function antigravityCliInstallationStatus(deps: {
	inspect?: () => Promise<AntigravityCliStatus>;
	inspectAuth?: () => Promise<AntigravityCliAuthStatus>;
	refreshModels?: (opts?: { force?: boolean }) => Promise<readonly unknown[]>;
} = {}): Promise<AntigravityCliStatus> {
	initAuthEnv();
	const status = await (deps.inspect ?? inspectAntigravityInstallation)();
	if (status.state !== "meets-minimum") return status;
	const [auth, models] = await Promise.all([
		(deps.inspectAuth ?? (() => inspectAntigravityAuth()))(),
		(deps.refreshModels ?? refreshAntigravityModels)(),
	]);
	return { ...status, auth, modelCount: models.length };
}

export async function antigravityCliGetResponse(
	request: Request,
	inspect: () => Promise<AntigravityCliStatus> = antigravityCliInstallationStatus,
	enabled: () => boolean = antigravityCliEnabled,
): Promise<Response> {
	if (request.method !== "GET" || !authorizedAntigravityRequest(request)) {
		return Response.json(
			{ error: "Antigravity CLI checks require a same-origin LearnHarness request." },
			{ status: 403, headers: HEADERS },
		);
	}
	if (!enabled()) {
		return Response.json({ error: "Antigravity CLI is disabled." }, { status: 403, headers: HEADERS });
	}
	return Response.json(await inspect(), { headers: HEADERS });
}

export async function antigravityCliPutResponse(
	request: Request,
	deps: {
		readRecord?: typeof readSettings;
		writeRecord?: typeof writeSettings;
		trustedMutation?: (req: Request) => boolean;
	} = {},
): Promise<Response> {
	if (
		request.method !== "PUT"
		|| !authorizedAntigravityRequest(request)
		|| (deps.trustedMutation && !deps.trustedMutation(request))
	) {
		return Response.json(
			{ error: "Antigravity CLI settings require a trusted same-origin request." },
			{ status: 403, headers: HEADERS },
		);
	}
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ error: "Invalid JSON body." }, { status: 400, headers: HEADERS });
	}
	if (
		!body
		|| typeof body !== "object"
		|| Array.isArray(body)
		|| typeof (body as Record<string, unknown>).enabled !== "boolean"
	) {
		return Response.json({ error: "enabled must be a boolean." }, { status: 400, headers: HEADERS });
	}
	const enabled = (body as { enabled: boolean }).enabled;
	const readRecord = deps.readRecord ?? readSettings;
	const writeRecord = deps.writeRecord ?? writeSettings;
	const record = readRecord() ?? { version: 1 };
	const stored = writeRecord({ ...record, antigravityCli: { enabled } });
	return Response.json({ settings: stored }, { headers: HEADERS });
}

export async function antigravityCliAuthResponse(
	request: Request,
	deps: {
		enabled?: () => boolean;
		inspect?: () => Promise<AntigravityCliStatus>;
		launchLogin?: typeof launchAntigravityLogin;
		runLogout?: typeof logoutAntigravityCli;
		trustedMutation?: (req: Request) => boolean;
	} = {},
): Promise<Response> {
	if (
		request.method !== "POST"
		|| !authorizedAntigravityRequest(request)
		|| (deps.trustedMutation && !deps.trustedMutation(request))
	) {
		return Response.json(
			{ error: "Antigravity CLI authentication requires a trusted same-origin request." },
			{ status: 403, headers: HEADERS },
		);
	}
	if (!(deps.enabled ?? antigravityCliEnabled)()) {
		return Response.json({ error: "Antigravity CLI is disabled." }, { status: 403, headers: HEADERS });
	}

	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ error: "Invalid JSON body." }, { status: 400, headers: HEADERS });
	}
	const parsedRecord = body && typeof body === "object" && !Array.isArray(body)
		? (body as Record<string, unknown>)
		: null;
	const action = parsedRecord?.action;
	const force = parsedRecord?.force === true;
	if (action !== "login" && action !== "logout") {
		return Response.json({ error: 'action must be "login" or "logout".' }, { status: 400, headers: HEADERS });
	}

	if (action === "logout") {
		const outcome = await (deps.runLogout ?? logoutAntigravityCli)();
		return Response.json(outcome, { status: outcome.ok ? 200 : 500, headers: HEADERS });
	}

	initAuthEnv();
	const status = await (deps.inspect ?? inspectAntigravityInstallation)();
	if (status.state !== "meets-minimum") {
		return Response.json(
			{ error: "Antigravity CLI (`agy`) is not installed or needs an update.", status },
			{ status: 409, headers: HEADERS },
		);
	}

	const outcome = await (deps.launchLogin ?? launchAntigravityLogin)({ force });
	return Response.json(outcome, { status: outcome.ok ? 200 : 409, headers: HEADERS });
}
