import { deletePractice, getPractice, practiceCost, renamePractice, startPracticeTimer } from "@/src/server";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Ctx) {
	const set = getPractice((await params).id);
	return set ? Response.json({ set, cost: practiceCost(set) }) : Response.json({ error: "Not found." }, { status: 404 });
}

/** { title } renames; { start: true } starts an exam's clock (once). */
export async function PATCH(request: Request, { params }: Ctx) {
	const { id } = await params;
	let body: { title?: unknown; start?: unknown } = {};
	try { body = await request.json(); } catch { /* empty */ }
	const set = typeof body.title === "string" ? renamePractice(id, body.title) : body.start === true ? startPracticeTimer(id) : getPractice(id);
	return set ? Response.json({ set, cost: practiceCost(set) }) : Response.json({ error: "Not found." }, { status: 404 });
}

export async function DELETE(_request: Request, { params }: Ctx) {
	return deletePractice((await params).id) ? new Response(null, { status: 204 }) : Response.json({ error: "Not found." }, { status: 404 });
}
