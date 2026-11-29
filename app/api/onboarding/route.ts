import { markTourSeen, readOnboarding } from "@/src/server";

export const dynamic = "force-dynamic";

/** Whether the welcome tour was seen. */
export async function GET() {
	return Response.json({ tourSeen: readOnboarding().tourSeenAt !== null });
}

/** Mark the tour seen (finished or skipped). */
export async function PUT() {
	markTourSeen();
	return Response.json({ tourSeen: true });
}
