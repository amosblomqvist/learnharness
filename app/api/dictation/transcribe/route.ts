import { transcribePcm } from "@/src/server";

export const dynamic = "force-dynamic";

/** One dictation segment: raw 16 kHz mono 16-bit PCM in, text out. */
export async function POST(request: Request) {
	const language = new URL(request.url).searchParams.get("language");
	const pcm = Buffer.from(await request.arrayBuffer());
	try {
		return Response.json({ text: await transcribePcm(pcm, language) });
	} catch (error) {
		return Response.json({ error: error instanceof Error ? error.message : "Dictation failed." }, { status: 503 });
	}
}
