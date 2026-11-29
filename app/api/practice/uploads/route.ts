import { PracticeInputError, stagePracticeUpload } from "@/src/server";

export const dynamic = "force-dynamic";

/** Stage one file (notes, a past exam, or your work) before it is used. */
export async function POST(request: Request) {
	let form: FormData;
	try { form = await request.formData(); } catch { return Response.json({ error: "Send the file as form data." }, { status: 400 }); }
	const file = form.get("file");
	if (!(file instanceof File)) return Response.json({ error: "No file." }, { status: 400 });
	try {
		return Response.json({ file: await stagePracticeUpload(file.name, new Uint8Array(await file.arrayBuffer())) }, { status: 201 });
	} catch (error) {
		if (error instanceof PracticeInputError) return Response.json({ error: error.message }, { status: 400 });
		throw error;
	}
}
