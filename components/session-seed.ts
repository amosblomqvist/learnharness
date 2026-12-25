import type { ComponentProps } from "react";
import type { DispatchJobStatus, LhMessage, SessionModelSnapshot } from "@/src/core";
import type { ComposerModelDisplay } from "./model-picker";

interface SessionSeed {
	messages: LhMessage[];
	jobs: DispatchJobStatus[];
	modelDisplay: ComponentProps<typeof ComposerModelDisplay>["seed"];
	modelSnapshot?: SessionModelSnapshot;
}

// Pass the JSON text through Flight, not the native object graph. The client
// must start with the same values as a GET JSON read; Flight's object reviver
// and large-text encoding have different semantics. Job and model display
// seeds also join by identity with transcript and settings reads.
export function serializeSessionSeed(seed: SessionSeed): string {
	return JSON.stringify(seed);
}

export function parseSessionSeed(json: string): SessionSeed {
	return JSON.parse(json) as SessionSeed;
}
