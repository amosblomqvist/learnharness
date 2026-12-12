import { Agent, type AgentOptions } from "@earendil-works/pi-agent-core";
import { ANTIGRAVITY_PROVIDER } from "./antigravity/constants.ts";
import { createAcpFrontendAgent, type AcpFrontendOptions } from "./antigravity/acp-agent.ts";

/** Construct the runtime before binding application observers or queue owners.
 * The same public Pi Agent hooks (request preparation, tool policies, turn
 * completion) apply to the native ACP frontend at observable boundaries.
 * All other providers retain Pi's own loop and subscription semantics. */
export function createAppAgent(options: AgentOptions, acpOptions?: AcpFrontendOptions): Agent {
	const base = new Agent(options);
	return base.state.model.provider === ANTIGRAVITY_PROVIDER
		? createAcpFrontendAgent(base, acpOptions)
		: base;
}
