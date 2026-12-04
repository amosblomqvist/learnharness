import { isValidUserStyleId, tryEnterAdmittedWrite, validateTeachingStyleInput } from "@/src/core";
import {
	assertNotRestoring,
	isBuiltinStyleId,
	readBuiltinStyleSource,
	teachingStyleStore,
} from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
	const { id } = await ctx.params;
	if (isBuiltinStyleId(id)) {
		const builtin = readBuiltinStyleSource(id);
		if (!builtin) return Response.json({ error: `unknown style "${id}"` }, { status: 404 });
		return Response.json({ ...builtin, builtin: true });
	}
	if (!isValidUserStyleId(id)) {
		return Response.json({ error: `unknown style "${id}"` }, { status: 404 });
	}
	const userStyle = teachingStyleStore.getStyle(id);
	if (!userStyle) return Response.json({ error: `unknown style "${id}"` }, { status: 404 });
	return Response.json({ ...userStyle, builtin: false });
}

export async function PUT(request: Request, ctx: { params: Promise<{ id: string }> }) {
	const release = tryEnterAdmittedWrite();
	if (!release) return assertNotRestoring() ?? Response.json({ error: "Restore from sync is in progress" }, { status: 409 });
	try {
		const { id } = await ctx.params;
		if (isBuiltinStyleId(id)) {
			return Response.json({ error: "built-in styles are read-only" }, { status: 400 });
		}
		if (!isValidUserStyleId(id)) {
			return Response.json({ error: `unknown style "${id}"` }, { status: 404 });
		}
		const body = await request.json().catch(() => undefined);
		if (body === undefined) return Response.json({ error: "body must be JSON" }, { status: 400 });
		const parsed = validateTeachingStyleInput(body);
		if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });

		const updated = teachingStyleStore.updateStyle(id, parsed.file);
		if (!updated) return Response.json({ error: `unknown style "${id}"` }, { status: 404 });
		return Response.json({ style: { ...updated, builtin: false } });
	} finally {
		release();
	}
}

export async function DELETE(_request: Request, ctx: { params: Promise<{ id: string }> }) {
	const release = tryEnterAdmittedWrite();
	if (!release) return assertNotRestoring() ?? Response.json({ error: "Restore from sync is in progress" }, { status: 409 });
	try {
		const { id } = await ctx.params;
		if (isBuiltinStyleId(id)) {
			return Response.json({ error: "built-in styles are read-only" }, { status: 400 });
		}
		if (!isValidUserStyleId(id) || !teachingStyleStore.deleteStyle(id)) {
			return Response.json({ error: `unknown style "${id}"` }, { status: 404 });
		}
		return Response.json({ id, deleted: true });
	} finally {
		release();
	}
}
