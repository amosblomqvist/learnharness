import { VideoInputError, stageVideoUpload } from "@/src/server";

export const dynamic = "force-dynamic";

/** Stage notes, slides or a paper for a video. */
export async function POST(request: Request) {
	let form: FormData;
	try { form = await request.formData(); } catch { return Response.json({ error: "Send the file as form data." }, { status: 400 }); }
	const file = form.get("file");
	if (!(file instanceof File)) return Response.json({ error: "No file." }, { status: 400 });
	try {
		return Response.json({ file: await stageVideoUpload(file.name, new Uint8Array(await file.arrayBuffer())) }, { status: 201 });
	} catch (error) {
		if (error instanceof VideoInputError) return Response.json({ error: error.message }, { status: 400 });
		throw error;
	}
}
