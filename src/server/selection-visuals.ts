import { visualSuggestions } from "../core/visual-suggestions.ts";
import { randomUUID } from "node:crypto";
import type { ChatRecord } from "../core/contracts.ts";
import { parseVisualSelection, summarizeSelectionVisual, visualIdValid, type SelectionVisual } from "../core/selection-visuals.ts";
import { userFacingTextOf, failedOutputCallIds } from "../core/native-messages.ts";
import { resolveSlot } from "../core/settings-resolution.ts";
import { emit } from "../core/events.ts";
import { selectionVisualStore, type createSelectionVisualStore } from "../store/selection-visuals.ts";
import { generateSelectionVisual } from "../agent/visualizations/generate.ts";
import { piEngineForSpec, type PiEngine } from "../agent/models.ts";
import { stores } from "./stores.ts";
import { initAuthEnv, providerKeyPresent } from "./keys.ts";
import { refreshConnectionCatalog } from "./model-catalog.ts";
import { subscriptionRequestOrigin } from "./desktop-access.ts";

type Store = ReturnType<typeof createSelectionVisualStore>;
export function createSelectionVisualService(deps: {
	store: Store; chat: (id: string) => ChatRecord | null; engine: () => Promise<PiEngine>;
	generate?: typeof generateSelectionVisual; announce?: (id: string) => void;
}) {
	const runs = new Map<string, { controller: AbortController; settled: Promise<void> }>();
	const key = (chat: string, id: string) => `${chat}/${id}`;
	const save = (record: SelectionVisual) => { deps.store.write(record); deps.announce?.(record.chatId); };
	const current = (chat: string, id: string) => deps.chat(chat) ? deps.store.read(chat, id) : null;
	function update(chat: string, id: string, change: Partial<SelectionVisual>) {
		const record = current(chat, id); if (record) save({ ...record, ...change });
	}
	function list(chat: string) {
		if (!deps.chat(chat)) return null;
		return deps.store.list(chat).map(record => {
			if (record.status === "running" && !runs.has(key(chat, record.id))) {
				record = { ...record, status: "error", error: "Generation was interrupted by a server restart. Retry to generate again.", activity: "Interrupted" }; save(record);
			}
			return summarizeSelectionVisual(record);
		});
	}
	async function start(chatId: string, input: unknown, retryId?: string): Promise<SelectionVisual> {
		const chat = deps.chat(chatId);
		if (!chat) throw new Error("Unknown session");
		const previous = retryId ? current(chatId, retryId) : null;
		if (retryId && !previous) throw new Error("Unknown visualization");
		if (previous?.status === "complete") throw new Error("This visualization is already complete");
		const raw = input as { messageId?: unknown; suggestion?: unknown } | null;
		const suggested = previous?.suggestion ?? raw?.suggestion;
		if (suggested !== undefined && (typeof suggested !== "string" || !suggested.trim() || suggested.length > 800)) throw new Error("Invalid visualization suggestion");
		const selection = previous ?? (typeof suggested === "string" ? parseVisualSelection({ messageId: raw?.messageId, selector: { text: suggested, start: 0, end: suggested.length, prefix: "", suffix: "" } }) : parseVisualSelection(input));
		const message = chat.messages.find(m => m.id === selection.messageId && m.role === "assistant");
		if (!message || message.role !== "assistant" || message.stopReason === "pending") throw new Error("Select settled tutor text in this session");
		const prose = userFacingTextOf(message.content, failedOutputCallIds(chat.messages)).join("\n\n");
		if (!prose.trim()) throw new Error("The selected message has no tutor prose");
		if (typeof suggested === "string" && !visualSuggestions(prose).some(tag => tag.text === suggested)) throw new Error("This suggestion is no longer present in the tutor message");
		// Deduplicate before and after asynchronous catalog readiness.
		const same = () => deps.store.list(chatId).find(v => v.messageId === selection.messageId && (suggested !== undefined ? v.suggestion === suggested : v.suggestion === undefined && JSON.stringify(v.selector) === JSON.stringify(selection.selector)) && (runs.has(key(chatId, v.id)) || (suggested !== undefined && v.status === "complete")));
		const running = same(); if (running) return running;
		const engine = await deps.engine();
		if (!deps.chat(chatId)) throw new Error("Session was deleted");
		const duplicate = same(); if (duplicate) return duplicate;
		const record: SelectionVisual = { version: 1, id: previous?.id ?? `vis_${randomUUID()}`, chatId, messageId: selection.messageId, selector: selection.selector, ...(typeof suggested === "string" ? { suggestion: suggested } : {}),
			createdAt: previous?.createdAt ?? new Date().toISOString(), status: "running", open: previous?.open ?? true, activity: "Preparing visualization…", model: `${engine.model.provider}:${engine.model.id}`, ...(previous?.usage ? { usage: previous.usage } : {}) };
		save(record);
		const controller = new AbortController();
		const entry = { controller, settled: Promise.resolve() };
		runs.set(key(chatId, record.id), entry);
		entry.settled = Promise.resolve().then(async () => {
			try {
				const output = await (deps.generate ?? generateSelectionVisual)({ engine, selection: selection.selector.text, context: prose.slice(0, 16000), chatId, signal: controller.signal,
					onActivity: activity => update(chatId, record.id, { activity }),
					onUsage: usage => {
						const prior = current(chatId, record.id)?.usage ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
						update(chatId, record.id, { usage: { input: prior.input + usage.input, output: prior.output + usage.output, cacheRead: prior.cacheRead + usage.cacheRead, cacheWrite: prior.cacheWrite + usage.cacheWrite, cost: prior.cost + usage.cost.total } });
					},
				});
				controller.signal.throwIfAborted();
				update(chatId, record.id, { output, status: "complete", activity: "Ready" });
			} catch (error) {
				update(chatId, record.id, { status: controller.signal.aborted ? "cancelled" : "error", activity: controller.signal.aborted ? "Cancelled" : "Generation failed", error: controller.signal.aborted ? undefined : error instanceof Error ? error.message : "Generation failed" });
			} finally { runs.delete(key(chatId, record.id)); deps.announce?.(chatId); }
		}).catch(error => console.error("Could not persist visualization state", error));
		return record;
	}
	return {
		list, start,
		read: current,
		setOpen(chat: string, id: string, open: boolean) { if (!current(chat, id)) throw new Error("Unknown visualization"); update(chat, id, { open }); },
		stop(chat: string, id: string) { runs.get(key(chat, id))?.controller.abort(); },
		async settled(chat: string, id: string) { await runs.get(key(chat, id))?.settled; },
		removeChat(chat: string) { for (const [id, run] of runs) if (id.startsWith(`${chat}/`)) run.controller.abort(); deps.store.removeChat(chat); },
	};
}
const SERVICE = Symbol.for("lh.selectionVisualService");
const shared = globalThis as typeof globalThis & { [SERVICE]?: ReturnType<typeof createSelectionVisualService> };
export const selectionVisuals = shared[SERVICE] ??= createSelectionVisualService({
	store: selectionVisualStore, chat: id => stores.chatStore.getChat(id), announce: chatId => emit("selection-visuals-changed", { chatId }),
	async engine() {
		initAuthEnv();
		const spec = resolveSlot(stores.settingsStore.readSettings()?.models?.vision);
		if (!spec) throw new Error("Choose a Vision model in Settings → Agent → Models first.");
		await refreshConnectionCatalog(spec.provider);
		if (!providerKeyPresent(spec.provider)) throw new Error("The configured Vision provider is not connected.");
		return piEngineForSpec(spec, true, undefined, () => stores.settingsStore.readSettings()?.models?.vision?.cacheRetention);
	},
});
const MIME = { svg: "image/svg+xml", html: "text/html", png: "image/png", mp4: "video/mp4" };
const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
export async function selectionVisualResponse(request: Request, chat: string, id?: string): Promise<Response> {
	if (!visualIdValid(chat) || (id && !visualIdValid(id))) return Response.json({ error: "Invalid ID" }, { status: 400 });
	if (!stores.chatStore.getChat(chat)) return Response.json({ error: "Unknown session" }, { status: 404 });
	const origin = subscriptionRequestOrigin(request);
	if (!origin || request.headers.get("sec-fetch-site") === "cross-site" || (request.headers.has("origin") && request.headers.get("origin") !== origin)) return Response.json({ error: "A same-origin request is required" }, { status: 403 });
	try {
		if (request.method === "GET") {
			if (!id) return Response.json({ visualizations: selectionVisuals.list(chat) }, { headers: HEADERS });
			const record = selectionVisuals.read(chat, id);
			if (!record) return Response.json({ error: "Unknown visualization" }, { status: 404 });
			const asset = new URL(request.url).searchParams.get("asset");
			if (!asset) return Response.json(summarizeSelectionVisual(record), { headers: HEADERS });
			if (!record.output) return Response.json({ error: "Visualization is not ready" }, { status: 404 });
			const output = record.output;
			if (asset === "source") return new Response(output.source, { headers: { ...HEADERS, "Content-Type": "text/plain; charset=utf-8", "Content-Disposition": `attachment; filename="visualization.${output.renderer === "manim" || output.renderer === "matplotlib" ? "py" : output.format}"` } });
			if (asset !== "render" && asset !== "download") return Response.json({ error: "Unknown asset" }, { status: 400 });
			const content = output.format === "png" || output.format === "mp4" ? new Uint8Array(Buffer.from(output.content, "base64")) : output.content;
			const headers = new Headers({ ...HEADERS, "Content-Type": MIME[output.format], "Content-Security-Policy": "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'", ...(asset === "download" ? { "Content-Disposition": `attachment; filename="visualization.${output.format}"` } : {}) });
			if (output.format === "mp4" && content instanceof Uint8Array) {
				const size = content.byteLength;
				headers.set("Accept-Ranges", "bytes");
				headers.set("Content-Length", String(size));
				const range = request.headers.get("range");
				// Ignore unsupported/malformed ranges; support a single byte range for video seeking.
				const match = range && /^bytes=(\d*)-(\d*)$/.exec(range);
				if (match && (match[1] || match[2])) {
					const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
					const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
					if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) {
						headers.set("Content-Range", `bytes */${size}`); headers.set("Content-Length", "0");
						return new Response(null, { status: 416, headers });
					}
					headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
					headers.set("Content-Length", String(end - start + 1));
					return new Response(content.slice(start, end + 1), { status: 206, headers });
				}
			}
			return new Response(content, { headers });
		}
		if (request.method !== "POST") return Response.json({ error: "Method not allowed" }, { status: 405 });
		if (request.headers.get("x-learnharness-visual") !== "1" || request.headers.get("origin") !== origin) return Response.json({ error: "A same-origin visualization action is required" }, { status: 403 });
		const reader = request.body?.getReader(); let size = 0; const chunks: Uint8Array[] = [];
		if (!reader) throw new Error("Missing visualization input");
		try { for (;;) { const item = await reader.read(); if (item.done) break; size += item.value.length; if (size > 48000) { await reader.cancel(); return Response.json({ error: "Selection too large" }, { status: 413 }); } chunks.push(item.value); } } finally { reader.releaseLock(); }
		const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
		if (id) {
			if (!selectionVisuals.read(chat, id)) return Response.json({ error: "Unknown visualization" }, { status: 404 });
			if (body.op === "stop") selectionVisuals.stop(chat, id);
			else if (body.op === "open" && typeof body.open === "boolean") selectionVisuals.setOpen(chat, id, body.open);
			else if (body.op === "retry") return Response.json(summarizeSelectionVisual(await selectionVisuals.start(chat, undefined, id)), { status: 202, headers: HEADERS });
			else throw new Error("Unknown visualization action");
			return Response.json({ ok: true }, { headers: HEADERS });
		}
		return Response.json(summarizeSelectionVisual(await selectionVisuals.start(chat, body)), { status: 202, headers: HEADERS });
	} catch (error) { return Response.json({ error: error instanceof Error ? error.message : "Visualization request failed" }, { status: 400, headers: HEADERS }); }
}
