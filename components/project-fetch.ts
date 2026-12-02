/**
 * One place that puts a project on a request. Every project-scoped route
 * names its project explicitly (the server's "current project" is only the
 * fallback for plugins and scripts), so a window that switched project, or
 * two windows on different projects, never write into each other's graph.
 *
 * Routes differ in where they read the id: a query parameter (GET and
 * DELETE, the positions POST), a JSON body field (the source-organization
 * POST, session creation) or a form field (notes import). `where` picks.
 */

export type ProjectPlacement = "query" | "body";

/** `url` with `projectId=` set (replacing any earlier one); keeps the rest of
 *  the query and any hash. */
export function projectUrl(url: string, projectId: string): string {
	const hash = url.indexOf("#");
	const base = hash === -1 ? url : url.slice(0, hash);
	const tail = hash === -1 ? "" : url.slice(hash);
	const mark = base.indexOf("?");
	const path = mark === -1 ? base : base.slice(0, mark);
	const params = new URLSearchParams(mark === -1 ? "" : base.slice(mark + 1));
	params.set("projectId", projectId);
	return `${path}?${params.toString()}${tail}`;
}

/** `body` with the `projectId` field set. */
export function projectBody<T extends object>(body: T, projectId: string): T & { projectId: string } {
	return { ...body, projectId };
}

/** fetch with the project placed per `where` (default: the query). A body
 *  placement sets the field on a JSON object body (no body: `{projectId}`)
 *  or appends the form field to a FormData body; any other body is refused
 *  rather than sent without the project. */
export function projectFetch(
	projectId: string,
	input: string,
	init: RequestInit & { where?: ProjectPlacement } = {},
	fetchLike: typeof fetch = fetch,
): Promise<Response> {
	const { where = "query", ...rest } = init;
	if (where === "query") return fetchLike(projectUrl(input, projectId), rest);
	const body = rest.body;
	if (body instanceof FormData) {
		const form = new FormData();
		for (const [key, value] of body.entries()) form.append(key, value);
		form.set("projectId", projectId);
		return fetchLike(input, { ...rest, body: form });
	}
	if (body === undefined || body === null || typeof body === "string") {
		let parsed: unknown = {};
		if (typeof body === "string") {
			try { parsed = JSON.parse(body); } catch { return Promise.reject(new Error("projectFetch: the body is not JSON")); }
		}
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return Promise.reject(new Error("projectFetch: the body is not a JSON object"));
		const headers = new Headers(rest.headers);
		if (!headers.has("Content-Type")) headers.set("Content-Type", "application/json");
		return fetchLike(input, { ...rest, headers, body: JSON.stringify(projectBody(parsed, projectId)) });
	}
	return Promise.reject(new Error("projectFetch: cannot place a project in this body type"));
}
