import { TOOL_ITEMS, isAbsoluteToolPath, isToolItem, type ToolView } from "@/src/core";
import { TOOL_FEATURES, TOOL_LABELS, TOOL_PIECES, ownCopiesActive, ownCopyResults, requestFeature, runtimeStatus, forgetOwnCopy, saveOwnCopy } from "@/src/server";

export const dynamic = "force-dynamic";

/** Settings → Tools: every download, each either downloaded or pointed at the user's own copy. */

async function items(): Promise<ToolView[]> {
	const own = await ownCopyResults();
	const status = runtimeStatus();
	return TOOL_ITEMS.map((item): ToolView => {
		const label = TOOL_LABELS[item];
		const feature = TOOL_FEATURES[item];
		const mine = own[item];
		if (mine) return { item, label, feature, state: "yours", path: mine.path, ok: mine.result.ok, ...(mine.result.ok ? {} : { problem: mine.result.problem }), failure: null };
		const piece = status.pieces.find((p) => p.id === TOOL_PIECES[item] && !p.own);
		const failure = piece?.state === "failed" ? piece.reason ?? piece.error ?? null : null;
		return { item, label, feature, state: piece?.state === "ready" ? "downloaded" : "not-set-up", failure };
	});
}

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
	try {
		const v: unknown = await request.json();
		return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

const ITEM_ERROR = `item must be one of ${TOOL_ITEMS.join(", ")}`;

/** `{ items: ToolView[] }`; `ok` is your copy's last check, `failure` why a download failed. */
export async function GET() {
	return Response.json({ items: await items() });
}

/** `{ item, path }`: checks the copy and, when it passes, uses it from now on (`{ ok: true, items }`);
 *  otherwise saves nothing (422 `{ ok: false, problem }`). */
export async function PUT(request: Request) {
	if (!ownCopiesActive()) return Response.json({ error: "Your own copies are only used on a Mac with Apple silicon." }, { status: 409 });
	const body = await readBody(request);
	if (!body || !isToolItem(body.item)) return Response.json({ error: ITEM_ERROR }, { status: 400 });
	if (!isAbsoluteToolPath(body.path)) return Response.json({ error: "path must be an absolute path" }, { status: 400 });
	const result = await saveOwnCopy(body.item, body.path);
	if (!result.ok) return Response.json({ ok: false, problem: result.problem }, { status: 422 });
	return Response.json({ ok: true, items: await items() });
}

/** `{ item }`: back to the download, which starts now (its feature is requested). */
export async function DELETE(request: Request) {
	const body = await readBody(request);
	if (!body || !isToolItem(body.item)) return Response.json({ error: ITEM_ERROR }, { status: 400 });
	forgetOwnCopy(body.item);
	requestFeature(TOOL_FEATURES[body.item]);
	return Response.json({ items: await items() });
}
