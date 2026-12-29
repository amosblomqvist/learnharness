import { getClaudeBinary } from "../agent/claude-code/binary.ts";
import { resolveClaudeInstallation } from "../agent/claude-code/installation.ts";
import { claudeModels, readClaudeModels, setClaudeModels, type ClaudeModelInfo } from "../agent/claude-code/model-info.ts";
import { claudeCodeAvailable } from "./claude-code-config.ts";
import { initAuthEnv } from "./keys.ts";

const FRESH_MS = 10 * 60_000;
const RETRY_MS = 60_000;

interface CacheState {
	/** The first installed CLI found, so another install is asked afresh. */
	binary: string;
	nextReadAt: number;
	inflight?: Promise<void>;
}
const STATE_KEY = Symbol.for("lh.claude-code.models-state");
const stateGlobal = globalThis as typeof globalThis & { [STATE_KEY]?: CacheState };

/** Ask the same CLI that answers turns, which must meet the minimum version. */
async function readInstalledModels(): Promise<ClaudeModelInfo[]> {
	initAuthEnv();
	const { binary, status } = await resolveClaudeInstallation();
	return binary && status.state === "meets-minimum" ? readClaudeModels(binary) : [];
}

/** Keep the CLI's model list current. Only the first read makes the caller
 * wait. A failed read keeps the last list and is retried after a minute. */
export async function refreshClaudeCodeModels({
	available = claudeCodeAvailable,
	findBinary = getClaudeBinary,
	read = readInstalledModels,
	now = Date.now,
}: {
	available?: () => boolean;
	findBinary?: () => string | null;
	read?: () => Promise<ClaudeModelInfo[]>;
	now?: () => number;
} = {}): Promise<void> {
	const binary = available() ? findBinary() : null;
	if (!binary) return;
	let state = stateGlobal[STATE_KEY];
	if (state?.binary !== binary) {
		setClaudeModels([]);
		state = { binary, nextReadAt: 0 };
		stateGlobal[STATE_KEY] = state;
	}
	if (!state.inflight) {
		if (now() < state.nextReadAt) return;
		const target = state;
		target.inflight = read().catch((): ClaudeModelInfo[] => []).then((models) => {
			delete target.inflight;
			target.nextReadAt = now() + (models.length ? FRESH_MS : RETRY_MS);
			if (models.length && stateGlobal[STATE_KEY] === target) setClaudeModels(models);
		});
	}
	if (!claudeModels().length) await state.inflight;
}
