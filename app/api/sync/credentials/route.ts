import { z } from "zod";
import { emit } from "@/src/core";
import {
	deleteSyncCredentials,
	getSyncCredentialMetadata,
	getSyncEngine,
	getSyncProvider,
} from "@/src/server";

export const dynamic = "force-dynamic";

const ProviderSchema = z.enum(["google-drive"]).default("google-drive");

const PutCredentialsSchema = z.object({
	provider: ProviderSchema,
	clientId: z.string().trim().min(1, "clientId is required"),
	clientSecret: z.string().trim().optional(),
});

export async function PUT(request: Request) {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = PutCredentialsSchema.safeParse(body);
	if (!parsed.success) {
		return Response.json(
			{ error: parsed.error.issues[0]?.message ?? "Invalid credentials payload" },
			{ status: 400 },
		);
	}

	try {
		const { provider: providerId, clientId, clientSecret } = parsed.data;
		const provider = getSyncProvider(providerId);
		await provider.saveClientCredentials({
			clientId,
			...(clientSecret ? { clientSecret } : {}),
		});
		emit("sync-changed", {});
		const status = await getSyncEngine().getStatus();
		const credentials = getSyncCredentialMetadata(providerId);
		return Response.json({ ok: true, status, credentials });
	} catch (error) {
		return Response.json(
			{ error: error instanceof Error ? error.message : String(error) },
			{ status: 400 },
		);
	}
}

export async function DELETE(request: Request) {
	let rawProvider: unknown = new URL(request.url).searchParams.get("provider") ?? undefined;
	if (!rawProvider) {
		try {
			const text = await request.text();
			if (text.trim()) {
				const parsedBody = JSON.parse(text) as { provider?: unknown };
				rawProvider = parsedBody.provider;
			}
		} catch {
			return Response.json({ error: "Invalid JSON body" }, { status: 400 });
		}
	}
	const parsed = ProviderSchema.safeParse(rawProvider);
	if (!parsed.success) {
		return Response.json({ error: "Unsupported sync provider" }, { status: 400 });
	}

	try {
		const providerId = parsed.data;
		await deleteSyncCredentials(providerId);
		const status = await getSyncEngine().getStatus();
		const credentials = getSyncCredentialMetadata(providerId);
		return Response.json({ ok: true, status, credentials });
	} catch (error) {
		return Response.json(
			{ error: error instanceof Error ? error.message : String(error) },
			{ status: 500 },
		);
	}
}
