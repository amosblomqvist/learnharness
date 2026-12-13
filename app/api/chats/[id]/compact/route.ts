import { handleManualCompaction } from "@/src/server";

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
	const { id } = await params;
	return handleManualCompaction(id);
}
