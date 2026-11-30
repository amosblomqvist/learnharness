import { PracticeSetupError, retakePractice } from "@/src/server";

export const dynamic = "force-dynamic";

/** Retake similar: a new set with the same settings and different problems. */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
	const id = (await params).id;
	let set;
	try {
		set = retakePractice(id);
	} catch (e) {
		if (e instanceof PracticeSetupError) return Response.json({ error: e.message }, { status: 409 });
		throw e;
	}
	return set ? Response.json({ set }, { status: 201 }) : Response.json({ error: "Not found." }, { status: 404 });
}
