import { markTourSeen, readOnboarding } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET() {
	return Response.json({ tourSeen: readOnboarding().tourSeenAt !== null });
}

export async function PUT() {
	markTourSeen();
	return Response.json({ tourSeen: true });
}
