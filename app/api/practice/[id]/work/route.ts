import { PracticeInputError, practiceCost, submitPracticeWork } from "@/src/server";
import type { PracticeFile } from "@/src/core";

export const dynamic = "force-dynamic";

const isFile = (f: unknown): f is PracticeFile => !!f && typeof f === "object" && typeof (f as PracticeFile).id === "string"
	&& typeof (f as PracticeFile).name === "string" && ["pdf", "image", "text"].includes((f as PracticeFile).kind)
	&& Number.isInteger((f as PracticeFile).pages) && typeof (f as PracticeFile).bytes === "number";

/** Hand in uploaded work (staged files) and grade it. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
	let body: { files?: unknown } = {};
	try { body = await request.json(); } catch { /* empty */ }
	const files = Array.isArray(body.files) ? body.files.filter(isFile).slice(0, 20) : [];
	try {
		const set = submitPracticeWork((await params).id, files);
		return Response.json({ set, cost: practiceCost(set) }, { status: 202 });
	} catch (error) {
		if (error instanceof PracticeInputError) return Response.json({ error: error.message }, { status: 400 });
		throw error;
	}
}
