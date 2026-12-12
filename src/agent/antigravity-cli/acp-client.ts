import { type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface, type Interface } from "node:readline";

export class AcpRpcError extends Error {
	readonly code: number;
	readonly data?: unknown;

	constructor(code: number, message: string, data?: unknown) {
		super(message);
		this.name = "AcpRpcError";
		this.code = code;
		this.data = data;
	}
}

type PendingRequest = {
	resolve: (value: unknown) => void;
	reject: (error: Error) => void;
	abortCleanup?: () => void;
};

type JsonRpcMessage = {
	jsonrpc?: string;
	id?: string | number;
	method?: string;
	params?: unknown;
	result?: unknown;
	error?: { code?: number; message?: string; data?: unknown };
};

const MAX_STDERR_BYTES = 16_384;

export class AcpClient {
	private nextId = 0;
	private readonly pending = new Map<string | number, PendingRequest>();
	private readonly readline: Interface;
	private notificationHandler?: (method: string, params: unknown) => void;
	private serverRequestHandler?: (id: string | number, method: string, params: unknown) => void;
	private exitHandler?: (code: number | null, signal: NodeJS.Signals | null, stderr: string) => void;
	private stderrText = "";
	private closed = false;

	constructor(private readonly child: ChildProcessWithoutNullStreams) {
		this.readline = createInterface({ input: child.stdout, crlfDelay: Infinity });
		this.readline.on("line", (line) => this.handleLine(line));
		child.stderr?.on("data", (chunk: Buffer | string) => {
			if (this.stderrText.length >= MAX_STDERR_BYTES) return;
			this.stderrText += chunk.toString();
		});
		child.stdin?.on?.("error", () => {
			// Ignore async EPIPE / ERR_STREAM_DESTROYED during child shutdown;
			// child "close" rejects any pending RPCs cleanly.
		});
		child.once("error", (error) => {
			this.rejectAll(error instanceof Error ? error : new Error(String(error)));
		});
		child.once("close", (code, signal) => {
			this.closed = true;
			const msg = this.stderrText.trim() || `agy ACP process exited (${code ?? signal ?? "closed"})`;
			this.rejectAll(new Error(msg));
			this.exitHandler?.(code, signal, this.stderrText.trim());
		});
	}

	get stderr(): string {
		return this.stderrText.trim();
	}

	onNotification(handler: (method: string, params: unknown) => void): void {
		this.notificationHandler = handler;
	}

	onServerRequest(handler: (id: string | number, method: string, params: unknown) => void): void {
		this.serverRequestHandler = handler;
	}

	onExit(handler: (code: number | null, signal: NodeJS.Signals | null, stderr: string) => void): void {
		this.exitHandler = handler;
	}

	private isStdinClosed(): boolean {
		const stdin = this.child.stdin;
		return this.closed || Boolean(stdin?.destroyed) || stdin?.writable === false;
	}

	request<T = unknown>(method: string, params?: unknown, signal?: AbortSignal): Promise<T> {
		if (this.isStdinClosed()) {
			return Promise.reject(new Error(this.stderrText.trim() || "agy ACP connection is closed"));
		}
		if (signal?.aborted) {
			return Promise.reject(new Error("Request was aborted"));
		}

		const id = ++this.nextId;
		return new Promise<T>((resolve, reject) => {
			let abortCleanup: (() => void) | undefined;
			if (signal) {
				const onAbort = () => {
					const entry = this.pending.get(id);
					if (!entry) return;
					this.pending.delete(id);
					entry.reject(new Error("Request was aborted"));
				};
				signal.addEventListener("abort", onAbort, { once: true });
				abortCleanup = () => signal.removeEventListener("abort", onAbort);
			}

			this.pending.set(id, {
				resolve: (value) => resolve(value as T),
				reject,
				abortCleanup,
			});

			try {
				this.write({ jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) });
			} catch (error) {
				const entry = this.pending.get(id);
				this.pending.delete(id);
				entry?.abortCleanup?.();
				reject(error instanceof Error ? error : new Error(String(error)));
			}
		});
	}

	notify(method: string, params?: unknown): void {
		if (this.isStdinClosed()) return;
		try {
			this.write({ jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) });
		} catch {
			// Best-effort notification during teardown.
		}
	}

	reply(id: string | number, result: unknown): void {
		if (this.isStdinClosed()) return;
		try {
			this.write({ jsonrpc: "2.0", id, result });
		} catch {
			// Best-effort reply during teardown.
		}
	}

	replyError(id: string | number, code: number, message: string): void {
		if (this.isStdinClosed()) return;
		try {
			this.write({ jsonrpc: "2.0", id, error: { code, message } });
		} catch {
			// Best-effort reply during teardown.
		}
	}

	close(): void {
		if (this.closed) return;
		this.closed = true;
		this.readline.close();
		this.rejectAll(new Error("agy ACP client closed"));
	}

	private write(payload: Record<string, unknown>): void {
		this.child.stdin.write(`${JSON.stringify(payload)}\n`);
	}

	private rejectAll(error: Error): void {
		for (const [id, entry] of this.pending) {
			this.pending.delete(id);
			entry.abortCleanup?.();
			entry.reject(error);
		}
	}

	private handleLine(rawLine: string): void {
		const trimmed = rawLine.trim();
		if (!trimmed || !trimmed.startsWith("{")) return;
		let message: JsonRpcMessage;
		try {
			message = JSON.parse(trimmed) as JsonRpcMessage;
		} catch {
			return;
		}

		if (typeof message.method === "string") {
			if (message.id !== undefined && message.id !== null) {
				this.serverRequestHandler?.(message.id, message.method, message.params);
			} else {
				this.notificationHandler?.(message.method, message.params);
			}
			return;
		}

		if (message.id !== undefined && message.id !== null) {
			const entry = this.pending.get(message.id);
			if (!entry) return;
			this.pending.delete(message.id);
			entry.abortCleanup?.();
			if (message.error) {
				entry.reject(
					new AcpRpcError(
						typeof message.error.code === "number" ? message.error.code : -32603,
						typeof message.error.message === "string" ? message.error.message : "ACP RPC error",
						message.error.data,
					),
				);
			} else {
				entry.resolve(message.result);
			}
		}
	}
}
