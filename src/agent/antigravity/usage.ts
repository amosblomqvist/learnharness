import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable } from "node:stream";
import { externalCliEnv } from "../../core/auth-env.ts";
import type { AntigravityQuotaGroup } from "../../core/contracts/antigravity.ts";

const TIMEOUT_MS = 25_000;
const MAX_OUTPUT = 64 * 1024;
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

function label(value: unknown): string | undefined {
	if (typeof value !== "string") return;
	const text = value.trim();
	// Render display labels only: reject control characters, address-like
	// labels and URLs. Names are provided by the CLI, not an app whitelist.
	if (!text || text.length > 128 || /[@\p{C}]|https?:|:\/\//iu.test(text)) return;
	return text;
}
function resetTime(value: unknown): string | undefined {
	if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return;
	const local = new Date(value.slice(0, 19) + "Z");
	const time = Date.parse(value);
	if (Number.isFinite(local.getTime()) && local.toISOString().slice(0, 19) === value.slice(0, 19) &&
		Number.isFinite(time) && time > 0) return new Date(time).toISOString();
}

/** The usage subprocess returns the same JSON envelope as the CLI's direct
 * /usage command. Never return the envelope, free-form descriptions, IDs or
 * unknown metadata. Quota values omitted in agy >=1.5.28 stay unknown. */
export function parseAntigravityUsage(stdout: string): AntigravityQuotaGroup[] | null {
	let value: unknown;
	try { value = JSON.parse(stdout); } catch { return null; }
	if (!object(value) || value.status !== "SUCCESS" || value.num_turns !== 0 ||
		!object(value.command) || value.command.name !== "usage" ||
		!object(value.command.data) || !Array.isArray(value.command.data.groups)) return null;
	const groups: AntigravityQuotaGroup[] = [];
	for (const group of value.command.data.groups) {
		if (!object(group)) continue;
		const name = label(group.name);
		if (!name || (group.buckets != null && !Array.isArray(group.buckets))) continue;
		const buckets: AntigravityQuotaGroup["buckets"] = [];
		for (const bucket of group.buckets ?? []) {
			if (!object(bucket)) continue;
			const window = label(bucket.window);
			const name = label(bucket.name) ?? window;
			if (!name) continue;
			const { remaining_fraction: fraction, remaining_amount: amount } = bucket;
			const resetAt = resetTime(bucket.reset_time);
			buckets.push({
				name,
				...(window ? { window } : {}),
				...(typeof fraction === "number" && fraction >= 0 && fraction <= 1 ? { remainingFraction: fraction } : {}),
				...(typeof amount === "number" && Number.isSafeInteger(amount) && amount >= 0 ? { remainingAmount: amount } : {}),
				...(resetAt ? { resetAt } : {}),
			});
		}
		groups.push({ name, buckets });
	}
	return groups.length ? groups : null;
}

export type RunUsageCli = (binary: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => ChildProcessByStdio<null, Readable, Readable>;
const runUsageCli: RunUsageCli = (binary, args, options) => spawn(binary, args, {
	...options, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], shell: false,
});

type UsageReadResult = { state: "available"; groups: AntigravityQuotaGroup[] } | { state: "unavailable" } | { state: "timeout" };
const unavailable = { state: "unavailable" } as const;

/** A bounded official CLI call, including cold startup and its quota fetch.
 * Only child retirement can release the exclusive slot if stopping fails. */
export function readAntigravityUsage(binary: string, cwd: string, signal: AbortSignal, retired: () => void, run: RunUsageCli = runUsageCli, timeoutMs = TIMEOUT_MS): Promise<UsageReadResult> {
	return new Promise(resolve => {
		if (signal.aborted) { retired(); resolve(unavailable); return; }
		let child: ReturnType<RunUsageCli>;
		try {
			child = run(binary, ["usage", "--json"], { cwd, env: { ...externalCliEnv(), AGY_CLI_DISABLE_AUTO_UPDATE: "true" } });
		} catch { retired(); resolve(unavailable); return; }

		let done = false;
		let size = 0;
		const chunks: Buffer[] = [];
		const finish = (result: UsageReadResult) => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			signal.removeEventListener("abort", abort);
			chunks.length = 0;
			resolve(result);
		};
		const stop = (state: "unavailable" | "timeout") => {
			if (done) return;
			finish({ state });
			try { child.kill("SIGKILL"); } catch { /* do not release an unconfirmed process */ }
		};
		const abort = () => stop("unavailable");
		const timer = setTimeout(() => stop("timeout"), timeoutMs);
		const read = (collect: boolean) => (chunk: Buffer) => {
			if (done) return;
			size += chunk.byteLength;
			if (size > MAX_OUTPUT) abort();
			else if (collect) chunks.push(chunk);
		};
		child.stdout.on("data", read(true));
		child.stderr.on("data", read(false));
		child.stdout.on("error", abort);
		child.stderr.on("error", abort);
		child.once("error", () => {
			if (child.pid === undefined) { retired(); finish(unavailable); }
			else abort();
		});
		child.once("close", code => {
			retired();
			if (done) return;
			if (code !== 0 || signal.aborted) { finish(unavailable); return; }
			try {
				const groups = parseAntigravityUsage(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
				finish(groups ? { state: "available", groups } : unavailable);
			} catch { finish(unavailable); }
		});
		signal.addEventListener("abort", abort, { once: true });
		if (signal.aborted) abort();
	});
}
