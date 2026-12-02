import { tryEnterAdmittedWrite } from "@/src/core";
import {
	assertNotRestoring,
	chatDirectory,
	readChatOrganizationAction,
	ChatOrganizationInputError,
} from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET() {
	try {
		return Response.json(chatDirectory.readArchived());
	} catch (error) {
		return Response.json({ error: (error as Error).message }, { status: 500 });
	}
}

export async function POST(request: Request) {
	const release = tryEnterAdmittedWrite();
	if (!release) return assertNotRestoring() ?? Response.json({ error: "Restore from sync is in progress" }, { status: 409 });
	try {
		try {
			const action = await readChatOrganizationAction(request);
			const result = chatDirectory.change(action);
			return Response.json(result);
		} catch (error) {
			if (error instanceof ChatOrganizationInputError) {
				return Response.json({ error: error.message }, { status: 400 });
			}
			return Response.json({ error: (error as Error).message }, { status: 500 });
		}
	} finally {
		release();
	}
}
