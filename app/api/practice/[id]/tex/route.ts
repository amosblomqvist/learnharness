import { practiceDownload } from "@/src/server";

export const dynamic = "force-dynamic";

/** The LaTeX source. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
	return practiceDownload((await params).id, "tex", true);
}
