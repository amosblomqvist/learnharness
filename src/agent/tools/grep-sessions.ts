import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";
import type { SessionMemory } from "../../core/session-evidence.ts";
import { serverExecute } from "../tool-execute.ts";

export const GREP_SESSIONS_TOOL = "grep_sessions";

const parameters = Type.Object({
	pattern: Type.String({ minLength: 1, maxLength: 2048, description: "JavaScript regex, or literal text with literal: true. At most 2 KiB UTF-8." }),
	literal: Type.Optional(Type.Boolean({ description: "Match the pattern as plain text (default false)." })),
	ignoreCase: Type.Optional(Type.Boolean({ description: "Match without case sensitivity (default false)." })),
	session_id: Type.Optional(Type.String({ minLength: 1, description: "Restrict to this exact saved session ID." })),
	folder: Type.Optional(Type.String({ minLength: 1, description: "Restrict to sessions in this folder: exact folder_id or case-insensitive slash-separated folder_path prefix (e.g. \"Biophysics\" matches \"Biophysics\" and \"Biophysics/Acoustics\", not \"Biophysics II\")." })),
	limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, description: "Maximum hits (default 20)." })),
	context: Type.Optional(Type.Integer({ minimum: 0, maximum: 2, description: "Adjacent evidence rows to show on either side (default 0); side context stays in its own thread." })),
}, { additionalProperties: false });

const description = `Find where text appears in saved teaching or practice evidence. One session can have many main events and multiple independent side threads. Compaction does not remove original saved evidence. This searches the same evidence as \`query_sessions\`, not the graph or raw files. Titles and folder paths label hits; they are not searched.

Match fields independently (including multiline text): \`events.text\`, \`context\`, \`other_text\`, \`thinking\`, \`reading_thinking\`, \`reveal_text\`, the decoded labels in \`options_json\` and \`choices_json\`, and \`side_messages.text\`. It returns at most the first match per field per row, in deterministic scan order (sessions in the active session's root folder are scanned first when neither \`session_id\` nor \`folder\` is specified, then remaining sessions, in session-ID and saved-source order), not relevance or recency order.

Use \`folder\` to restrict the search to an exact \`folder_id\` or a case-insensitive slash-separated \`folder_path\` prefix (matching at segment boundaries; combines with \`session_id\` as an intersection).

A hit names its \`table\`, \`session_id\`, \`message_index\` and matched \`field\`, plus \`part_index\` for main events or \`thread_id\` for side messages, along with \`title\` and (when filed) \`folder_path\`. Plain fields give a one-based character \`offset\` for SQLite \`substr\` (if \`byte_offset\` is present, an embedded NUL requires slicing \`CAST(field AS BLOB)\` instead). An option or choice hit gives the first matching label's zero-based \`entry_index\` into the JSON array, not an offset into its serialization. The \`snippet\` is a short excerpt around the match, at most 500 characters. Any neighboring excerpts are separately labeled as \`context\` and do not count as hits.

For example, after a hit in \`events.thinking\` at offset 850: \`SELECT substr(thinking,800,400),pose_message_index,pose_part_index FROM events WHERE session_id='chat_example' AND message_index=12 AND part_index=0;\` Use the hit's exact coordinates. For questions such as comparing unaided and hinted attempts, go directly to SQL when the recorded kinds and outcomes give you the constraints you need; neither call requires the other.

Check \`coverage\` for inspected sessions, skipped records and whether the scan finished. A hit or byte cap can stop a scan early. \`truncated\` reports hit, excerpt and byte caps. Results are limited to 32 KiB and do not spill. Refine the pattern, scope it to a session or folder, raise the hit limit within its cap, or recover the full field with SQL. A timed-out or cancelled search reports an error, not empty hits.`;

export function createGrepSessionsTool(grep: SessionMemory["grep"]): AgentTool<typeof parameters> {
	return {
		name: GREP_SESSIONS_TOOL,
		label: GREP_SESSIONS_TOOL,
		description,
		parameters,
		executionMode: "sequential",
		execute: serverExecute(GREP_SESSIONS_TOOL, parameters, (input, { signal }) => grep(input, signal)),
	};
}
