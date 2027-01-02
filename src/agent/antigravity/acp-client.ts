import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { agyDiagnostic, agyDiagnosticEnabled } from "./diagnostics.ts";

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

export type AcpSessionUpdate = { sessionUpdate: string; [key: string]: unknown };
export type AcpPromptResult = { stopReason?: string; usage?: AcpUsage };

type PendingRequest = {
	method: string;
	onResponseReceived?: () => void;
	respond: (result: { value: unknown } | { error: Error }) => void;
	reject: (error: Error) => void;
};
/** An owned choice carries its authority through the async decision to stdin. */
type AcpPermissionDecision = boolean | { allowed: boolean; isCurrent: () => boolean } | undefined;
/** undefined means the host no longer owns the work and must not answer. */
export type AcpPermissionHandler = (params: Record<string, unknown>) => AcpPermissionDecision | Promise<AcpPermissionDecision>;
export type AcpRequestOptions = {
	signal?: AbortSignal;
	timeoutMs?: number;
	onSent?: () => void;
	onResponseReceived?: () => void;
	assertDispatch?: () => void;
	/** Synchronous local state transition at stdin; undo a refused write. */
	onWriting?: () => () => void;
	/** A local write refusal can reject just this request. A real stream or
	 * process error still closes the connection via its own event. */
	keepConnectionOnWriteFailure?: () => boolean;
};

export class AcpClient {
	private nextId = 1;
	private readonly pending = new Map<number, PendingRequest>();
	private readonly updateListeners = new Set<(update: AcpSessionUpdate, sessionId?: string) => void>();
	private readonly closeListeners = new Set<(error: Error | null) => void>();
	private readonly rl: ReturnType<typeof createInterface>;
	private closed = false;
	private readonly permissionDiagnostics = agyDiagnosticEnabled() ? { callbacks: 0, allowed: 0, rejected: 0, selectedAllow: 0, selectedReject: 0, cancelled: 0 } : undefined;
	private exited = false;
	private readonly exitedPromise: Promise<void>;
	private readonly ownedGroup: number | undefined;
	private groupGone = false;

	constructor(
		private readonly child: ChildProcessWithoutNullStreams,
		private allowPermission: AcpPermissionHandler = () => false,
		ownsProcessGroup = false,
	) {
		this.ownedGroup = ownsProcessGroup && process.platform !== "win32" ? child.pid : undefined;
		this.exitedPromise = new Promise(resolve => {
			const exited = () => { this.exited = true; resolve(); };
			child.once("close", exited);
			// Spawn failure has no live process to wait for.
			child.once("error", () => { if (child.pid === undefined) exited(); });
		});
		this.rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
		this.rl.on("line", (line) => this.handleLine(line));
		this.rl.on("close", () => this.handleClose(new Error("agy acp output closed")));
		// Drain stderr; native sign-in diagnostics may contain authorization URLs.
		child.stderr.resume();
		child.on("error", (error) => this.handleClose(error));
		child.stdin.on("error", (error) => this.handleClose(error));
		child.stdout.on("error", (error) => this.handleClose(error));
		child.on("close", (code, signal) => {
			this.handleClose(new Error(`agy acp exited (${signal ?? `code ${code ?? "unknown"}`})`));
		});
	}

	get isClosed(): boolean { return this.closed; }

	setPermissionHandler(handler: AcpPermissionHandler): void { this.allowPermission = handler; }

	onUpdate(listener: (update: AcpSessionUpdate, sessionId?: string) => void): () => void {
		this.updateListeners.add(listener);
		return () => this.updateListeners.delete(listener);
	}

	onClose(listener: (error: Error | null) => void): () => void {
		if (this.closed) { listener(null); return () => {}; }
		this.closeListeners.add(listener);
		return () => this.closeListeners.delete(listener);
	}

	request<T = unknown>(method: string, params?: Record<string, unknown> | (() => Record<string, unknown>), options: AcpRequestOptions = {}): Promise<T> {
		if (this.closed) return Promise.reject(new Error("agy acp connection is closed"));
		if (options.signal?.aborted) return Promise.reject(new Error("Request was aborted"));
		const id = this.nextId++;
		return new Promise<T>((resolve, reject) => {
			const timeoutMs = options.timeoutMs ?? (method === "session/prompt" ? 0 : 30_000);
			const timer = timeoutMs > 0 ? setTimeout(() => fail(new Error(`agy acp ${method} timed out`)), timeoutMs) : undefined;
			const onAbort = () => fail(new Error("Request was aborted"));
			const cleanup = () => {
				clearTimeout(timer);
				options.signal?.removeEventListener("abort", onAbort);
				this.pending.delete(id);
			};
			const fail = (error: Error) => { cleanup(); reject(error); };
			let confirmed = !options.onSent;
			let response: Parameters<PendingRequest["respond"]>[0] | undefined;
			const finish = () => {
				if (!response || !confirmed) return;
				if ("error" in response) fail(response.error);
				else { cleanup(); resolve(response.value as T); }
			};
			this.pending.set(id, { method, onResponseReceived: options.onResponseReceived, respond: (result) => { response = result; finish(); }, reject: fail });
			options.signal?.addEventListener("abort", onAbort, { once: true });
			try { this.write({ jsonrpc: "2.0", id, method, params: typeof params === "function" ? params() : params }, () => {
				try {
					options.onSent?.();
					confirmed = true;
					finish();
				} catch (error) { fail(error instanceof Error ? error : new Error(String(error))); this.close(); }
			}, options.assertDispatch, options.onWriting, error => {
				if (!options.keepConnectionOnWriteFailure?.()) return false;
				fail(error);
				return true;
			}); }
			catch (error) { fail(error instanceof Error ? error : new Error(String(error))); }
		});
	}

	notify(method: string, params?: Record<string, unknown>): void {
		if (!this.closed) this.write({ jsonrpc: "2.0", method, params });
	}

	close(): void { this.handleClose(null); }

	/** Only use when agentCapabilities.sessionCapabilities.close was
	 * advertised. A clean JSON-RPC acknowledgement precedes writer retirement. */
	async closeSession(sessionId: string): Promise<void> {
		const result = await this.request<unknown>("session/close", { sessionId }, { timeoutMs: 5_000 });
		if (!result || typeof result !== "object" || Array.isArray(result) || Object.entries(result).some(([key, value]) => key !== "_meta" || !value || typeof value !== "object" || Array.isArray(value))) throw new Error("Antigravity did not acknowledge native session close");
	}

	private groupAbsent(): boolean {
		if (this.ownedGroup === undefined || this.groupGone) return true;
		try { process.kill(-this.ownedGroup, 0); }
		catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") this.groupGone = true; }
		return this.groupGone;
	}

	private signalProcess(signal: NodeJS.Signals): void {
		try {
			if (this.ownedGroup !== undefined) {
				if (!this.groupAbsent()) process.kill(-this.ownedGroup, signal);
			} else if (!this.exited) this.child.kill(signal);
		} catch { /* Retirement checks actual exit/absence; signaling alone proves nothing. */ }
	}

	/** Retire the launched writer and its owned POSIX process group. On
	 * Windows the child close is the only available proof; escaped processes
	 * are not attested by either check. */
	async closeAndWait(): Promise<boolean> {
		this.close();
		const wait = async (milliseconds: number) => {
			const deadline = Date.now() + milliseconds;
			while (Date.now() < deadline) {
				if (this.exited && this.groupAbsent()) return true;
				let timer: ReturnType<typeof setTimeout> | undefined;
				const delay = new Promise<void>(resolve => { timer = setTimeout(resolve, 50); });
				try { await (this.exited ? delay : Promise.race([delay, this.exitedPromise])); }
				finally { clearTimeout(timer); }
			}
			return this.exited && this.groupAbsent();
		};
		if (await wait(2_000)) return true;
		this.signalProcess("SIGKILL");
		return wait(2_000);
	}

	private write(payload: object, onSent?: () => void, assertDispatch?: () => void | boolean, onWriting?: AcpRequestOptions["onWriting"], rejectWrite?: (error: Error) => boolean): boolean {
		if (this.closed) return false;
		const line = `${JSON.stringify(payload)}\n`;
		// Check the fully serialized payload; the permission guard may also
		// synchronously cancel or retire its writer on authority loss.
		if (assertDispatch?.() === false || this.closed) return false;
		const rollback = onWriting?.();
		try {
			this.child.stdin.write(line, (error) => {
				if (error) {
					if (rejectWrite?.(error)) rollback?.();
					else this.handleClose(error);
				} else if (!this.closed) onSent?.();
			});
		} catch (error) { rollback?.(); throw error; }
		return true;
	}

	private handleLine(line: string): void {
		if (this.closed) return;
		let msg: Record<string, unknown>;
		try { msg = JSON.parse(line); } catch { return; }
		if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0") return;
		if (typeof msg.id === "number" && !msg.method) {
			const entry = this.pending.get(msg.id);
			if (!entry) return;
			// Mark the receipt before subsequent lines in the same stdout read,
			// even when onSent or a higher-level observer is still pending.
			entry.onResponseReceived?.();
			const error = msg.error as { message?: string; code?: number } | undefined;
			// Vendor errors may embed credentials, authorization URLs and local
			// paths. Keep protocol operation and numeric code, never raw data.
			if (error) entry.respond({ error: new Error(`Antigravity rejected ${entry.method} (ACP error ${typeof error.code === "number" ? error.code : "unknown"})`) });
			else if (Object.hasOwn(msg, "error") || !Object.hasOwn(msg, "result")) entry.respond({ error: new Error(`Antigravity returned an invalid ACP response to ${entry.method}`) });
			else entry.respond({ value: msg.result });
			return;
		}
		const params = (msg.params ?? {}) as Record<string, unknown>;
		if (msg.method === "session/update") {
			if ((params._meta as { isReplay?: unknown } | undefined)?.isReplay === true) return;
			const update = params.update as AcpSessionUpdate | undefined;
			if (update && typeof update.sessionUpdate === "string") {
				for (const listener of this.updateListeners) listener(update, typeof params.sessionId === "string" ? params.sessionId : undefined);
			}
			return;
		}
		if (typeof msg.id !== "number" && typeof msg.id !== "string") return;
		if (msg.method === "session/request_permission") {
			const id = msg.id;
			const result = this.allowPermission(params);
			if (result instanceof Promise) void result.then(decision => this.respondPermission(id, params, decision)).catch(() => this.close());
			else this.respondPermission(id, params, result);
		} else if (typeof msg.method === "string") {
			this.write({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not supported" } });
		}
	}

	private respondPermission(id: string | number, params: Record<string, unknown>, decision: AcpPermissionDecision): void {
		if (this.closed || decision === undefined) return;
		const { allowed, isCurrent } = typeof decision === "boolean" ? { allowed: decision, isCurrent: undefined } : decision;
		const options = Array.isArray(params.options) ? params.options as Array<{ optionId?: string; kind?: string }> : [];
		const chosen = (allowed ? ["allow_once"] : ["reject_once"])
			.map(kind => options.find(option => option?.kind === kind && typeof option.optionId === "string")).find(Boolean);
		const selected = !!chosen?.optionId && this.write({ jsonrpc: "2.0", id, result: { outcome: { outcome: "selected", optionId: chosen.optionId } } }, undefined, isCurrent);
		// An expired decision can only cancel. A closed writer needs no reply.
		if (!selected && !this.write({ jsonrpc: "2.0", id, result: { outcome: { outcome: "cancelled" } } })) return;
		if (this.permissionDiagnostics) {
			this.permissionDiagnostics.callbacks++;
			this.permissionDiagnostics[allowed ? "allowed" : "rejected"]++;
			this.permissionDiagnostics[!selected ? "cancelled" : allowed ? "selectedAllow" : "selectedReject"]++;
		}
	}

	private handleClose(error: Error | null): void {
		if (this.closed) return;
		this.closed = true;
		if (this.permissionDiagnostics) agyDiagnostic("acp.permissions", this.permissionDiagnostics);
		this.rl.close();
		try { this.child.stdin.end(); } catch { /* already closed */ }
		this.signalProcess("SIGTERM");
		for (const entry of this.pending.values()) entry.reject(error ?? new Error("agy acp connection closed"));
		for (const listener of this.closeListeners) listener(error);
		this.closeListeners.clear();
		this.updateListeners.clear();
	}
}
