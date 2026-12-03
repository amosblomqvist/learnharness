import { fieldsView, kickFieldBackfill } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET() {
	const view = fieldsView();
	if (view.untagged > 0) kickFieldBackfill();
	return Response.json(view);
}
