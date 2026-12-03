import type { AgentTool } from "@earendil-works/pi-agent-core";
import { invalidInputResult, toToolResult } from "../tool-execute.ts";
import { offerPracticeInputSchema, type OfferPracticeDetails } from "../../core/practice-offer.ts";
import type { PlanToolContext } from "./plan.ts";

/**
 * offer_practice: show the learner a card offering a separate practice
 * session. The call does not end the turn and creates nothing — the card's
 * button does, on a click. The result is a text line for the model plus the
 * card's data (`details`), with node titles resolved from the live plan.
 */
export function offerPracticeToolFor(ctx: Pick<PlanToolContext, "chatId" | "chatStore">): AgentTool<typeof offerPracticeInputSchema> {
	return {
		name: "offer_practice",
		label: "offer_practice",
		description:
			"Show the learner a card offering a separate practice session on what this lesson covered, with a Start practice button. " +
			"Clicking it creates a new practice session whose first message is your `message`, and opens it; otherwise nothing happens and this session continues. " +
			"`nodeIds` (required, at least one): plan node ids the practice covers — validated against this session's plan map. " +
			"`materials`: file paths of the course material the practice should draw from. " +
			"`message`: the practice session's opening message, written as the learner's request — topic, what was covered, material paths, the kind of problems wanted.",
		parameters: offerPracticeInputSchema,
		execute: async (_toolCallId, input) => {
			const nodes = ctx.chatStore.getChat(ctx.chatId)?.tree?.nodes ?? [];
			const problems: string[] = [];
			const resolved: { id: string; title: string }[] = [];
			for (const id of input.nodeIds) {
				const node = nodes.find((n) => n.id === id);
				if (node) {
					if (!resolved.some((r) => r.id === id)) resolved.push({ id, title: node.title });
					continue;
				}
				const known = nodes.map((n) => n.id);
				problems.push(
					`nodeId "${id}" matches no node in this session's plan map. ` +
					(known.length > 0
						? `Copy plan_init slugs exactly (${known.slice(0, 5).join(", ")}${known.length > 5 ? ", …" : ""}).`
						: "No plan map exists yet — call plan_init first."),
				);
			}
			const materials = [...new Set((input.materials ?? []).map((m) => m.trim()))];
			if (materials.some((m) => m.length === 0)) problems.push("materials must be non-empty file paths.");
			if (input.topic.trim().length === 0) problems.push("topic must not be empty.");
			if (input.message.trim().length === 0) problems.push("message must not be empty.");
			if (problems.length > 0) return invalidInputResult("offer_practice", problems);
			const details: OfferPracticeDetails = {
				ok: true,
				topic: input.topic.trim(),
				nodes: resolved,
				materials,
				message: input.message.trim(),
			};
			return toToolResult({
				text: "A practice card was shown to the learner with a Start practice button. Your turn continues; nothing happens unless he clicks it.",
				details,
			});
		},
	};
}
