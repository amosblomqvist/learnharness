import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { LhMessage } from "../../core/native-messages.ts";

/** An ACP prompt may be refused before dispatch after the native adapter
 * has appended queued learner/job inputs to its transient state. Only the
 * confirmed source context can consume those live registry entries. Initial
 * write-ahead records remain durable regardless of dispatch. */
export class NativeConfirmedInputs {
	private readonly prefix: Set<string>;
	private readonly dispatched = new Set<string>();

	constructor(initial: readonly LhMessage[]) {
		this.prefix = new Set(initial.map(message => message.id));
	}

	notePrompt(messages: readonly AgentMessage[]): void {
		for (const message of messages) {
			const id = (message as LhMessage).id;
			if (id) this.dispatched.add(id);
		}
	}

	retain(message: AgentMessage): boolean {
		const id = (message as LhMessage).id;
		const liveSteer = message.role === "user" || (message.role === "custom" &&
			["subagent-steer", "subagent-abort", "probe-handoff"].includes(message.customType));
		return !liveSteer || this.prefix.has(id) || this.dispatched.has(id);
	}
}
