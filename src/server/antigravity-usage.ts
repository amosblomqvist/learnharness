import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reserveAntigravityUsage } from "../agent/antigravity/activity.ts";
import { readAntigravityUsage, type RunUsageCli } from "../agent/antigravity/usage.ts";
import type { AntigravityUsageResult } from "../core/contracts/antigravity.ts";
import { antigravityEnabled, antigravityUsageBinary } from "./antigravity-config.ts";
import { subscriptionRequestOrigin } from "./desktop-access.ts";

const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" };
const result = (body: AntigravityUsageResult, status = 200) => Response.json(body, { status, headers });

export async function antigravityUsageResponse(request: Request, {
	enabled = antigravityEnabled,
	binaryForUsage = antigravityUsageBinary,
	run,
	timeoutMs,
}: { enabled?: () => boolean; binaryForUsage?: () => string | null; run?: RunUsageCli; timeoutMs?: number } = {}): Promise<Response> {
	const origin = subscriptionRequestOrigin(request);
	if (request.method !== "POST" || !origin || request.headers.get("origin") !== origin ||
		request.headers.get("x-learnharness-antigravity") !== "1" || request.headers.get("sec-fetch-site") === "cross-site") {
		return result({ state: "unavailable" }, 403);
	}
	if (request.body !== null) return result({ state: "unavailable" }, 400);
	if (!enabled()) return result({ state: "unavailable" }, 403);
	const binary = binaryForUsage();
	if (!binary || request.signal.aborted) return result({ state: "unavailable" });
	const usage = reserveAntigravityUsage();
	if (!usage) return result({ state: "busy" }, 409);
	const signal = AbortSignal.any([request.signal, usage.signal]);
	const blocked = () => request.signal.aborted || !enabled() || binaryForUsage() !== binary;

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
	const outcome = await readAntigravityUsage(binary, cwd, signal, retire, run, timeoutMs);
	if (blocked()) return result({ state: "unavailable" });
	if (usage.signal.aborted) return result({ state: "busy" }, 409);
	return result({ ...outcome, checkedAt: new Date().toISOString() });
}
