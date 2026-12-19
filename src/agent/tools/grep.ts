import * as fs from "node:fs/promises";
import * as path from "node:path";
import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import {
	capOutput,
	formatSize,
	GREP_MAX_LINE_LENGTH,
	isBinaryFile,
	matchGlob,
	MAX_OUTPUT_BYTES,
	sourceSearchRoots,
	truncateGrepLine,
	walkFiles,
	WALK_TIMEOUT_MS,
} from "./fs-shared.ts";
import { resolvePolicy } from "./file-access.ts";

/**
 * The grep tool — sources v1 (2026-09-19): pi's dist/core/tools/grep.js
 * ported to a pure-Node scan (pi shells out to rg). Schemas and output
 * formats are pi-verbatim — `relative/path:LINE: text` matches,
 * `relative/path-LINE- text` context lines, the 500-char line cap, the
 * "use read to see full lines" notice. Deltas: home-anchored default,
 * .gitignore replaced by hard noise exclusions, binary detection via NUL
 * sniff, a 2MB file cap, and a wall-clock timeout with partial results.
 * Read-only by construction.
 */

const DEFAULT_LIMIT = 100;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const EARLY_FILE_LIMIT = 32;
const EARLY_PROBE_GRACE = 4;
const EARLY_SKIP_LIMIT = 32;

const grepInput = Type.Object({
	pattern: Type.String({ minLength: 1, description: "Search pattern (regex or literal string)" }),
	path: Type.Optional(
		Type.String({ description: "Directory or file to search. Default: home when unrestricted, all allowed folders when restricted. Explicit relative paths are home-relative." }),
	),
	glob: Type.Optional(Type.String({ description: "Filter files by glob pattern, e.g. '*.ts' or '**/*.spec.ts'" })),
	ignoreCase: Type.Optional(Type.Boolean({ description: "Case-insensitive search (default: false)" })),
	literal: Type.Optional(
		Type.Boolean({ description: "Treat pattern as literal string instead of regex (default: false)" }),
	),
	context: Type.Optional(
		Type.Integer({ minimum: 0, description: "Number of lines to show before and after each match (default: 0)" }),
	),
	limit: Type.Optional(Type.Integer({ minimum: 1, description: "Maximum number of matches to return (default: 100)" })),
});

export const grepTool: AgentTool<typeof grepInput> = {
	name: "grep",
	label: "grep",
	description: `Search file contents for a pattern. Returns matching lines with file paths and line numbers; default searches of allowed folders use absolute paths. Use ls without a path to discover allowed roots. Ignores node_modules, .git, and Library directories, and skips known sensitive locations (e.g. ~/.ssh, ~/.aws, ~/.claude, browser profiles and LearnHarness credential stores), plus .env/.env.* files. Output is truncated to ${DEFAULT_LIMIT} matches or ${formatSize(MAX_OUTPUT_BYTES)} (whichever is hit first). Long lines are truncated to ${GREP_MAX_LINE_LENGTH} chars.`,
	parameters: grepInput,
	execute: serverExecute("grep", grepInput, async (input, ctx) => {
		const signal = ctx?.signal;
		if (signal?.aborted) return "Operation aborted";
		const policy = resolvePolicy();
		const { roots, notices, multiRoot } = sourceSearchRoots(input.path, policy);

		const regex = new RegExp(
			input.literal ? input.pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : input.pattern,
			input.ignoreCase ? "i" : undefined,
		);
		const contextValue = input.context && input.context > 0 ? input.context : 0;
		const effectiveLimit = Math.max(1, input.limit ?? DEFAULT_LIMIT);

		const outLines: string[] = [];
		let matchCount = 0;
		let linesTruncated = false;
		let timedOut = false;
		let scanTimedOut = false;
		let aborted = false;
		function scanDone(elapsed: number): boolean {
			aborted ||= signal?.aborted === true;
			if (aborted || matchCount >= effectiveLimit) return true;
			scanTimedOut ||= elapsed > WALK_TIMEOUT_MS;
			return scanTimedOut;
		}

		type Candidate = { filePath: string; searchPath: string; isDirectory: boolean };
		async function scanFile({ filePath, searchPath, isDirectory }: Candidate): Promise<"scanned" | "skipped"> {
			let fileStat;
			try {
				fileStat = await fs.stat(filePath);
			} catch {
				return "skipped";
			}
			if (signal?.aborted || fileStat.size > MAX_FILE_BYTES) return "skipped";
			if (await isBinaryFile(filePath).catch(() => true) || signal?.aborted) return "skipped";

			let content: string;
			try {
				content = await fs.readFile(filePath, { encoding: "utf-8", signal });
			} catch {
				return "skipped";
			}
			// A read can settle successfully at the same time as cancellation.
			if (signal?.aborted) return "skipped";
			const lines = content.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
			const rel = multiRoot ? filePath : isDirectory
				? path.relative(searchPath, filePath).split(path.sep).join("/")
				: path.basename(filePath);

			for (let i = 0; i < lines.length && matchCount < effectiveLimit; i++) {
				if (regex.test(lines[i]!)) {
					matchCount++;
					const start = contextValue > 0 ? Math.max(1, i + 1 - contextValue) : i + 1;
					const end = contextValue > 0 ? Math.min(lines.length, i + 1 + contextValue) : i + 1;
					for (let current = start; current <= end; current++) {
						const { text, wasTruncated } = truncateGrepLine(lines[current - 1] ?? "");
						if (wasTruncated) linesTruncated = true;
						// pi's format: ':' for match lines, '-' for context lines.
						outLines.push(current === i + 1 ? `${rel}:${current}: ${text}` : `${rel}-${current}- ${text}`);
					}
				}
			}
			return "scanned";
		}

		// In a single root, probe the first candidates in the original
		// visit order. Skipped files (binary, >2 MB, or unreadable) do not
		// count against the text-probe pace, and a small grace window
		// (EARLY_PROBE_GRACE) applies before falling back to collect-then-scan
		// without rereading any file.
		const mayScanEarly = roots.length === 1 && !multiRoot;
		const files: Candidate[] = [];
		const deadline = Date.now() + WALK_TIMEOUT_MS;
		let readTime = 0;
		let probed = 0;
		let skipped = 0;
		for (const searchPath of roots) {
			let stat;
			try { stat = await fs.stat(searchPath); }
			catch {
				if (scanDone(readTime)) break;
				throw new Error(`Path not found: ${searchPath}`);
			}
			if (!stat.isDirectory()) files.push({ filePath: searchPath, searchPath, isDirectory: false });
			else {
				const result = await walkFiles(searchPath, async (filePath) => {
					if (scanDone(readTime)) return true;
					if (input.glob && !matchGlob(path.relative(searchPath, filePath).split(path.sep).join("/"), input.glob)) return false;
					const candidate = { filePath, searchPath, isDirectory: true };
					const offPace = probed >= EARLY_PROBE_GRACE && matchCount * EARLY_FILE_LIMIT < probed * effectiveLimit;
					if (!mayScanEarly || probed >= EARLY_FILE_LIMIT || skipped >= EARLY_SKIP_LIMIT || offPace) {
						files.push(candidate);
						return false;
					}
					const started = Date.now();
					const outcome = await scanFile(candidate);
					readTime += Math.max(0, Date.now() - started);
					if (outcome === "scanned") probed++;
					else skipped++;
					return scanDone(readTime);
				}, signal, {
					policy, deadline,
					// Time spent reading belongs to the separate scan budget.
					now: mayScanEarly ? () => Date.now() - readTime : undefined,
				});
				timedOut ||= result.timedOut;
				aborted ||= result.aborted;
			}
			if (timedOut || scanDone(readTime)) break;
		}

		const scanStarted = Date.now();
		if (!scanDone(readTime)) {
			for (const candidate of files) {
				await scanFile(candidate);
				// Include a completed read in the partial search, but do not
				// start another. Check even when this was the last file.
				if (scanDone(readTime + Math.max(0, Date.now() - scanStarted))) break;
			}
		}

		const finish = (body: string): string => notices.length ? `${body}\n\n[${notices.join(". ")}]` : body;
		if (aborted) {
			return finish(outLines.length > 0
				? `${capOutput(outLines).content}\n\n[search aborted — partial results]`
				: "Search aborted before any results.");
		}
		if (outLines.length === 0) {
			return finish(timedOut || scanTimedOut
				? `Search timed out after 10s with no matches yet. Narrow the search to a subdirectory.`
				: "No matches found");
		}
		const { content, truncated } = capOutput(outLines);
		if (matchCount >= effectiveLimit) notices.push(`${effectiveLimit} matches limit reached`);
		if (linesTruncated) notices.push(`Some lines truncated to ${GREP_MAX_LINE_LENGTH} chars. Use read tool to see full lines`);
		if (truncated) notices.push(`${formatSize(MAX_OUTPUT_BYTES)} limit reached`);
		if (timedOut || scanTimedOut) notices.push("search timed out after 10s — partial results, narrow the directory");
		return finish(content);
	}),
};
