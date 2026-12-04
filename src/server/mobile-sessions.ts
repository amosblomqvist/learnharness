import type { ChatInput, DismissInput } from "../core/input-events.ts";
import { createChat, getChat, listChats, titleFromPrompt } from "./chats.ts";
import { stores } from "./stores.ts";
import { isTurnRunning } from "./turn-liveness.ts";
import { abortTurn, turnFailure } from "./turn-runs.ts";
import { handleChatInput } from "./chat-handler.ts";
import { reconcilePluginQuestionCompatibility } from "./plugin-questions.ts";
import { projectMobileSession } from "./mobile-session-view.ts";
import { MobileInputError, prepareMobileAction } from "./mobile-session-input.ts";

export function listMobileSessions(): Response {
	return Response.json({ chats: listChats().map(({ id, title, kind, createdAt, updatedAt, pendingQuestion, pendingProblem }) => ({ id, title, kind, createdAt, updatedAt, pendingQuestion, pendingProblem, busy: isTurnRunning(id) })) });
}
export async function createMobileSession(req: Request): Promise<Response> {
	const body = await req.json().catch(() => null) as { title?: unknown; kind?: unknown } | null;
	if (!body || typeof body !== "object" || Array.isArray(body) || (body.title !== undefined && (typeof body.title !== "string" || body.title.length > 1000)) || (body.kind !== undefined && body.kind !== "teach" && body.kind !== "practice")) return Response.json({ error: "Expected title and teach/practice kind." }, { status: 400 });
	const chat = createChat(titleFromPrompt(typeof body.title === "string" && body.title.trim() ? body.title : "Untitled session"), body.kind === "practice" ? "practice" : undefined);
	const strong = stores.settingsStore.readSettings()?.models?.strong;
	if (strong?.model) stores.chatStore.saveSettings(chat.id, { model: { provider: strong.model.provider, id: strong.model.id }, thinkingLevel: strong.thinkingLevel });
	return Response.json({ id: chat.id, title: chat.title });
}
export async function getMobileSession(id: string): Promise<Response> {
	await reconcilePluginQuestionCompatibility(stores.chatStore, id);
	const record = getChat(id);
	return record ? Response.json(projectMobileSession(record, isTurnRunning(id), turnFailure(id)), { headers: { "Cache-Control": "no-store" } }) : Response.json({ error: "Session not found." }, { status: 404 });
}
export async function submitMobileSession(id: string, req: Request, dismiss: (input: DismissInput) => Promise<Response>, runTurn: (id: string, input: ChatInput) => Promise<Response> = handleChatInput): Promise<Response> {
	const record = getChat(id);
	if (!record) return Response.json({ error: "Session not found." }, { status: 404 });
	try {
		const action = prepareMobileAction(record, await req.json().catch(() => null));
		if (action.kind === "stop") {
			const result = abortTurn(id);
			return Response.json(result, { status: result.ok ? 200 : 409 });
		}
		if (action.kind === "dismiss") return dismiss(action.input);
		return runTurn(id, action.input);
	} catch (error) {
		if (error instanceof MobileInputError) return Response.json({ error: error.message }, { status: error.status });
		throw error;
	}
}
