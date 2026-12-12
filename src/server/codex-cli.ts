import { inspectCodexCliAuth } from "../agent/codex-cli/auth.ts";
import { getCodexCliModels } from "../agent/codex-cli/provider.ts";
import type { CodexCliStatus } from "../core/contracts/codex-cli.ts";
import { codexCliEnabled } from "./codex-cli-config.ts";
import { subscriptionRequestOrigin } from "./web-subscription-http.ts";

const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

export function codexCliStatus(): CodexCliStatus {
	return inspectCodexCliAuth(getCodexCliModels().length);
}

/** Same-origin browser intent, matching /api/claude-code. */
export async function codexCliStatusResponse(
	request: Request,
	inspect: () => CodexCliStatus = codexCliStatus,
	enabled: () => boolean = codexCliEnabled,
): Promise<Response> {
	const origin = subscriptionRequestOrigin(request);
	const supplied = request.headers.get("origin");
	if (
		request.method !== "GET"
		|| !origin
		|| request.headers.get("x-learnharness-codex-cli") !== "1"
		|| request.headers.get("sec-fetch-site") === "cross-site"
		|| (supplied !== null && supplied !== origin)
	) {
		return Response.json(
			{ error: "Codex OAuth checks require a same-origin LearnHarness request." },
			{ status: 403, headers: HEADERS },
		);
	}
	if (!enabled()) {
		return Response.json({ error: "Codex OAuth is disabled." }, { status: 403, headers: HEADERS });
	}
	return Response.json(inspect(), { headers: HEADERS });
}
