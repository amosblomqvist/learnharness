"use client";

import type { LhViewPart } from "@/src/core";
import { readPluginQuestionAnswer, readPluginQuestionCancellation } from "@/src/core";
import { usePlugins } from "./plugins";
import { SubmittedImages } from "./submitted-images";
import { PluginQuestionAnswered } from "./plugin-question-slots";

export function pluginQuestionTranscript(part: LhViewPart, shownInDock: boolean) {
	const annotation = part.pluginQuestion;
	if (!annotation) return { kind: "hidden" as const };
	if (annotation.status === "posed") {
		const snapshot = annotation.snapshot;
		const details = part.result?.details ?? part.output;
		const answer = readPluginQuestionAnswer(details, snapshot);
		if (answer) return { kind: "answered" as const, answer, snapshot };
		if (readPluginQuestionCancellation(details, snapshot)) return { kind: "dismissed" as const };
		if (shownInDock && part.state !== "output-error") return { kind: "hidden" as const };
	}
	return { kind: "status" as const, unavailable: annotation.status === "unreadable" || part.state === "output-error" };
}

/** Visibility boundary precedes all generic tool/input/error rendering.
 *  `shownInDock`: this part is the pending question the dock is showing.
 *  The dock then carries it, so the transcript shows nothing for it. */
export function PluginQuestionPart({ part, chatId, shownInDock = false }: { part: LhViewPart; chatId: string; shownInDock?: boolean }) {
	const { snapshot: plugins } = usePlugins();
	const presentation = pluginQuestionTranscript(part, shownInDock);
	if (presentation.kind === "hidden") return null;
	if (presentation.kind === "answered") {
		const { snapshot, answer } = presentation;
		const registration = plugins.questionRenderers?.find(entry => entry.pluginId === snapshot.pluginId && entry.renderer.id === snapshot.typeId && entry.renderer.supportedContractVersions.includes(snapshot.contractVersion));
		return <>
			<PluginQuestionAnswered snapshot={snapshot} answer={answer} chatId={chatId} registration={registration} />
			<SubmittedImages images={answer.images?.answer} />
		</>;
	}
	if (presentation.kind === "dismissed") return <p className="py-1 text-xs text-muted-foreground">Question dismissed</p>;
	return <p role="status" className="py-1 text-xs text-muted-foreground">{presentation.unavailable ? "Question unavailable" : "Preparing question…"}</p>;
}
