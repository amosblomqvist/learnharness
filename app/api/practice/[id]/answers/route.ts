import { PracticeInputError, practiceCost, submitPracticeAnswers } from "@/src/server";

export const dynamic = "force-dynamic";

/** Hand in answers typed in the app and grade them. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
	let body: { answers?: unknown } = {};
	try { body = await request.json(); } catch { /* empty */ }
	try {
		const set = submitPracticeAnswers((await params).id, body.answers);
		return Response.json({ set, cost: practiceCost(set) }, { status: 202 });
	} catch (error) {
		if (error instanceof PracticeInputError) return Response.json({ error: error.message }, { status: 400 });
		throw error;
	}
}
