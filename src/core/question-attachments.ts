import { Type, type Static } from "typebox";

/**
 * Question attachments (owner design 2026-12-02): figures and given
 * material that sit BESIDE a question — in the dock band's left or right
 * flank while it is asked, above the card's text once answered.
 *
 * Four item kinds, stacked in authoring order on one side:
 *  - text:   markdown + LaTeX, rendered client-side from the call args;
 *  - image:  a learner image file, snapshotted onto the session at call time;
 *  - pdf:    a learner PDF page, snapshotted at call time; with `figure`
 *            a crop-only sub-model then cuts that figure out in the
 *            background (the whole page stays on failure);
 *  - visual: an earlier `visual` job's figure, read from the jobs feed.
 *
 * The call args stay the source of truth for WHAT was attached; the
 * session's `questionAttachments[toolCallId]` holds only what the server
 * resolved for image/pdf items (snapshots and crop state).
 */

const caption = Type.Optional(Type.String({ description: "One short line shown under the item." }));

export const questionAttachmentSchema = Type.Union([
	Type.Object({
		text: Type.String({ minLength: 1, description: "Markdown + LaTeX block: given data, a table, conditions, or a diagram code block." }),
	}),
	Type.Object({
		image: Type.String({ minLength: 1, description: "Path to one of the learner's image files." }),
		caption,
	}),
	Type.Object({
		pdf: Type.Object({
			path: Type.String({ minLength: 1, description: "Path to the learner's PDF." }),
			page: Type.Integer({ minimum: 1, description: "1-based page number." }),
		}),
		figure: Type.Optional(
			Type.String({
				description:
					"Which figure on the page to show (e.g. \"Fig. 3(b), the two-stage amplifier\"). Set = the page is cropped to it in the " +
					"background (the whole page shows until then, and stays if the figure is not found). Omit = the whole page.",
			}),
		),
		caption,
	}),
	Type.Object({
		visual: Type.String({ minLength: 1, description: "The job id of an earlier `visual` call (from its \"Dispatched (job …)\" result)." }),
		caption,
	}),
]);

export type QuestionAttachment = Static<typeof questionAttachmentSchema>;
export type QuestionAttachmentSide = "left" | "right";

/** The two fields every built-in question tool carries (spread into each schema). */
export const questionAttachmentFields = {
	attachments: Type.Optional(
		Type.Array(questionAttachmentSchema, {
			minItems: 1,
			description:
				"Optional material shown beside the question, stacked in this order: { text } (markdown/LaTeX, including diagram code blocks), { image } (learner image path), " +
				"{ pdf: { path, page }, figure? } (a learner PDF page, optionally cropped to one figure), or { visual } (an earlier visual's job id). " +
				"Each image/pdf/visual item may carry a short `caption`.",
		}),
	),
	attachmentSide: Type.Optional(
		Type.Union([Type.Literal("left"), Type.Literal("right")], {
			description: 'Which side of the question the attachments sit on. Default "left".',
		}),
	),
};

/** The server's resolution of one image/pdf item (index = its position in `attachments`). */
export interface ResolvedQuestionAttachment {
	index: number;
	/** The session image snapshot to show (the whole page while a crop runs or after it failed). */
	snapshotId: string;
	width: number;
	height: number;
	/** pdf with `figure` only: the background crop's state. */
	crop?: "running" | "done" | "failed";
}

/** toolCallId → resolved items. Stored on the session record. */
export type QuestionAttachmentRecords = Record<string, ResolvedQuestionAttachment[]>;

/** Narrow raw call args to the attachment pair. Anything malformed reads as none. */
export function readQuestionAttachments(input: unknown): { attachments: QuestionAttachment[]; side: QuestionAttachmentSide } {
	const raw = (input as { attachments?: unknown; attachmentSide?: unknown } | null | undefined) ?? {};
	const list = Array.isArray(raw.attachments) ? raw.attachments.filter(isAttachment) : [];
	return { attachments: list, side: raw.attachmentSide === "right" ? "right" : "left" };
}

function isAttachment(value: unknown): value is QuestionAttachment {
	if (!value || typeof value !== "object") return false;
	const v = value as Record<string, unknown>;
	if (typeof v.text === "string") return v.text.trim().length > 0;
	if (typeof v.image === "string") return v.image.length > 0;
	if (typeof v.visual === "string") return v.visual.length > 0;
	const pdf = v.pdf as { path?: unknown; page?: unknown } | undefined;
	return !!pdf && typeof pdf.path === "string" && typeof pdf.page === "number";
}
