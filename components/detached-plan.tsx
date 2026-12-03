"use client";

import { PlanPopup } from "@/components/plan-block";
import { useServerEvent, useServerResync } from "@/components/server-events";
import { useChatSession, type UseChatSessionOptions } from "@/components/session";

export function DetachedPlan(props: Omit<UseChatSessionOptions, "initialError">) {
	const { chatId } = props;
	const { messages, readRecord, resumeStream, status } = useChatSession(props);
	useServerResync(() => {
		if (status !== "submitted" && status !== "streaming") resumeStream();
	});
	useServerEvent("turn-started", (event) => {
		if (event.chatId === chatId) resumeStream();
	});

	// A record-only change can land without a turn. An attached stream owns
	// the view until its terminal, so readRecord leaves in-flight state alone.
	const refreshRecord = (event: { chatId: string }) => {
		if (event.chatId === chatId) void readRecord().catch(() => undefined);
	};
	useServerEvent("record-changed", refreshRecord);
	useServerEvent("turn-settled", refreshRecord);

	return <PlanPopup messages={messages} />;
}
