import type { ComponentProps } from "react";
import type { DispatchJobStatus, LhMessage } from "@/src/core";
import { packSessionMessages, unpackSessionMessages, type SessionViewMessage } from "../src/core/session-view-messages.ts";
import type { ComposerModelDisplay } from "./model-picker";

interface SessionSeed {
	messages: LhMessage[];
	jobs: DispatchJobStatus[];
	modelDisplay: ComponentProps<typeof ComposerModelDisplay>["seed"];
}

// Pass the JSON text through Flight, not the native object graph. The client
// must start with the same values as a GET JSON read; Flight's object reviver
// and large-text encoding have different semantics. Job and model display
// seeds also join by identity with transcript and settings reads.
export function serializeSessionSeed(seed: SessionSeed): string {
	return JSON.stringify({ ...seed, messages: packSessionMessages(seed.messages) });
}

export function parseSessionSeed(json: string): SessionSeed {
	const packed: Omit<SessionSeed, "messages"> & { messages: SessionViewMessage[] } = JSON.parse(json);
	return { ...packed, messages: unpackSessionMessages(packed.messages) };
}
