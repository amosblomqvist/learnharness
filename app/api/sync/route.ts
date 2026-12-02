import {
	getSyncCredentialMetadata,
	getSyncEngine,
	listSyncProviderDescriptors,
} from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET() {
	try {
		const engine = getSyncEngine();
		const status = await engine.getStatus();
		const providers = listSyncProviderDescriptors();
		const credentials = getSyncCredentialMetadata(status.provider);
		return Response.json(
			{ status, providers, credentials },
			{ headers: { "Cache-Control": "no-store" } },
		);
	} catch (error) {
		return Response.json(
			{ error: error instanceof Error ? error.message : String(error) },
			{ status: 500 },
		);
	}
}
