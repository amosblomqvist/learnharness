import { kickFieldBackfill, resetFieldList, setFieldList } from "@/src/server";

export const dynamic = "force-dynamic";

/** Replace the field list with an edited outline (two spaces per level). */
export async function PUT(request: Request) {
	let text: unknown;
	try { ({ text } = await request.json() as { text?: unknown }); } catch { /* handled below */ }
	if (typeof text !== "string") return Response.json({ error: "Send the list as text.", line: 1 }, { status: 400 });
	const result = setFieldList(text);
	if (!result.ok) return Response.json({ error: result.error, line: result.line }, { status: 400 });
	kickFieldBackfill();
	return Response.json(result);
}

/** Go back to Wikipedia's list. */
export async function DELETE() {
	const result = resetFieldList();
	kickFieldBackfill();
	return Response.json(result);
}
