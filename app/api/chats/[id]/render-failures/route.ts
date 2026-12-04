/**
 * Render failures: the learner's app reports blocks of the teacher's output
 * it could not render (a plugin code block such as tikz, a mermaid diagram,
 * a KaTeX formula). Rendering happens only in the browser, so this is how
 * the teaching assistant learns of them.
 *
 * POST { failures: [{ kind: "code-block" | "mermaid" | "math", language?, source, error }] }
 *        → 200 { ok: true }  (accepted; the check runs in the background)
 *        → 400 bad body (wrong shape, more than 20 failures, oversized text)
 *        → 404 unknown chat
 *
 * A report whose source is not in what the teacher said since the learner
 * last spoke is ignored, and so is one already handled. No agent runs here.
 */
import { parseRenderFailures } from "@/src/core";
import { noteRenderFailures } from "@/src/server";

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
	const { id } = await ctx.params;
	const body = (await request.json().catch(() => null)) as { failures?: unknown } | null;
	const failures = parseRenderFailures(body?.failures);
	if (!failures) return Response.json({ error: "failures must be 1-20 of { kind, language?, source, error }" }, { status: 400 });
	if (!noteRenderFailures(id, failures)) return Response.json({ error: "Unknown chat" }, { status: 404 });
	return Response.json({ ok: true });
}
