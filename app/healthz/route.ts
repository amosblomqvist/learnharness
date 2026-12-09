/** Desktop readiness probe: no data access, no render. Outside /api on
 * purpose — the proxy guards /api and the shell's probe carries no capability. */
export const dynamic = "force-dynamic";

export function GET() {
	return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
}
