import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";
import { QUERY_SESSIONS_TOOL } from "../../core/pending.ts";
import type { QuerySavedSessions } from "../../core/session-evidence.ts";
import { serverExecute } from "../tool-execute.ts";

const parameters = Type.Object({
	sql: Type.String({ description: "One read-only SQLite SELECT statement, optionally with WITH." }),
}, { additionalProperties: false });

// Keep the evidence glossary and examples on the gated tool itself, so
// model prompts do not advertise session querying when it is disabled.
const description = `Query saved teaching and practice sessions, including saved messages in this session, using one read-only SQLite SELECT statement, optionally with WITH. The data is saved evidence, not a learner profile. Joins, CTEs, aggregates, window functions, LIKE, substr and JSON functions are available. Results have \`columns\` and positional \`rows\`; check \`coverage\` for skipped records and \`truncated\` for output limits. Use aliases and excerpts to keep results small.

\`sessions(session_id,title,kind,created_at,updated_at,folder_id,folder_path,is_current)\`: one row per saved session; \`kind\` is \`teach\` or \`practice\`; dates are ISO UTC; \`folder_id\` and slash-separated \`folder_path\` are NULL when unfiled; \`is_current\` is \`1\` for this active session and \`0\` otherwise.
\`events(session_id,message_index,part_index,message_id,at_ms,kind,text,context,tool,call_id,node_id,question_type,pose_message_index,pose_part_index,options_json,choices_json,other_text,thinking,reading_thinking,correct,dont_know,dismissed,confidence,reveal_text,outcome,rung,miss_class)\`: main transcript evidence. Kinds: \`learner_text\`, \`tutor_text\`, \`question\`, \`answer\`, \`problem\`, \`work\`, \`outcome\`. \`text\` is the row’s prose, prompt, free-text answer/work or practice verdict; \`context\` is question context shown by the host. \`(session_id,message_index,part_index)\` identifies a row in saved order (zero-based; whole-message rows use part 0). \`pose_message_index\` and \`pose_part_index\` link answers, work and outcomes to their earlier pose in the same session; do not join by \`call_id\` alone. \`at_ms\` is the saved time (sometimes request start); use indices for within-transcript order. Option/choice labels and positions reflect what the record carries; NULL means absent, unknown or not applicable. \`reveal_text\` is the reference made available at a recorded answer or conclusion, not proof it was read. Nearby prose and separate side exchanges can show what information was available before an answer; recorded grades, confidence, hint rung and outcomes are not current mastery or proof of independent work.
\`side_messages(session_id,thread_id,message_index,message_id,at_ms,role,text,anchor_message_id,anchor_part_id,anchor_block_index)\`: original saved side exchanges, ordered within a thread; \`role\` is \`user\` or \`assistant\`. Delivery copies in the main transcript are not separate evidence. Compaction does not remove original saved evidence from this tool. Opaque plugin payloads are not included.

Example — find actual past attempts at a question: \`SELECT s.title,a.session_id,q.text AS question,a.at_ms,a.text AS answer,a.choices_json,a.thinking FROM events a JOIN events q ON q.session_id=a.session_id AND q.message_index=a.pose_message_index AND q.part_index=a.pose_part_index JOIN sessions s ON s.session_id=a.session_id WHERE a.kind='answer' AND a.dismissed IS NOT 1 AND (a.text IS NOT NULL OR a.choices_json IS NOT NULL OR a.thinking IS NOT NULL) AND q.text LIKE '%chain rule%' ORDER BY a.at_ms DESC LIMIT 10;\`
Example — see what preceded an answer at message position 12 (replace the ID and positions with the returned source): \`SELECT message_index,part_index,kind,substr(text,1,700) AS excerpt FROM events WHERE session_id='chat_example' AND message_index BETWEEN 6 AND 12 ORDER BY message_index,part_index;\``;

export function createQuerySessionsTool(query: QuerySavedSessions): AgentTool<typeof parameters> {
	return {
		name: QUERY_SESSIONS_TOOL,
		label: QUERY_SESSIONS_TOOL,
		description,
		parameters,
		executionMode: "sequential",
		execute: serverExecute(QUERY_SESSIONS_TOOL, parameters, ({ sql }, { signal }) => query(sql, signal)),
	};
}
