import { integrationsGet, integrationsPost, integrationsPut } from "@/src/server";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
	return integrationsGet(request);
}

export function PUT(request: Request) {
	return integrationsPut(request);
}

export function POST(request: Request) {
	return integrationsPost(request);
}
