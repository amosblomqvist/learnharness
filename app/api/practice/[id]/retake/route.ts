import { retakePractice } from "@/src/server";

export const dynamic = "force-dynamic";

/** Retake similar: a new set with the same settings and different problems. */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
	const set = retakePractice((await params).id);
	return set ? Response.json({ set }, { status: 201 }) : Response.json({ error: "Not found." }, { status: 404 });
}
