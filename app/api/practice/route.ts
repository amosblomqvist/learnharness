import { PracticeSetupError, createPractice, listPractice, practiceUsage } from "@/src/server";
import { parsePracticeConfig } from "@/src/core";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
	if (new URL(request.url).searchParams.has("usage")) return Response.json({ usage: practiceUsage() });
	return Response.json({ sets: listPractice() });
}

export async function POST(request: Request) {
	let body: unknown;
	try { body = await request.json(); } catch { body = null; }
	const parsed = parsePracticeConfig(body);
	if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });
	try {
		return Response.json({ set: createPractice(parsed.config) }, { status: 201 });
	} catch (e) {
		// TeX isn't ready yet: nothing is made and no model is called.
		if (e instanceof PracticeSetupError) return Response.json({ error: e.message }, { status: 409 });
		throw e;
	}
}
