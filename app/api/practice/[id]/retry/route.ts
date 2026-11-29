import { practiceCost, retryPractice } from "@/src/server";

export const dynamic = "force-dynamic";

/** Try a failed generation or grading again. */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
	const set = retryPractice((await params).id);
	return set ? Response.json({ set, cost: practiceCost(set) }) : Response.json({ error: "Not found." }, { status: 404 });
}
