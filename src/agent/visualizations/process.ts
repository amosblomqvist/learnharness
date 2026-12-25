import { spawn } from "node:child_process";

/** Bounded owned process group. A working directory is not an OS sandbox. */
export async function runVisualProcess(binary: string, args: string[], cwd: string, signal?: AbortSignal, timeout = 120_000): Promise<string> {
	signal?.throwIfAborted();
	return new Promise((resolve, reject) => {
		const env = Object.fromEntries(["PATH", "SystemRoot", "WINDIR", "TEMP", "TMP", "LANG"].flatMap(key => process.env[key] ? [[key, process.env[key]!]] : []));
		const child = spawn(binary, args, { cwd, env: { ...env, NODE_ENV: process.env.NODE_ENV, MPLBACKEND: "Agg", MPLCONFIGDIR: cwd, XDG_CACHE_HOME: cwd, PYTHONUNBUFFERED: "1" }, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32", windowsHide: true });
		let output = "", failure: Error | undefined, escalation: ReturnType<typeof setTimeout> | undefined;
		const kill = (kind: NodeJS.Signals) => { try { if (process.platform !== "win32" && child.pid) process.kill(-child.pid, kind); else child.kill(kind); } catch { child.kill(kind); } };
		const stop = (error: Error) => { if (failure) return; failure = error; kill("SIGTERM"); escalation = setTimeout(() => kill("SIGKILL"), 1000); };
		const abort = () => stop(new Error("Visualization cancelled"));
		const timer = setTimeout(() => stop(new Error("Visualization renderer timed out")), timeout);
		signal?.addEventListener("abort", abort, { once: true });
		if (signal?.aborted) abort();
		const collect = (chunk: Buffer) => { output += chunk.toString(); if (output.length > 64_000) { output = output.slice(-64_000); stop(new Error("Visualization renderer exceeded its log limit")); } };
		child.stdout.on("data", collect); child.stderr.on("data", collect);
		child.on("error", error => { failure = error; });
		child.on("close", code => {
			if (failure && process.platform !== "win32") kill("SIGKILL");
			clearTimeout(timer); if (escalation) clearTimeout(escalation); signal?.removeEventListener("abort", abort);
			if (failure) reject(failure); else if (code !== 0) reject(new Error(`Renderer exited ${code}: ${output.slice(-6000)}`)); else resolve(output);
		});
	});
}
