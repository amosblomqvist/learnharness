/** The one explicit table of HTTP routes. Each entry pairs a Next-style path
 * pattern (`[id]` single segment, `[...rest]` one or more segments) with a lazy
 * import of the unchanged route.ts handler module under app/api. Modules load on
 * first request, so boot does not pay for the 47 route graphs. Add a route
 * file → add a line here; tests/http-routes.test.ts fails otherwise. */
export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS";
/** Method-style member so each route file may narrow `params` (`{ id: string }`)
 * and still be assignable (parameter bivariance). */
export interface RouteHandler {
	bivarianceHack(request: Request, context: { params: Promise<Record<string, string | string[]>> }): Response | Promise<Response>;
}
export type RouteModule = { [M in Method]?: RouteHandler["bivarianceHack"] };
export interface RouteEntry {
	readonly pattern: string;
	readonly load: () => Promise<RouteModule>;
	/** The home page reads it on launch: src/http/server.ts loads it right after listen. */
	readonly prewarm?: boolean;
}

const route = (pattern: string, load: () => Promise<RouteModule>, prewarm?: "prewarm"): RouteEntry => ({
	pattern,
	load,
	prewarm: !!prewarm,
});

export const routes: readonly RouteEntry[] = [
	route("/api/activity/abort", () => import("../../app/api/activity/abort/route.ts")),
	route("/api/activity", () => import("../../app/api/activity/route.ts"), "prewarm"),
	route("/api/chat", () => import("../../app/api/chat/route.ts")),
	route("/api/chats/[id]/artifact-ui", () => import("../../app/api/chats/[id]/artifact-ui/route.ts")),
	route("/api/chats/[id]/dismiss", () => import("../../app/api/chats/[id]/dismiss/route.ts")),
	route("/api/chats/[id]/images/[snapshotId]", () => import("../../app/api/chats/[id]/images/[snapshotId]/route.ts")),
	route("/api/chats/[id]/markdown", () => import("../../app/api/chats/[id]/markdown/route.ts")),
	route("/api/chats/[id]", () => import("../../app/api/chats/[id]/route.ts")),
	route("/api/chats/[id]/settings", () => import("../../app/api/chats/[id]/settings/route.ts")),
	route("/api/chats/[id]/side-chats", () => import("../../app/api/chats/[id]/side-chats/route.ts")),
	route("/api/chats/[id]/side-chats/[threadId]", () => import("../../app/api/chats/[id]/side-chats/[threadId]/route.ts")),
	route("/api/chats/[id]/side-chats/[threadId]/stop", () => import("../../app/api/chats/[id]/side-chats/[threadId]/stop/route.ts")),
	route("/api/chats/[id]/steer", () => import("../../app/api/chats/[id]/steer/route.ts")),
	route("/api/chats/[id]/stream", () => import("../../app/api/chats/[id]/stream/route.ts")),
	route("/api/chats", () => import("../../app/api/chats/route.ts"), "prewarm"),
	route("/api/claude-code", () => import("../../app/api/claude-code/route.ts")),
	route("/api/custom-provider", () => import("../../app/api/custom-provider/route.ts")),
	route("/api/events", () => import("../../app/api/events/route.ts"), "prewarm"),
	route("/api/graph/costs", () => import("../../app/api/graph/costs/route.ts"), "prewarm"),
	route("/api/graph/coverage/extract", () => import("../../app/api/graph/coverage/extract/route.ts")),
	route("/api/graph/import", () => import("../../app/api/graph/import/route.ts")),
	route("/api/graph/nodes/[id]", () => import("../../app/api/graph/nodes/[id]/route.ts")),
	route("/api/graph/positions", () => import("../../app/api/graph/positions/route.ts")),
	route("/api/graph/render-settings", () => import("../../app/api/graph/render-settings/route.ts"), "prewarm"),
	route("/api/graph", () => import("../../app/api/graph/route.ts"), "prewarm"),
	route("/api/graph/sources/folders/[id]", () => import("../../app/api/graph/sources/folders/[id]/route.ts")),
	route("/api/graph/sources", () => import("../../app/api/graph/sources/route.ts"), "prewarm"),
	route("/api/graph/status", () => import("../../app/api/graph/status/route.ts"), "prewarm"),
	route("/api/jobs", () => import("../../app/api/jobs/route.ts")),
	route("/api/keys/[id]", () => import("../../app/api/keys/[id]/route.ts")),
	route("/api/keys", () => import("../../app/api/keys/route.ts")),
	route("/api/models", () => import("../../app/api/models/route.ts"), "prewarm"),
	route("/api/plugin-catalog/[id]", () => import("../../app/api/plugin-catalog/[id]/route.ts")),
	route("/api/plugin-catalog", () => import("../../app/api/plugin-catalog/route.ts")),
	route("/api/plugins/[id]/assets/[...file]", () => import("../../app/api/plugins/[id]/assets/[...file]/route.ts")),
	route("/api/plugins/[id]/call", () => import("../../app/api/plugins/[id]/call/route.ts")),
	route("/api/plugins/[id]/documents/markdown", () => import("../../app/api/plugins/[id]/documents/markdown/route.ts")),
	route("/api/plugins/[id]", () => import("../../app/api/plugins/[id]/route.ts")),
	route("/api/plugins", () => import("../../app/api/plugins/route.ts"), "prewarm"),
	route("/api/search", () => import("../../app/api/search/route.ts")),
	route("/api/settings/prompts", () => import("../../app/api/settings/prompts/route.ts")),
	route("/api/settings/prompts/[...segment]", () => import("../../app/api/settings/prompts/[...segment]/route.ts")),
	route("/api/settings", () => import("../../app/api/settings/route.ts"), "prewarm"),
	route("/api/settings/[section]", () => import("../../app/api/settings/[section]/route.ts")),
	route("/api/stt/token", () => import("../../app/api/stt/token/route.ts"), "prewarm"),
	route("/api/stories/[id]/audio/[index]", () => import("../../app/api/stories/[id]/audio/[index]/route.ts")),
	route("/api/stories/[id]/events", () => import("../../app/api/stories/[id]/events/route.ts")),
	route("/api/stories/[id]/outcome", () => import("../../app/api/stories/[id]/outcome/route.ts")),
	route("/api/stories/[id]", () => import("../../app/api/stories/[id]/route.ts")),
	route("/api/story-voice", () => import("../../app/api/story-voice/route.ts")),
	route("/api/subscriptions/browser", () => import("../../app/api/subscriptions/browser/route.ts")),
	route("/api/subscriptions", () => import("../../app/api/subscriptions/route.ts")),
	route("/api/themes/[id]", () => import("../../app/api/themes/[id]/route.ts")),
	route("/api/themes", () => import("../../app/api/themes/route.ts"), "prewarm"),
];
