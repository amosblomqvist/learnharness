// Returns the raw delta record (null on first boot); absent keys mean factory
// default and are resolved by the client.

import { settingsStore, fileAccessConfigurationError } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET() {
	const fileAccessError = fileAccessConfigurationError();
	return Response.json({ settings: settingsStore.readSettings(), ...(fileAccessError ? { fileAccessError } : {}) });
}
