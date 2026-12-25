import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reserveAntigravityUsage } from "../agent/antigravity/activity.ts";
import { readAntigravityUsage, type RunUsageCli } from "../agent/antigravity/usage.ts";
import type { AntigravityUsageResult } from "../core/contracts/antigravity.ts";
import { antigravityEnabled, verifiedAntigravityInstallation } from "./antigravity-config.ts";
import { subscriptionRequestOrigin } from "./desktop-access.ts";

const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" };
const result = (body: AntigravityUsageResult, status = 200) => Response.json(body, { status, headers });

// Next supplies a stream even for an empty POST. Bound the read before
// reserving the CLI, including streams that never end or only send empty chunks.
async function hasNoBodyBytes(body: ReadableStream<Uint8Array>, signal: AbortSignal): Promise<boolean> {
	if (signal.aborted || body.locked) return false;
	const reader = body.getReader();
	let stopped = false;
	const stop = () => {
		stopped = true;
		void reader.cancel().catch(() => {}); // A stalled transport must not delay rejection.
	};
	const timer = setTimeout(stop, 1_000);
	signal.addEventListener("abort", stop, { once: true });
	try {
		for (let i = 0; i < 16; i++) {
			const { done, value } = await reader.read();
			if (done) return !stopped;
			if (value.byteLength) break;
		}
		stop();
		return false;
	} catch { return false; }
	finally {
		clearTimeout(timer);
		signal.removeEventListener("abort", stop);
		reader.releaseLock();
	}
}

export async function antigravityUsageResponse(request: Request, {
	enabled = antigravityEnabled,
	installationForUsage = verifiedAntigravityInstallation,
	run,
}: { enabled?: () => boolean; installationForUsage?: typeof verifiedAntigravityInstallation; run?: RunUsageCli } = {}): Promise<Response> {
	const origin = subscriptionRequestOrigin(request);
	if (request.method !== "POST" || !origin || request.headers.get("origin") !== origin ||
		request.headers.get("x-learnharness-antigravity") !== "1" || request.headers.get("sec-fetch-site") === "cross-site") {
		return result({ state: "unavailable" }, 403);
	}
	const contentLength = request.headers.get("content-length");
	const transferEncoding = request.headers.get("transfer-encoding");
	if ((contentLength !== null && (!/^0+$/.test(contentLength) || transferEncoding !== null)) ||
		(transferEncoding !== null && transferEncoding.toLowerCase() !== "chunked") ||
		(request.body !== null && !await hasNoBodyBytes(request.body, request.signal))) {
		return result({ state: "unavailable" }, 400);
	}
	if (!enabled()) return result({ state: "unavailable" }, 403);
	const installation = installationForUsage();
	if (!installation || request.signal.aborted) return result({ state: "unavailable" });
	const usage = reserveAntigravityUsage();
	if (!usage) return result({ state: "busy" }, 409);
	const signal = AbortSignal.any([request.signal, usage.signal]);
	const blocked = () => request.signal.aborted || !enabled() || installationForUsage() !== installation;

	let cwd: string;
	try { cwd = await mkdtemp(join(tmpdir(), "lh-agy-usage-")); }
	catch { usage.release(); return result({ state: "unavailable" }); }
	let cleaned = false;
	const retire = () => {
		if (cleaned) return;
		cleaned = true;
		usage.release();
		void rm(cwd, { recursive: true, force: true }).catch(() => {});
	};
	const invalid = blocked();
	if (invalid || usage.signal.aborted) {
		retire();
		return invalid ? result({ state: "unavailable" }) : result({ state: "busy" }, 409);
	}
	const outcome = await readAntigravityUsage(installation.binary, cwd, signal, retire, run);
	if (blocked()) return result({ state: "unavailable" });
	if (usage.signal.aborted) return result({ state: "busy" }, 409);
	return result({ ...outcome, checkedAt: new Date().toISOString() });
}
