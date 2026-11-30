import { PracticeSetupError, practiceCost, retryPractice } from "@/src/server";

export const dynamic = "force-dynamic";

/** Try a failed generation or grading again. */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
	const id = (await params).id;
	let set;
	try {
		set = retryPractice(id);
	} catch (e) {
		// TeX isn't ready yet: the set stays failed and no model is called.
		if (e instanceof PracticeSetupError) return Response.json({ error: e.message }, { status: 409 });
		throw e;
	}
	return set ? Response.json({ set, cost: practiceCost(set) }) : Response.json({ error: "Not found." }, { status: 404 });
}
