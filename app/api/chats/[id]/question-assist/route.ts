/**
 * The question helper: help while a question is open.
 *
 * POST { op: "hint", requestId, toolCallId, working?, request?, focus? }
 *        → 200 { entry }  (a repeated requestId returns the saved entry)
 *        → 400 bad body, or a question that gets no hint (ask_user_question,
 *          a prediction, outside the teaching phase, a challenge with no
 *          hints left)
 *        → 404 unknown chat
 *        → 409 { code: "question-not-pending" | "assist-busy" }
 *        → 502 no usable hint
 *        → 503 no model / no key for the cheap slot
 * POST { op: "grade", requestId, toolCallId, answer: { values? | dontKnow? | text?, confidence? }, thinking? }
 *        → 200 GradeOutcome { correct, feedback?, final, model?, entry?, hintError? }
 *          (final: submit the answer now; entry: the saved attempt or grade;
 *          hintError: a wrong answer whose hint failed, not counted)
 *        → 400 bad body, an answer that does not fit, or a question the
 *          teacher grades (anything but a numeric question or a challenge)
 *        → 404 / 409 / 503 as for hint; 502 the typed answer could not be checked
 * Both ops → 403 { code: "intake_required" } while the intake lock holds.
 * GET  ?toolCallId=… → { entries } the saved calls (all of them without the filter).
 *
 * Thin wrapper over the server barrel (the import law); tests drive
 * createQuestionAssistService directly.
 */
import { ChatInputError, parseQuestionAssistInput } from "@/src/core";
import { intakeLockRefusal, questionAssist } from "@/src/server";

export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
	const { id } = await ctx.params;
	const toolCallId = new URL(request.url).searchParams.get("toolCallId") ?? undefined;
	const entries = questionAssist.list(id, toolCallId);
	if (!entries) return Response.json({ error: "Unknown chat" }, { status: 404 });
	return Response.json({ entries });
}

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
	const { id } = await ctx.params;
	// The intake lock: no hints or checks in a teach or practice session
	// until an intake has saved to memory.
	const locked = intakeLockRefusal(id);
	if (locked) return locked;
	let input;
	try {
		input = parseQuestionAssistInput(await request.json().catch(() => null));
	} catch (err) {
		if (err instanceof ChatInputError) return Response.json({ error: err.message }, { status: 400 });
		throw err;
	}
	return input.op === "grade" ? questionAssist.grade(id, input) : questionAssist.hint(id, input);
}
