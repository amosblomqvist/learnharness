import { VoiceEmbedError, VoiceInputError, addVoice, listVoices } from "@/src/server";

export const dynamic = "force-dynamic";

/** The saved voices (names only; fingerprints stay on the server). */
export async function GET() {
	return Response.json({ voices: listVoices() });
}

/** A new voice from form fields name and file. */
export async function POST(request: Request) {
	let form: FormData;
	try { form = await request.formData(); } catch { return Response.json({ error: "Send the file as form data." }, { status: 400 }); }
	const file = form.get("file");
	if (!(file instanceof File)) return Response.json({ error: "No file." }, { status: 400 });
	const name = form.get("name");
	try {
		const voice = await addVoice({ name: typeof name === "string" ? name : "", bytes: new Uint8Array(await file.arrayBuffer()), filename: file.name });
		return Response.json({ voice }, { status: 201 });
	} catch (error) {
		if (error instanceof VoiceInputError) return Response.json({ error: error.message }, { status: 400 });
		if (error instanceof VoiceEmbedError) {
			console.error("[voices] couldn't make a fingerprint:", error.cause);
			return Response.json({ error: error.message }, { status: 500 });
		}
		throw error;
	}
}
