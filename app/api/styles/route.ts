import { tryEnterAdmittedWrite, validateTeachingStyleInput } from "@/src/core";
import {
	assertNotRestoring,
	listEffectiveBuiltinStyles,
	teachingStyleStore,
} from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET() {
	const { active: builtins, hidden: hiddenBuiltins } = listEffectiveBuiltinStyles();
	const { styles: userStyles, invalidFiles } = teachingStyleStore.listStyles();
	for (const invalid of invalidFiles) {
		console.warn(`[styles] Skipping invalid style file "${invalid.file}": ${invalid.error}`);
	}
	const users = userStyles.map((s) => ({
		id: s.id,
		name: s.name,
		description: s.description,
		icon: s.icon,
		builtin: false,
	}));
	return Response.json({ styles: [...builtins, ...users], hiddenBuiltins });
}

export async function POST(request: Request) {
	const release = tryEnterAdmittedWrite();
	if (!release) return assertNotRestoring() ?? Response.json({ error: "Restore from sync is in progress" }, { status: 409 });
	try {
		const body = await request.json().catch(() => undefined);
		if (body === undefined) return Response.json({ error: "body must be JSON" }, { status: 400 });
		const parsed = validateTeachingStyleInput(body);
		if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });
		const created = teachingStyleStore.createStyle(parsed.file);
		return Response.json({ style: { ...created, builtin: false } }, { status: 201 });
	} finally {
		release();
	}
}
