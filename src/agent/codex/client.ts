import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { homedir } from "node:os";
import { externalCliEnv } from "../../core/auth-env.ts";
import { localCliOptions } from "../local-cli-options.ts";

export function codexBinary(): string | null {
	const explicit = localCliOptions("codex-cli").executable;
	const names = process.platform === "win32" ? ["codex.exe"] : ["codex"];
	const dirs = [...(process.env.PATH ?? "").split(delimiter), join(homedir(), ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"];
	for (const candidate of explicit ? [explicit] : dirs.flatMap(dir => names.map(name => resolve(dir, name)))) {
		try { accessSync(candidate, constants.X_OK); if (statSync(candidate).isFile()) return candidate; } catch { /* next candidate */ }
	}
	return null;
}

export type RpcMessage = { id?: number | string; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { code?: number; message?: string } };
export type CodexRunner = (binary: string, args: string[], cwd: string) => ChildProcessWithoutNullStreams;
const run: CodexRunner = (binary, args, cwd) => spawn(binary, args, { cwd, env: externalCliEnv(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true, detached: process.platform !== "win32" });

/** One private stdio connection. Never attach to the user's existing daemon. */
export class CodexClient {
	private serial = 0;
	private buffer = "";
	private closed = false;
	private pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
	private child: ChildProcessWithoutNullStreams;
	private exit: Promise<void>;
	onMessage?: (message: RpcMessage) => void;
	onError?: (error: Error) => void;
	constructor(binary: string, cwd: string, runner: CodexRunner = run) {
		this.child = runner(binary, ["app-server", "--listen", "stdio://"], cwd);
		this.exit = new Promise(resolveExit => this.child.once("close", () => { this.fail(new Error("Codex process closed")); resolveExit(); }));
		this.child.on("error", error => this.fail(error));
		this.child.stdin.on("error", error => this.fail(error));
		this.child.stderr.resume();
		this.child.stdout.setEncoding("utf8");
		this.child.stdout.on("data", (chunk: string) => {
			this.buffer += chunk;
			if (this.buffer.length > 16 * 1024 * 1024) { this.fail(new Error("Codex response exceeded the protocol limit")); return; }
			let end: number;
			while ((end = this.buffer.indexOf("\n")) >= 0) {
				const line = this.buffer.slice(0, end); this.buffer = this.buffer.slice(end + 1);
				if (!line.trim()) continue;
				try {
					const message = JSON.parse(line) as RpcMessage;
					if (!message || typeof message !== "object") throw new Error("Invalid Codex message");
					const pending = typeof message.id === "number" && !message.method ? this.pending.get(message.id) : undefined;
					if (pending) {
						this.pending.delete(message.id as number); clearTimeout(pending.timer);
						if (message.error) pending.reject(new Error(message.error.message ?? "Codex rejected the request"));
						else pending.resolve(message.result);
					} else this.onMessage?.(message);
				} catch (error) { this.fail(error instanceof Error ? error : new Error("Invalid Codex response")); }
			}
		});
	}
	private fail(error: Error): void {
		for (const entry of this.pending.values()) { clearTimeout(entry.timer); entry.reject(error); }
		this.pending.clear();
		if (!this.closed) this.onError?.(error);
	}
	send(message: RpcMessage): void {
		if (this.closed) throw new Error("Codex connection is closed");
		this.child.stdin.write(JSON.stringify(message) + "\n");
	}
	request<T>(method: string, params: Record<string, unknown>, timeoutMs = 30_000): Promise<T> {
		return new Promise((resolveRequest, reject) => {
			const id = ++this.serial;
			const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`Codex ${method} timed out`)); }, timeoutMs);
			this.pending.set(id, { resolve: value => resolveRequest(value as T), reject, timer });
			try { this.send({ id, method, params }); } catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
		});
	}
	async initialize(): Promise<void> {
		await this.request("initialize", { clientInfo: { name: "learnharness", version: "0.8.0" }, capabilities: { experimentalApi: true } });
		this.send({ method: "initialized", params: {} });
	}
	async close(): Promise<void> {
		if (this.closed) return this.exit;
		this.closed = true;
		this.fail(new Error("Codex connection closed"));
		const kill = (signal: NodeJS.Signals) => {
			try { if (process.platform !== "win32" && this.child.pid) process.kill(-this.child.pid, signal); else this.child.kill(signal); } catch { this.child.kill(signal); }
		};
		kill("SIGTERM");
		const timer = setTimeout(() => kill("SIGKILL"), 2_000);
		await this.exit;
		clearTimeout(timer);
	}
}
