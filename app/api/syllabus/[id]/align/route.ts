import { ModelsNotConfiguredError, ProviderKeyMissingError } from "@/src/core";
import { alignSyllabusWithGraph } from "@/src/server";

export const dynamic = "force-dynamic";

export async function POST(_request: Request, ctx: { params: Promise<{ id: string }> }) {
	const { id } = await ctx.params;
	try {
		const result = await alignSyllabusWithGraph(id);
		return Response.json(result);
	} catch (err) {
		if (err instanceof ModelsNotConfiguredError) {
			return Response.json(err.envelope, { status: 503 });
		}
		if (err instanceof ProviderKeyMissingError) {
			return Response.json(err.envelope, { status: 503 });
		}
		const message = err instanceof Error ? err.message : String(err);
		return Response.json({ error: message }, { status: /not found/i.test(message) ? 404 : 500 });
	}
}
