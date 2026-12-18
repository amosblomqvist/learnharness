import { isTopicCoverageStatus, type TopicCoverageStatus } from "@/src/core";
import { updateSyllabusTopic } from "@/src/server";

export const dynamic = "force-dynamic";

export async function PATCH(
	request: Request,
	ctx: { params: Promise<{ id: string; topicId: string }> },
) {
	const { id, topicId } = await ctx.params;
	const body = (await request.json().catch(() => null)) as {
		manualStatus?: unknown;
		title?: unknown;
		description?: unknown;
	} | null;
	if (!body || typeof body !== "object") {
		return Response.json({ error: "Invalid JSON body" }, { status: 400 });
	}

	let manualStatus: TopicCoverageStatus | null | undefined;
	if (body.manualStatus === null) {
		manualStatus = null;
	} else if (body.manualStatus !== undefined) {
		if (!isTopicCoverageStatus(body.manualStatus)) {
			return Response.json({ error: "Invalid manualStatus" }, { status: 400 });
		}
		manualStatus = body.manualStatus;
	}

	const syllabus = updateSyllabusTopic(id, topicId, {
		...(manualStatus !== undefined ? { manualStatus } : {}),
		...(typeof body.title === "string" ? { title: body.title } : {}),
		...(typeof body.description === "string" ? { description: body.description } : {}),
	});
	if (!syllabus) {
		return Response.json({ error: "Syllabus or topic not found" }, { status: 404 });
	}
	return Response.json({ syllabus });
}
