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
	const release = reserveAntigravityUsage();
	if (!release) return result({ state: "busy" }, 409);

	let cwd: string;
	try { cwd = await mkdtemp(join(tmpdir(), "lh-agy-usage-")); }
	catch { release(); return result({ state: "unavailable" }); }
	let cleaned = false;
	const retire = () => {
		if (cleaned) return;
		cleaned = true;
		release();
		void rm(cwd, { recursive: true, force: true }).catch(() => {});
	};
	if (request.signal.aborted || !enabled() || binaryForUsage() !== binary) {
		retire();
		return result({ state: "unavailable" });
	}
	const groups = await readAntigravityUsage(binary, cwd, request.signal, retire, run, timeoutMs);
	if (request.signal.aborted || !enabled() || binaryForUsage() !== binary) return result({ state: "unavailable" });
	const checkedAt = new Date().toISOString();
	return result(groups ? { state: "available", checkedAt, groups } : { state: "unavailable", checkedAt });
}
