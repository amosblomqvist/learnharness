import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { invalidInputResult } from "../tool-execute.ts";
import type { DemoResult, JobRecord } from "../../core/contracts/jobs.ts";
import type { JobStore } from "../../core/ports.ts";
import { isPinnableResult, PIN_VISUAL_TOOL, UNPIN_VISUAL_TOOL, type PinVisualDetails, type UnpinVisualDetails } from "../../core/pinned-visual.ts";

/**
 * pin_visual: effect-free on the server — the result's details name the job
 * and the chat page derives the pinned card from the record
 * (core/pinned-visual.ts). An unknown target is an error result to retry on.
 */

export const PIN_VISUAL_DESCRIPTION =
	"Pin an earlier demo or diagram beside the chat so the learner can use it while reading on. " +
	"Pass its job id (from the dispatch result) or its exact title. " +
	"Pinning replaces any demo or diagram already pinned. It has no other effect and does not end your turn.";

export const UNPIN_VISUAL_DESCRIPTION =
	"Unpin any tutor-pinned demo or diagram beside the chat when you move on from it. " +
	"Tutor pins also auto-unpin on later turns when you don't re-pin; call this to clear the panel immediately. " +
	"It has no other effect and does not end your turn.";

const pinVisualInput = Type.Object({
	visual: Type.String({ description: "The demo's or diagram's job id (job_…), or a demo's exact title." }),
});

const unpinVisualInput = Type.Object({});

export interface PinVisualToolContext {
	chatId: string;
	jobStore: JobStore;
}

function titleOf(job: JobRecord): string | undefined {
	const fromResult = (job.result as DemoResult | undefined)?.title;
	if (typeof fromResult === "string") return fromResult;
	const fromInput = (job.input as { title?: unknown } | undefined)?.title;
	return typeof fromInput === "string" ? fromInput : undefined;
}

function label(job: JobRecord): string {
	const title = titleOf(job);
	return job.kind === "demo" ? `${job.id} (demo "${title ?? "untitled"}")` : `${job.id} (diagram)`;
}

/** The pinnable job `visual` names among the chat's jobs (newest first, so
 *  a repeated title picks the latest), or the error the model reads. */
export function resolvePinTarget(jobs: readonly JobRecord[], visual: string): { job: JobRecord } | { error: string } {
	const key = visual.trim();
	const candidates = jobs.filter((j): j is JobRecord & { kind: "demo" | "visual" } => j.kind === "demo" || j.kind === "visual");
	const job = candidates.find((j) => j.id === key) ?? candidates.find((j) => j.kind === "demo" && titleOf(j) === key);
	const ready = candidates.filter((j) => isPinnableResult(j.kind, j.result));
	const list = ready.length > 0
		? `Pinnable now: ${ready.slice(0, 8).map(label).join(", ")}${ready.length > 8 ? ", …" : ""}.`
		: "No demo or diagram has been delivered in this lesson yet.";
	if (!job) return { error: `No demo or diagram in this lesson matches "${key}". Pass a job id from a dispatch result or a demo's exact title. ${list}` };
	if (!isPinnableResult(job.kind, job.result)) {
		return { error: job.result === undefined
			? `${label(job)} has not been delivered yet; pin it after it arrives. ${list}`
			: `${label(job)} failed, so there is nothing to pin. ${list}` };
	}
	return { job };
}

export function pinVisualTool(ctx: PinVisualToolContext): AgentTool<typeof pinVisualInput> {
	return {
		name: PIN_VISUAL_TOOL,
		label: PIN_VISUAL_TOOL,
		description: PIN_VISUAL_DESCRIPTION,
		parameters: pinVisualInput,
		// Instant and local (a job-store read), so no abort guard.
		execute: async (_toolCallId, input) => {
			const found = resolvePinTarget(ctx.jobStore.listJobs(ctx.chatId), input.visual);
			if ("error" in found) return invalidInputResult(PIN_VISUAL_TOOL, [found.error]);
			const details: PinVisualDetails = { ok: true, jobId: found.job.id };
			return { content: [{ type: "text", text: JSON.stringify({ ok: true, pinned: found.job.id }) }], details };
		},
	};
}

export function unpinVisualTool(): AgentTool<typeof unpinVisualInput> {
	return {
		name: UNPIN_VISUAL_TOOL,
		label: UNPIN_VISUAL_TOOL,
		description: UNPIN_VISUAL_DESCRIPTION,
		parameters: unpinVisualInput,
		execute: async () => {
			const details: UnpinVisualDetails = { ok: true, unpinned: true };
			return { content: [{ type: "text", text: JSON.stringify({ ok: true, unpinned: true }) }], details };
		},
	};
}
