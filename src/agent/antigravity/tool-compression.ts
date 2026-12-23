import type { AgentTool } from "@earendil-works/pi-agent-core";
import { QUESTION_TOOLS } from "../../core/pending.ts";

const QUESTION_TOOL_NAMES = new Set<string>(QUESTION_TOOLS);

/** Conservative serialized byte ceiling for eager MCP tool definitions on
 *  Antigravity CLI (`agy`). Observed on `agy` 1.6.1: ~20.6 KB registers all
 *  tools, while ~23.6 KB causes `agy` to silently drop the largest tools
 *  (starting with `quiz`). Stay comfortably under 21 KB when compressing. */
export const ANTIGRAVITY_MCP_COMPRESSION_LIMIT_BYTES = 20_500;

export interface AntigravityToolCompressionResult<T extends AgentTool<any, any> = AgentTool<any, any>> {
	tools: readonly T[];
	systemPromptAddendum: string | null;
	compressed: boolean;
	originalBytes: number;
	finalBytes: number;
	compressedToolNames: readonly string[];
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Measure one tool's exact serialized wire size as sent by `mcp-server.ts`. */
export function serializedMcpToolBytes(
	tool: Pick<AgentTool<any, any>, "name" | "description" | "parameters" | "outputSchema">,
): number {
	const wire = {
		name: tool.name,
		description: tool.description,
		inputSchema: tool.parameters,
		...(isObject(tool.outputSchema) && tool.outputSchema.type === "object"
			? { outputSchema: tool.outputSchema }
			: {}),
	};
	return Buffer.byteLength(JSON.stringify(wire), "utf8");
}

/** Extract a concise summary preserving the first sentence/paragraph up to maxChars. */
function summarizeText(text: string, maxChars: number): string {
	const trimmed = text.trim();
	if (trimmed.length <= maxChars) return trimmed;
	const firstPara = trimmed.split(/\n\s*\n/)[0]!.replace(/\s+/g, " ").trim();
	if (firstPara.length <= maxChars) return firstPara;
	const sentenceMatch = firstPara.match(/^(.{24,}?[.!?])(?:\s|$)/);
	if (sentenceMatch && sentenceMatch[1]!.length <= maxChars) return sentenceMatch[1]!;
	const cut = firstPara.slice(0, Math.max(16, maxChars - 1));
	const lastSpace = cut.lastIndexOf(" ");
	return `${(lastSpace > maxChars * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

/** Recursively clone a JSON schema while compacting verbose `description` strings
 *  and collecting any moved guidance lines for the system prompt addendum. */
function compactSchemaDescriptions(
	node: unknown,
	maxPropChars: number,
	dropPropDescriptions: boolean,
	moved: string[],
	pathPrefix = "",
): unknown {
	if (Array.isArray(node)) {
		return node.map((item, idx) => compactSchemaDescriptions(item, maxPropChars, dropPropDescriptions, moved, `${pathPrefix}[${idx}]`));
	}
	if (!isObject(node)) return node;

	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(node)) {
		if (key === "description" && typeof value === "string" && pathPrefix) {
			if (dropPropDescriptions) {
				if (value.trim()) moved.push(`- \`${pathPrefix}\`: ${value.trim()}`);
				continue;
			}
			if (value.length > maxPropChars) {
				moved.push(`- \`${pathPrefix}\`: ${value.trim()}`);
				out[key] = summarizeText(value, maxPropChars);
				continue;
			}
		}
		if (key === "properties" && isObject(value)) {
			const props: Record<string, unknown> = {};
			for (const [propName, propSchema] of Object.entries(value)) {
				const childPath = pathPrefix ? `${pathPrefix}.${propName}` : propName;
				props[propName] = compactSchemaDescriptions(propSchema, maxPropChars, dropPropDescriptions, moved, childPath);
			}
			out[key] = props;
			continue;
		}
		out[key] = compactSchemaDescriptions(value, maxPropChars, dropPropDescriptions, moved, pathPrefix);
	}
	return out;
}

function compactSingleTool<T extends AgentTool<any, any>>(
	tool: T,
	opts: { maxToolDescChars: number; maxPropDescChars: number; dropPropDescriptions: boolean },
): { tool: T; addendumSection: string | null; changed: boolean } {
	const movedNotes: string[] = [];
	let nextDescription = tool.description;
	let changed = false;

	if (typeof tool.description === "string" && tool.description.length > opts.maxToolDescChars) {
		movedNotes.push(tool.description.trim());
		nextDescription = `${summarizeText(tool.description, opts.maxToolDescChars)} (See system prompt tool reference for full details.)`;
		changed = true;
	}

	const propNotes: string[] = [];
	const nextParameters = compactSchemaDescriptions(
		tool.parameters,
		opts.maxPropDescChars,
		opts.dropPropDescriptions,
		propNotes,
	);
	if (propNotes.length > 0) {
		changed = true;
		movedNotes.push(...propNotes);
	}

	if (!changed) return { tool, addendumSection: null, changed: false };
	const nextTool = {
		...tool,
		description: nextDescription,
		parameters: nextParameters,
	} as T;
	const addendumSection = `### \`${tool.name}\`\n${movedNotes.join("\n")}`;
	return { tool: nextTool, addendumSection, changed: true };
}

/**
 * Automatically compress/summarize verbose MCP tool descriptions when the
 * serialized `tools/list` payload exceeds Antigravity CLI's eager MCP tool
 * budget, moving full guidance into a `systemPrompt` addendum so no tool
 * (such as `quiz`) is silently dropped by `agy`.
 *
 * No-op when total bytes are already within `limitBytes`. Never alters tool
 * names, required fields, types, or schema structure — only `description` text.
 */
export function compressAntigravityMcpTools<T extends AgentTool<any, any>>(
	tools: readonly T[],
	limitBytes = ANTIGRAVITY_MCP_COMPRESSION_LIMIT_BYTES,
): AntigravityToolCompressionResult<T> {
	const sizes = tools.map(serializedMcpToolBytes);
	const originalBytes = sizes.reduce((sum, n) => sum + n, 0);
	if (originalBytes <= limitBytes || tools.length === 0) {
		return {
			tools,
			systemPromptAddendum: null,
			compressed: false,
			originalBytes,
			finalBytes: originalBytes,
			compressedToolNames: [],
		};
	}

	const working = [...tools];
	const currentSizes = [...sizes];
	let totalBytes = originalBytes;
	const sectionsByName = new Map<string, string>();

	// Compress non-question tools first (largest-first) so interactive question
	// schemas (such as `quiz` and `ask_user_question`) stay completely intact
	// whenever possible. Only touch question tools as a last resort if
	// compressing every other tool still leaves the payload over `limitBytes`.
	const orderLargestFirst = (onlyQuestionTools: boolean) =>
		working
			.map((_, idx) => idx)
			.filter(idx => QUESTION_TOOL_NAMES.has(working[idx]!.name) === onlyQuestionTools)
			.sort((a, b) => currentSizes[b]! - currentSizes[a]! || working[a]!.name.localeCompare(working[b]!.name));

	const passes = [
		{ maxToolDescChars: 220, maxPropDescChars: 140, dropPropDescriptions: false },
		{ maxToolDescChars: 96, maxPropDescChars: 0, dropPropDescriptions: true },
	] as const;

	for (const onlyQuestionTools of [false, true]) {
		if (totalBytes <= limitBytes) break;
		for (const pass of passes) {
			if (totalBytes <= limitBytes) break;
			for (const idx of orderLargestFirst(onlyQuestionTools)) {
				if (totalBytes <= limitBytes) break;
				// Always compact from the original tool so the addendum retains full untruncated prose.
				const { tool: compacted, addendumSection, changed } = compactSingleTool(tools[idx]!, pass);
				if (!changed) continue;
				const nextBytes = serializedMcpToolBytes(compacted);
				if (nextBytes >= currentSizes[idx]!) continue;
				working[idx] = compacted;
				totalBytes -= currentSizes[idx]! - nextBytes;
				currentSizes[idx] = nextBytes;
				if (addendumSection) sectionsByName.set(compacted.name, addendumSection);
			}
		}
	}

	if (sectionsByName.size === 0) {
		return {
			tools,
			systemPromptAddendum: null,
			compressed: false,
			originalBytes,
			finalBytes: originalBytes,
			compressedToolNames: [],
		};
	}

	const compressedToolNames = [...sectionsByName.keys()];
	const systemPromptAddendum = [
		"## MCP Tool Reference (moved from tool schemas to fit Antigravity tool budget)",
		"The following tools have abbreviated MCP schema descriptions; follow their complete rules and examples here:",
		...compressedToolNames.map(name => sectionsByName.get(name)!),
	].join("\n\n");

	return {
		tools: working,
		systemPromptAddendum,
		compressed: true,
		originalBytes,
		finalBytes: totalBytes,
		compressedToolNames,
	};
}
