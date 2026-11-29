import { Type } from "typebox";
import type { Usage } from "@earendil-works/pi-ai";
import type { PiEngine } from "../models.ts";
import { runSubmitAgent } from "./submit-agent.ts";

/** Files claims under academic fields (Just Learn Things, plan 4): the
 *  backfill for claims extracted before field tagging, and for claims
 *  whose field was removed from the list. One submit call per batch; the
 *  list sits in the system prompt so repeated batches share a cacheable
 *  prefix. */

export const FIELD_RULE =
	"THE FIELD LIST below is a fixed vocabulary of academic fields, numbered. For each idea, give the " +
	"number of the DEEPEST entry it belongs to. When a topic appears in more than one place, choose its " +
	"single best home. Never invent a field; choose only numbers from the list.";

export function classifierInstructions(fieldList: string): string {
	return `You file ideas from a learner's knowledge graph under academic fields.\n\n${FIELD_RULE}\n\nSubmit with one submit_fields call that covers every idea.\n\nTHE FIELD LIST\n${fieldList}`;
}

const schema = Type.Object({
	tags: Type.Array(Type.Object({
		id: Type.String({ description: "The idea's id, verbatim." }),
		field: Type.String({ description: "The number of the deepest fitting entry in THE FIELD LIST." }),
	}), { description: "One entry per idea." }),
});

export type ClaimToClassify = { id: string; name: string; statement: string };

export async function classifyClaims(opts: {
	claims: readonly ClaimToClassify[];
	fieldList: string;
	engine?: PiEngine;
	signal?: AbortSignal;
	onStep?: (usage: Usage, model: string) => void;
}): Promise<Record<string, string>> {
	const ids = new Set(opts.claims.map((c) => c.id));
	const submitted = await runSubmitAgent<{ tags: { id: string; field: string }[] }>({
		role: "extractor",
		toolName: "submit_fields",
		toolDescription: "Submit the field number for every idea.",
		parameters: schema,
		fill: (raw) => raw,
		validate: (value) => {
			const missing = [...ids].filter((id) => !value.tags.some((t) => t.id === id));
			return missing.length > 0 ? `tags: missing ${missing.slice(0, 5).join(", ")}${missing.length > 5 ? ` and ${missing.length - 5} more` : ""} — give a field for every idea.` : null;
		},
		systemPrompt: classifierInstructions(opts.fieldList),
		prompt: opts.claims.map((c) => `${c.id}: ${c.name} — ${c.statement}`).join("\n"),
		engine: opts.engine,
		signal: opts.signal,
		onStep: (usage, model) => opts.onStep?.(usage, model),
		neverSubmitted: "the field classifier never submitted",
	});
	const out: Record<string, string> = {};
	for (const t of submitted.tags) if (ids.has(t.id)) out[t.id] = t.field;
	return out;
}
