import { sessionConclusionMutation } from "@/src/server";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
	return sessionConclusionMutation(req, (await params).id);
}

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
	return sessionConclusionMutation(req, (await params).id);
}
