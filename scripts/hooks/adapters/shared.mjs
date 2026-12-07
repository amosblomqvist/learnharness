/** Helpers shared by the agent hook adapters. Per-agent payload parsing stays in each adapter. */
import { readFileSync } from "node:fs";

/** Parsed stdin JSON object, or {} when stdin is empty, malformed or not an object. */
export function readPayload() {
	try {
		const parsed = JSON.parse(readFileSync(0, "utf8"));
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
	} catch {
		return {};
	}
}

export function nonEmptyString(value) {
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** `<prefix>:<id>`, or `<prefix>:ppid-<parent pid>` when the payload carries no id (the parent is the agent process). */
export function sessionKey(prefix, id) {
	return `${prefix}:${nonEmptyString(id) ?? `ppid-${process.ppid}`}`;
}

export function cwdOrProcess(cwd) {
	return nonEmptyString(cwd) ?? process.cwd();
}
