import { getMobileSession, submitMobileSession } from "@/src/server";
import { POST as dismissSession } from "../../../chats/[id]/dismiss/route";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };
export async function GET(_request: Request, { params }: Context) {
	return getMobileSession((await params).id);
}
export async function POST(request: Request, context: Context) {
	const { id } = await context.params;
	return submitMobileSession(id, request, input => dismissSession(new Request(request.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ input }) }), context));
}
