/**
 * Server-side NotebookLM MCP client backed by `@modelcontextprotocol/sdk`.
 *
 * Uses a `globalThis`-cached stdio connection so Next.js HMR / multiple
 * route modules share one child process instead of leaking orphan MCP
 * servers. Reconnects automatically when settings (command/args) change or
 * when the child process exits.
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { effectiveSettings } from "./stores.ts";

export interface NotebookSummary {
	id: string;
	title: string;
	sourceCount: number;
	isShared: boolean;
}

export interface NotebookDetail {
	notebookId: string;
	title: string;
	sourceCount: number;
	sources: Array<{ id: string; title: string }>;
}

export interface NotebookQueryResult {
	answer: string;
	conversationId?: string;
	raw: unknown;
}

export interface NotebookLmStatus {
	enabled: boolean;
	connected: boolean;
	authenticated: boolean;
	command: string;
	args: string[];
	notebooks: NotebookSummary[];
	error?: string;
}

export interface NotebookLmClientApi {
	getStatus(): Promise<NotebookLmStatus>;
	refreshAuth(): Promise<string>;
	listNotebooks(): Promise<NotebookSummary[]>;
	getNotebook(notebookId: string): Promise<NotebookDetail>;
	getSourceGuide(sourceId: string): Promise<string>;
	generateMindMap(sourceIds: string[]): Promise<unknown>;
	queryNotebook(
		notebookId: string,
		query: string,
		options?: { sourceIds?: string[]; conversationId?: string },
	): Promise<NotebookQueryResult>;
	resetConnection(): Promise<void>;
}

interface ConnectionSlot {
	key: string;
	client: Client;
	transport: StdioClientTransport;
}

interface GlobalNlmState {
	__lhNotebookLmConn?: ConnectionSlot;
	__lhNotebookLmConnecting?: Promise<ConnectionSlot>;
}

function nlmGlobal(): GlobalNlmState {
	return globalThis as typeof globalThis & GlobalNlmState;
}

function extractToolText(result: unknown): string {
	if (!result || typeof result !== "object") return "";
	const content = (result as { content?: unknown }).content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((c): c is { type: string; text: string } => typeof c === "object" && c !== null && (c as { type?: unknown }).type === "text" && typeof (c as { text?: unknown }).text === "string")
		.map((c) => c.text)
		.join("\n")
		.trim();
}

function isErrorResult(result: unknown): boolean {
	return Boolean(result && typeof result === "object" && (result as { isError?: unknown }).isError === true);
}

/** Parse `notebook_list` markdown lines emitted by notebooklm-mcp-server. */
export function parseNotebookListText(text: string): NotebookSummary[] {
	const trimmed = text.trim();
	if (!trimmed || /^No notebooks found/i.test(trimmed)) return [];
	// Also support JSON responses from alternative servers.
	if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
		try {
			const parsed = JSON.parse(trimmed) as unknown;
			const arr = Array.isArray(parsed)
				? parsed
				: Array.isArray((parsed as Record<string, unknown>).notebooks)
					? ((parsed as Record<string, unknown>).notebooks as unknown[])
					: [];
			return arr
				.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
				.map((item) => ({
					id: String(item.id ?? item.notebook_id ?? ""),
					title: String(item.title ?? "").trim() || "Untitled notebook",
					sourceCount: Number(item.sourceCount ?? item.source_count ?? 0) || 0,
					isShared: Boolean(item.isShared ?? item.is_shared ?? false),
				}))
				.filter((n) => Boolean(n.id));
		} catch {
			/* fall through to markdown parser */
		}
	}

	const notebooks: NotebookSummary[] = [];
	const blocks = trimmed.split(/\n(?=- \*\*)/);
	for (const block of blocks) {
		const headerMatch = block.match(/^- \*\*(.*?)\*\*(\s+\[shared\])?\s*\|\s*(.+)/);
		const idMatch = block.match(/ID:\s*([A-Za-z0-9_-]+)/);
		if (!headerMatch || !idMatch) continue;
		const rawTitle = (headerMatch[1] ?? "").trim();
		const isShared = Boolean(headerMatch[2]);
		const sourcePart = headerMatch[3] ?? "";
		const countMatch = sourcePart.match(/(\d+)\s+source/i);
		notebooks.push({
			id: idMatch[1]!,
			title: rawTitle || "Untitled notebook",
			sourceCount: countMatch ? Number(countMatch[1]) : 0,
			isShared,
		});
	}
	return notebooks;
}

async function closeSlot(slot: ConnectionSlot | undefined): Promise<void> {
	if (!slot) return;
	try {
		await slot.client.close();
	} catch {
		/* best-effort */
	}
}

async function ensureConnection(): Promise<Client> {
	const cfg = effectiveSettings().notebooklm;
	if (!cfg.enabled) {
		throw new Error("NotebookLM 集成已在设置中关闭");
	}
	const key = JSON.stringify({ command: cfg.command, args: cfg.args });
	const state = nlmGlobal();

	if (state.__lhNotebookLmConn && state.__lhNotebookLmConn.key === key) {
		return state.__lhNotebookLmConn.client;
	}

	if (state.__lhNotebookLmConnecting) {
		const existing = await state.__lhNotebookLmConnecting;
		if (existing.key === key) return existing.client;
	}

	const oldSlot = state.__lhNotebookLmConn;
	state.__lhNotebookLmConn = undefined;
	if (oldSlot) await closeSlot(oldSlot);

	const connectPromise = (async (): Promise<ConnectionSlot> => {
		const transport = new StdioClientTransport({
			command: cfg.command,
			args: cfg.args,
			stderr: "pipe",
		});
		const client = new Client({ name: "learnharness", version: "0.7.0" });
		transport.onclose = () => {
			if (state.__lhNotebookLmConn?.transport === transport) {
				state.__lhNotebookLmConn = undefined;
			}
		};
		transport.onerror = () => {
			if (state.__lhNotebookLmConn?.transport === transport) {
				state.__lhNotebookLmConn = undefined;
			}
		};
		await client.connect(transport);
		const slot: ConnectionSlot = { key, client, transport };
		state.__lhNotebookLmConn = slot;
		return slot;
	})();

	state.__lhNotebookLmConnecting = connectPromise;
	try {
		const slot = await connectPromise;
		return slot.client;
	} finally {
		if (state.__lhNotebookLmConnecting === connectPromise) {
			state.__lhNotebookLmConnecting = undefined;
		}
	}
}

async function callMcpTool(name: string, args: Record<string, unknown>, timeoutMs = 120_000): Promise<string> {
	const client = await ensureConnection();
	const result = await client.callTool(
		{ name, arguments: args },
		undefined,
		{ timeout: timeoutMs },
	);
	const text = extractToolText(result);
	if (isErrorResult(result)) {
		throw new Error(text || `NotebookLM tool "${name}" failed`);
	}
	return text;
}

export const notebookLmClient: NotebookLmClientApi = {
	async resetConnection(): Promise<void> {
		const state = nlmGlobal();
		const old = state.__lhNotebookLmConn;
		state.__lhNotebookLmConn = undefined;
		await closeSlot(old);
	},

	async refreshAuth(): Promise<string> {
		return callMcpTool("refresh_auth", {}, 30_000);
	},

	async listNotebooks(): Promise<NotebookSummary[]> {
		const text = await callMcpTool("notebook_list", {}, 45_000);
		return parseNotebookListText(text);
	},

	async getNotebook(notebookId: string): Promise<NotebookDetail> {
		const text = await callMcpTool("notebook_get", { notebook_id: notebookId }, 45_000);
		try {
			const parsed = JSON.parse(text) as Record<string, unknown>;
			const rawSources = Array.isArray(parsed.sources) ? parsed.sources : [];
			const sources = rawSources
				.filter((s): s is Record<string, unknown> => Boolean(s && typeof s === "object"))
				.map((s) => ({
					id: String(s.id ?? s.source_id ?? ""),
					title: String(s.title ?? "").trim() || "Untitled source",
				}))
				.filter((s) => Boolean(s.id));
			return {
				notebookId: String(parsed.notebook_id ?? notebookId),
				title: String(parsed.title ?? "").trim() || "Untitled notebook",
				sourceCount: Number(parsed.source_count ?? sources.length) || sources.length,
				sources,
			};
		} catch {
			return {
				notebookId,
				title: "Untitled notebook",
				sourceCount: 0,
				sources: [],
			};
		}
	},

	async getSourceGuide(sourceId: string): Promise<string> {
		return callMcpTool("source_get_guide", { source_id: sourceId }, 60_000);
	},

	async generateMindMap(sourceIds: string[]): Promise<unknown> {
		const text = await callMcpTool("mind_map_generate", { source_ids: sourceIds }, 90_000);
		try {
			return JSON.parse(text);
		} catch {
			return text;
		}
	},

	async queryNotebook(
		notebookId: string,
		query: string,
		options?: { sourceIds?: string[]; conversationId?: string },
	): Promise<NotebookQueryResult> {
		const args: Record<string, unknown> = {
			notebook_id: notebookId,
			query,
		};
		if (options?.sourceIds && options.sourceIds.length > 0) {
			args.source_ids = options.sourceIds;
		}
		if (options?.conversationId) {
			args.conversation_id = options.conversationId;
		}
		const text = await callMcpTool("notebook_query", args, 120_000);
		try {
			const parsed = JSON.parse(text) as Record<string, unknown>;
			const answer =
				typeof parsed.answer === "string"
					? parsed.answer
					: typeof parsed.text === "string"
						? parsed.text
						: typeof parsed.response === "string"
							? parsed.response
							: text;
			const conversationId =
				typeof parsed.conversation_id === "string"
					? parsed.conversation_id
					: typeof parsed.conversationId === "string"
						? parsed.conversationId
						: undefined;
			return { answer, conversationId, raw: parsed };
		} catch {
			return { answer: text, raw: text };
		}
	},

	async getStatus(): Promise<NotebookLmStatus> {
		const cfg = effectiveSettings().notebooklm;
		if (!cfg.enabled) {
			return {
				enabled: false,
				connected: false,
				authenticated: false,
				command: cfg.command,
				args: cfg.args,
				notebooks: [],
			};
		}
		try {
			const notebooks = await this.listNotebooks();
			return {
				enabled: true,
				connected: true,
				authenticated: true,
				command: cfg.command,
				args: cfg.args,
				notebooks,
			};
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			const isAuthErr = /auth|cookie|login|expired|401|403/i.test(message);
			return {
				enabled: true,
				connected: isAuthErr,
				authenticated: false,
				command: cfg.command,
				args: cfg.args,
				notebooks: [],
				error: message,
			};
		}
	},
};
