import { concatenateSheetMarkdown, isFormulaSheetId } from "@/src/core";
import { formulaSheetStore, mergeFormulaMarkdownWithAi } from "@/src/server";

export async function POST(req: Request) {
	const body = (await req.json().catch(() => null)) as {
		sourceIds?: unknown;
		title?: unknown;
		course?: unknown;
		deduplicateWithAi?: unknown;
		deleteSources?: unknown;
	} | null;

	if (!body || typeof body !== "object" || !Array.isArray(body.sourceIds)) {
		return Response.json({ error: "sourceIds array is required" }, { status: 400 });
	}

	const sourceIds = [...new Set(body.sourceIds.filter((id): id is string => isFormulaSheetId(id)))];
	if (sourceIds.length < 2) {
		return Response.json({ error: "Select at least 2 formula sheets to merge." }, { status: 400 });
	}

	const sources = sourceIds
		.map((id) => formulaSheetStore.getSheet(id))
		.filter((s): s is NonNullable<typeof s> => s !== null);
	if (sources.length < 2) {
		return Response.json({ error: "At least 2 existing formula sheets are required." }, { status: 404 });
	}

	const course = typeof body.course === "string" && body.course.trim()
		? body.course.trim()
		: sources.map((s) => s.course?.trim()).find((c): c is string => Boolean(c));
	const title = typeof body.title === "string" && body.title.trim()
		? body.title.trim()
		: course
			? `${course} · Merged Formula Sheet`
			: `${sources[0]!.title} (+${sources.length - 1} merged)`;
	const deduplicateWithAi = body.deduplicateWithAi !== false;
	const deleteSources = body.deleteSources === true;

	try {
		const nonEmptySources = sources
			.map((s) => ({ title: s.title, markdown: s.markdown.trim() }))
			.filter((s) => s.markdown.length > 0);

		let mergedMarkdown = "";
		let aiDeduplicated = false;
		let model: string | undefined;

		if (nonEmptySources.length === 1) {
			mergedMarkdown = nonEmptySources[0]!.markdown;
		} else if (nonEmptySources.length >= 2) {
			if (deduplicateWithAi) {
				const res = await mergeFormulaMarkdownWithAi({
					sheets: nonEmptySources,
					courseHint: course || title,
					signal: req.signal,
				});
				mergedMarkdown = res.markdown;
				aiDeduplicated = true;
				model = res.model || undefined;
			} else {
				mergedMarkdown = concatenateSheetMarkdown(nonEmptySources);
			}
		}

		const { sheet, mergedCount } = formulaSheetStore.mergeSheets({
			sourceIds,
			title,
			course,
			markdown: mergedMarkdown,
			deleteSources,
		});

		return Response.json(
			{ sheet, mergedCount, aiDeduplicated, ...(model ? { model } : {}) },
			{ status: 201 },
		);
	} catch (error) {
		return Response.json(
			{ error: error instanceof Error ? error.message : "Failed to merge formula sheets" },
			{ status: 500 },
		);
	}
}
