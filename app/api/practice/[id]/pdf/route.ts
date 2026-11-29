import { practiceDownload } from "@/src/server";

export const dynamic = "force-dynamic";

/** The typeset set; ?download=1 saves it under the set's title. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
	return practiceDownload((await params).id, "pdf", new URL(request.url).searchParams.has("download"));
}
