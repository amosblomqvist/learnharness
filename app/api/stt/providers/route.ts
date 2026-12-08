import { checkAntigravityAvailable, checkCodexAvailable } from "@/src/server";

export const runtime = "nodejs";

/** Subscription dictation engines are usable only while their sign-in is. */
export async function GET() {
	const [codex, antigravity] = await Promise.all([checkCodexAvailable(), checkAntigravityAvailable()]);
	return Response.json({ codex, antigravity }, { headers: { "Cache-Control": "no-store" } });
}
