import { PERSONAL_INSTRUCTIONS_MAX_BYTES, tryEnterAdmittedWrite, utf8ByteLength } from "@/src/core";
import {
	assertNotRestoring,
	readPersonalInstructionsFile,
	writePersonalInstructionsFile,
} from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET() {
	return Response.json({ text: readPersonalInstructionsFile() });
}

export async function PUT(request: Request) {
	const release = tryEnterAdmittedWrite();
	if (!release) return assertNotRestoring() ?? Response.json({ error: "Restore from sync is in progress" }, { status: 409 });
	try {
		const body = (await request.json().catch(() => null)) as { text?: unknown } | null;
		if (!body || typeof body.text !== "string") {
			return Response.json({ error: "body must be {text: string}" }, { status: 400 });
		}
		if (utf8ByteLength(body.text) > PERSONAL_INSTRUCTIONS_MAX_BYTES) {
			return Response.json({ error: `text must not exceed ${PERSONAL_INSTRUCTIONS_MAX_BYTES} bytes` }, { status: 400 });
		}
		const saved = writePersonalInstructionsFile(body.text);
		return Response.json({ text: saved });
	} finally {
		release();
	}
}
