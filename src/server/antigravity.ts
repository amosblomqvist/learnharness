import { createTeacherTools } from "../agent/tools.ts";
import { createQuerySessionsTool } from "../agent/tools/query-sessions.ts";
import { createGrepSessionsTool } from "../agent/tools/grep-sessions.ts";
import { measureAntigravityToolBudget } from "../agent/antigravity/tool-budget.ts";
import { QUERY_SESSIONS_TOOL, resolveSettings, type AntigravityToolBudget } from "../core/index.ts";
import { readSettings } from "../store/settings.ts";
import { antigravityEnabled, refreshAntigravityCatalog } from "./antigravity-config.ts";
import { getPluginAgentContributions } from "./plugins.ts";
import { subscriptionRequestOrigin } from "./web-subscription-http.ts";

/** Estimate the active teacher MCP tool payload size for Antigravity CLI
 *  from current settings and enabled plugin contributions. Best-effort:
 *  never throws or blocks the installation check. */
export async function measureCurrentAntigravityToolBudget(): Promise<AntigravityToolBudget | undefined> {
	try {
		const toggles = resolveSettings(readSettings()).agent.tools;
		const noopStore = { getChat: () => undefined } as never;
		const teacherTools = Object.values(createTeacherTools(
			{ chatId: "__budget__", chatStore: noopStore, jobStore: {} as never, spawn: () => {} },
			toggles,
		));
		const sessionTools = toggles[QUERY_SESSIONS_TOOL] !== false
			? [
				createQuerySessionsTool(async () => { throw new Error("unused"); }),
				createGrepSessionsTool(async () => { throw new Error("unused"); }),
			]
			: [];
		let pluginTools: readonly (typeof teacherTools)[number][] = [];
		try {
			const contribute = await getPluginAgentContributions();
			const existingNames = [...teacherTools, ...sessionTools].map(t => t.name);
			const contrib = contribute({ chatId: "__budget__", agent: "teacher" }, existingNames);
			pluginTools = contrib.tools ?? [];
		} catch {
			/* plugin host unavailable during startup/tests — measure built-ins only */
		}
		return measureAntigravityToolBudget([...teacherTools, ...sessionTools, ...pluginTools]);
	} catch {
		return undefined;
	}
}

/** Explicit Settings check: bypass cached installation and model metadata. */
export async function antigravityInstallationStatus(force = true) {
	const [status, toolBudget] = await Promise.all([
		refreshAntigravityCatalog({ force }),
		measureCurrentAntigravityToolBudget(),
	]);
	return toolBudget ? { ...status, toolBudget } : status;
}

/** Same-origin browser intent, not user authentication. No CORS grants. */
export async function antigravityInstallationResponse(
	request: Request,
	inspect = antigravityInstallationStatus,
	enabled = antigravityEnabled,
): Promise<Response> {
	const origin = subscriptionRequestOrigin(request);
	const supplied = request.headers.get("origin");
	const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
	if (request.method !== "GET" || !origin
		|| request.headers.get("x-learnharness-antigravity") !== "1"
		|| request.headers.get("sec-fetch-site") === "cross-site"
		|| (supplied !== null && supplied !== origin)) {
		return Response.json({ error: "Antigravity checks require a same-origin LearnHarness request." }, { status: 403, headers });
	}
	if (!enabled()) return Response.json({ error: "Antigravity is disabled." }, { status: 403, headers });
	return Response.json(await inspect(new URL(request.url).searchParams.get("refresh") !== "cached"), { headers });
}
