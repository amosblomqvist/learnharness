import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";

import { ACP_AUTH_LINK_PREFIX, ANTIGRAVITY_BROWSER_MARKER, AntigravityError } from "./constants.ts";
import { killProcessTree } from "./process-tree.ts";

/** ACP's auth_required, and the 1.5 CLI's internal error when it has no sign-in and no display. */
function isSignInRequired(error: { code?: number; message?: string }): boolean {
	return error.code === -32000 || (error.code === -32603 && (error.message ?? "").startsWith("No browser is available here"));
}

export type AcpContentBlock =
	| { type: "text"; text: string }
	| { type: "image"; data: string; mimeType: string };

export type AcpUsage = {
	inputTokens?: number;
	outputTokens?: number;
	cachedReadTokens?: number;
	cachedWriteTokens?: number;
	thoughtTokens?: number;
	totalTokens?: number;
};

export type AcpSessionUpdate =
	| { sessionUpdate: "agent_message_chunk"; content?: { type?: string; text?: string } }
	| { sessionUpdate: "agent_thought_chunk"; content?: { type?: string; text?: string } }
	| { sessionUpdate: "usage_update"; used?: number; size?: number }
	| { sessionUpdate: "tool_call"; toolCallId?: string; name?: string; args?: Record<string, unknown>; status?: string }
	| { sessionUpdate: "tool_call_update"; toolCallId?: string; status?: string }
	| { sessionUpdate: string; [key: string]: unknown };

export type AcpPromptResult = {
	stopReason?: string;
	usage?: AcpUsage;
};

type JsonRpcResponse = {
	jsonrpc?: string;
	id?: number | string;
	result?: unknown;
	error?: { code?: number; message?: string; data?: unknown };
	method?: string;
	params?: Record<string, unknown>;
};

type PendingRequest = {
	resolve: (value: unknown) => void;
	reject: (error: Error) => void;
};

export type AcpPermissionHandler = (params: Record<string, unknown>) => boolean;

export class AcpClient {
	private nextId = 1;
	private readonly pending = new Map<number, PendingRequest>();
	private readonly updateListeners = new Set<(update: AcpSessionUpdate) => void>();
	private readonly closeListeners = new Set<(error: Error | null) => void>();
	private closed = false;
	private stderrTail = "";

	constructor(
		private readonly child: ChildProcessWithoutNullStreams,
		private readonly allowPermission?: AcpPermissionHandler,
	) {
		const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
		rl.on("line", (line) => this.handleLine(line));

		child.stderr.on("data", (chunk: Buffer) => {
			this.stderrTail = (this.stderrTail + chunk.toString("utf8")).slice(-4_000);
		});
		// A stale sign-in makes agy open a browser; the helper reports it here and agy would wait forever.
		createInterface({ input: child.stderr, crlfDelay: Infinity }).on("line", (line) => {
			if (line.trim().startsWith(ANTIGRAVITY_BROWSER_MARKER)) this.failClosed(new Error(AntigravityError.NotSignedIn));
		});

		child.on("error", (error) => this.handleClose(error));
		child.on("exit", (code, signal) => {
			const detail = this.stderrTail.trim();
			const reason = code === 0 || this.closed
				? null
				: new Error(detail || `agy acp exited (${signal ?? `code ${code ?? "unknown"}`})`);
			this.handleClose(reason);
		});
	}

	get isClosed(): boolean {
		return this.closed;
	}

	onUpdate(listener: (update: AcpSessionUpdate) => void): () => void {
		this.updateListeners.add(listener);
		return () => this.updateListeners.delete(listener);
	}

	onClose(listener: (error: Error | null) => void): () => void {
		this.closeListeners.add(listener);
		return () => this.closeListeners.delete(listener);
	}

	/** `timeoutMs`: give up, and stop agy, when no answer arrives in time (its state is then unknown). */
	request<T = unknown>(method: string, params?: Record<string, unknown>, options: { timeoutMs?: number } = {}): Promise<T> {
		if (this.closed) {
			return Promise.reject(new Error("agy acp connection is closed"));
		}
		const id = this.nextId++;
		return new Promise<T>((resolve, reject) => {
			const timer = options.timeoutMs === undefined
				? undefined
				: setTimeout(() => this.failClosed(new Error(AntigravityError.NoResponse)), options.timeoutMs);
			timer?.unref?.();
			this.pending.set(id, {
				resolve: (value) => { clearTimeout(timer); resolve(value as T); },
				reject: (error) => { clearTimeout(timer); reject(error); },
			});
			const payload = JSON.stringify({ jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) });
			this.child.stdin.write(`${payload}\n`, (error) => {
				if (error) {
					this.pending.delete(id);
					clearTimeout(timer);
					reject(error);
				}
			});
		});
	}

	notify(method: string, params?: Record<string, unknown>): void {
		if (this.closed) return;
		const payload = JSON.stringify({ jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) });
		this.child.stdin.write(`${payload}\n`);
	}

	close(): void {
		this.failClosed(new Error("agy acp connection closed"));
	}

	/** Close the connection and fail every pending request with `error`. */
	private failClosed(error: Error): void {
		if (this.closed) return;
		this.closed = true;
		try {
			this.child.stdin.end();
		} catch {
			// ignore
		}
		killProcessTree(this.child);
		this.rejectPending(error);
	}

	private handleLine(line: string): void {
		const trimmed = line.trim();
		if (!trimmed) return;
		// agy prints a Google link instead of JSON-RPC when this profile has no usable sign-in.
		if (trimmed.startsWith(ACP_AUTH_LINK_PREFIX)) {
			this.failClosed(new Error(AntigravityError.NotSignedIn));
			return;
		}
		let msg: JsonRpcResponse;
		try {
			msg = JSON.parse(trimmed) as JsonRpcResponse;
		} catch {
			return;
		}

		// Response to one of our outgoing requests
		if (typeof msg.id === "number" && !msg.method) {
			const entry = this.pending.get(msg.id);
			if (!entry) return;
			this.pending.delete(msg.id);
			if (msg.error) {
				entry.reject(new Error(isSignInRequired(msg.error)
					? AntigravityError.NotSignedIn
					: msg.error.message || `ACP error ${msg.error.code ?? "unknown"}`));
			} else {
				entry.resolve(msg.result);
			}
			return;
		}

		// Server-initiated notification: session/update
		if (msg.method === "session/update") {
			const update = msg.params?.update as AcpSessionUpdate | undefined;
			if (update && typeof update === "object") {
				for (const listener of this.updateListeners) listener(update);
			}
			return;
		}

		// Server-initiated permission request (scoped to LearnHarness MCP tools)
		if ((typeof msg.id === "number" || typeof msg.id === "string") && msg.method === "session/request_permission") {
			const params = msg.params ?? {};
			const allowed = this.allowPermission ? this.allowPermission(params) : false;
			const options = (params.options as Array<{ optionId?: string; kind?: string }> | undefined) ?? [];
			// Approve once, never for the rest of the session; reject anything else,
			// including an allowed tool that agy offers only "always" for.
			const once = allowed ? options.find((opt) => opt.kind === "allow_once") : undefined;
			const chosen = once ?? options.find((opt) => opt.kind === "reject_once") ?? options.find((opt) => opt.kind === "reject_always");
			const response = chosen?.optionId
				? { outcome: { outcome: "selected", optionId: chosen.optionId } }
				: { outcome: { outcome: "cancelled" } };
			this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: response })}\n`);
			return;
		}

		// Any other client method (fs/*, terminal/*): the client offers none of them.
		if ((typeof msg.id === "number" || typeof msg.id === "string") && typeof msg.method === "string") {
			this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `Method not supported: ${msg.method}` } })}\n`);
		}
	}

	private handleClose(error: Error | null): void {
		const wasClosed = this.closed;
		this.closed = true;
		this.rejectPending(error ?? new Error("agy acp process exited"));
		if (!wasClosed || error) {
			for (const listener of this.closeListeners) listener(error);
		}
		this.closeListeners.clear();
		this.updateListeners.clear();
	}

	private rejectPending(error: Error): void {
		for (const entry of this.pending.values()) entry.reject(error);
		this.pending.clear();
	}
}
