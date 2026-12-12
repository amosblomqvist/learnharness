import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { AUTH_FILE, PATHS } from "../../config.ts";
import { isSensitivePath } from "../agent/tools/fs-shared.ts";
import type { ChatRecord } from "../core/contracts.ts";
import { getGraph } from "../core/graph.ts";
import { sessionMarkdown } from "../core/session-markdown.ts";
import { chatStore } from "../store/chats.ts";
import { graphStore } from "../store/graph.ts";
import { page } from "./paging.ts";
import { sessionResults } from "./results.ts";

const idSchema = z.string().regex(/^[A-Za-z0-9_-]+$/).max(200);
const paging = {
	cursor: z.string().optional(),
	pageSize: z.number().int().min(1).max(24000).optional(),
};
const filters = {
	kind: z.enum(["teach", "practice"]).optional(),
	date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("UTC creation date, YYYY-MM-DD"),
	text: z.string().max(1000).optional(),
	limit: z.number().int().min(1).max(100).default(20),
	offset: z.number().int().min(0).default(0),
};
const forbiddenName = (file: string) => /^(?:\.?auth\.json(?:\..*)?|.*-credentials\.json(?:\..*)?)$/i.test(file);

function checkSourcePath(file: string): string {
	const absolute = path.resolve(file);
	if (
		!path.isAbsolute(file) ||
		file.split(/[\\/]/).includes("..") ||
		absolute.split(path.sep).some(forbiddenName) ||
		isSensitivePath(absolute, os.homedir(), AUTH_FILE)
	) {
		throw new Error("Source path is protected");
	}
	// Refuse every symlink component, including a registered path into a linked directory.
	let current = path.parse(absolute).root;
	for (const component of absolute.slice(current.length).split(path.sep)) {
		if (!component) continue;
		current = path.join(current, component);
		if (fs.lstatSync(current).isSymbolicLink()) throw new Error("Linked source paths are not allowed");
	}
	return absolute;
}

function session(id: string): ChatRecord {
	idSchema.parse(id);
	if (forbiddenName(`${id}.json`)) throw new Error("Protected session ID");
	const record = chatStore.getChat(id);
	if (!record || !Array.isArray(record.messages)) throw new Error("Session not found");
	return record;
}

/** Sorting, date filters and summaries read these fields; a record without them cannot be listed. */
function listable(chat: ChatRecord): ChatRecord {
	if (
		typeof chat.id !== "string" ||
		typeof chat.title !== "string" ||
		typeof chat.createdAt !== "string" ||
		typeof chat.updatedAt !== "string"
	) {
		throw new Error("Session not listable");
	}
	return chat;
}

/** Each chat file is isolated, as the app's own chat listing isolates its records. Unreadable or unlistable files are reported by id in `skipped`. */
function sessions(): { sessions: ChatRecord[]; skipped: string[] } {
	if (!fs.existsSync(/* turbopackIgnore: true */ PATHS.chats)) return { sessions: [], skipped: [] };
	const listed: ChatRecord[] = [];
	const skipped: string[] = [];
	for (const file of fs.readdirSync(/* turbopackIgnore: true */ PATHS.chats)) {
		if (!/^[A-Za-z0-9_-]+\.json$/.test(file) || forbiddenName(file)) continue;
		const id = file.slice(0, -5);
		try {
			listed.push(listable(session(id)));
		} catch {
			skipped.push(id);
		}
	}
	return {
		sessions: listed.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id)),
		skipped: skipped.sort(),
	};
}

const summary = (chat: ChatRecord) => ({
	id: chat.id,
	title: chat.title,
	kind: chat.kind ?? "teach",
	createdAt: chat.createdAt,
	updatedAt: chat.updatedAt,
	messageCount: chat.messages.length,
});

export function createMcpServer(expectedDataDir?: string): McpServer {
	const server = new McpServer({ name: "learnharness", version: "1.0.0" });
	const guard = () => {
		const resolvedData = path.resolve(/* turbopackIgnore: true */ PATHS.data);
		if (expectedDataDir && resolvedData !== path.resolve(/* turbopackIgnore: true */ expectedDataDir)) {
			throw new Error("Data directory changed");
		}
		if (fs.existsSync(/* turbopackIgnore: true */ PATHS.data)) {
			if (
				fs.lstatSync(/* turbopackIgnore: true */ PATHS.data).isSymbolicLink() ||
				fs.realpathSync(/* turbopackIgnore: true */ PATHS.data) !== resolvedData
			) {
				throw new Error("Unsafe data directory");
			}
		}
	};

	function register<S extends z.ZodRawShape>(
		name: string,
		description: string,
		shape: S,
		read: (args: z.infer<z.ZodObject<S>>) => unknown,
		format: "json" | "markdown" | "text" = "json",
	) {
		server.registerTool(
			name,
			{
				description: `${description} Output is a character page; pass nextCursor with the same arguments to continue.`,
				inputSchema: { ...shape, ...paging } as z.ZodRawShape,
				annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
			},
			async (args): Promise<CallToolResult> => {
				try {
					guard();
					const value = read(args as unknown as z.infer<z.ZodObject<S>>);
					const output = page(value, format, args.cursor as string | undefined, args.pageSize as number | undefined);
					return { content: [{ type: "text", text: JSON.stringify(output) }] };
				} catch (error) {
					// Do not expose filesystem paths or raw parse errors containing private input.
					console.error(`[mcp] ${name}: ${error instanceof Error ? error.message : "read failed"}`);
					return { isError: true, content: [{ type: "text", text: "Read refused: invalid request, unavailable record, or unsafe data path." }] };
				}
			},
		);
	}

	const filteredSessions = (args: z.infer<z.ZodObject<typeof filters>>) => {
		const found = sessions();
		const matches = found.sessions.filter(
			(chat) =>
				(!args.kind || (chat.kind ?? "teach") === args.kind) &&
				(!args.date || chat.createdAt.startsWith(args.date)) &&
				(!args.text ||
					`${chat.title}\n${sessionMarkdown(chat.messages)}`.toLowerCase().includes(args.text.toLowerCase())),
		);
		return { matches, skipped: found.skipped };
	};

	const listSessions = (args: z.infer<z.ZodObject<typeof filters>>) => {
		const { matches: all, skipped } = filteredSessions(args);
		return {
			skipped,
			sessions: all.slice(args.offset, args.offset + args.limit).map(summary),
			matched: all.length,
			nextOffset: args.offset + args.limit < all.length ? args.offset + args.limit : null,
		};
	};

	register("list_sessions", "List sessions, newest first. limit caps matches before character paging.", filters, listSessions);
	register(
		"search_sessions",
		"Search titles and learner-visible transcripts, case-insensitively.",
		{ ...filters, text: z.string().min(1).max(1000) },
		listSessions,
	);
	register(
		"get_session",
		"Get a session transcript or structured question/answer results.",
		{ id: idSchema, mode: z.enum(["markdown", "structured"]).default("markdown") },
		(args) => {
			const chat = session(args.id);
			return args.mode === "structured"
				? { ...summary(chat), results: sessionResults(chat) }
				: { ...summary(chat), markdown: sessionMarkdown(chat.messages, { title: chat.title }) };
		},
	);
	register(
		"get_session_results",
		"Get graded quiz/explain/probe/recall results, confidence, practice outcomes, and ask_user_question answers.",
		{ id: idSchema },
		(args) => sessionResults(session(args.id)),
	);
	register(
		"list_sources",
		"List imported source IDs and registered paths. Protected paths are omitted.",
		{},
		() =>
			graphStore
				.readSources()
				.filter((source) => {
					try {
						checkSourcePath(source.filePath);
						return true;
					} catch {
						return false;
					}
				})
				.map(({ id, filePath, importedAt }) => ({ id, filePath, importedAt })),
	);
	register(
		"read_source",
		"Read a registered UTF-8 text source by ID. No arbitrary file paths. Binary files and files above 5 MiB are refused.",
		{ id: idSchema },
		(args) => {
			const source = graphStore.readSources().find((entry) => entry.id === args.id);
			if (!source) throw new Error("Source not found");
			const file = checkSourcePath(source.filePath);
			const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
			try {
				const stat = fs.fstatSync(fd);
				if (!stat.isFile() || stat.size > 5 * 1024 * 1024) throw new Error("Source is not a small text file");
				const bytes = fs.readFileSync(fd);
				if (bytes.includes(0)) throw new Error("Binary source unsupported");
				return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
			} finally {
				fs.closeSync(fd);
			}
		},
		"text",
	);
	register(
		"graph_search",
		"Search merged graph nodes by name, statement, or alias.",
		{
			text: z.string().max(1000),
			limit: z.number().int().min(1).max(100).default(20),
			offset: z.number().int().min(0).default(0),
		},
		(args) => {
			const all = getGraph(graphStore).nodes.filter((node) =>
				[node.name, node.statement, ...node.aliases].some((text) => text.toLowerCase().includes(args.text.toLowerCase())),
			);
			return {
				nodes: all.slice(args.offset, args.offset + args.limit),
				matched: all.length,
				nextOffset: args.offset + args.limit < all.length ? args.offset + args.limit : null,
			};
		},
	);
	register("get_graph_node", "Get a merged graph node with its reasoning chains.", { id: idSchema }, (args) => {
		const graph = getGraph(graphStore);
		const node = graph.nodes.find((entry) => entry.id === args.id);
		if (!node) throw new Error("Graph node not found");
		return {
			node,
			chains: graph.chains.filter((chain) => chain.conclusion === args.id || chain.premises.includes(args.id)),
		};
	});

	server.registerResource(
		"session",
		new ResourceTemplate("learnharness://session/{id}", { list: undefined }),
		{ mimeType: "application/json" },
		async (uri) => {
			guard();
			const id = idSchema.parse(decodeURIComponent(uri.pathname.slice(1)));
			const chat = session(id);
			const value = { ...summary(chat), markdown: sessionMarkdown(chat.messages, { title: chat.title }) };
			return {
				contents: [
					{
						uri: uri.href,
						mimeType: "application/json",
						text: JSON.stringify(page(value, "json", uri.searchParams.get("cursor") ?? "0")),
					},
				],
			};
		},
	);

	return server;
}
