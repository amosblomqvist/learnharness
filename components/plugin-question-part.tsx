"use client";

import type { LhViewPart } from "@/src/core";
import { readPluginQuestionAnswer, readPluginQuestionCancellation } from "@/src/core";
import { usePlugins } from "./plugins";
import { SubmittedImages } from "./submitted-images";
import { PluginQuestionAnswered, questionRendererMatches } from "./plugin-question-slots";
import { DismissedQuestionCard } from "./dismissed-question-card";
import { translateEn, useT, type Translate } from "@/components/i18n";

export function pluginQuestionTranscript(part: LhViewPart, shownInDock: boolean, translate: Translate = translateEn) {
	const annotation = part.pluginQuestion;
	if (!annotation) return { kind: "hidden" as const };
	const details = part.result?.details ?? part.output;
	if (annotation.status === "posed") {
		const snapshot = annotation.snapshot;
		const answer = readPluginQuestionAnswer(details, snapshot);
		if (answer) return { kind: "answered" as const, answer, snapshot };
		const cancellation = readPluginQuestionCancellation(details, snapshot);
		if (cancellation) return cancellation.reason === "dismissed"
			? { kind: "dismissed" as const, label: snapshot.label, question: snapshot.input.question }
			: { kind: "status" as const, unavailable: true };
		if (shownInDock && part.state !== "output-error") return { kind: "hidden" as const };
	} else if (annotation.status === "unreadable" && part.state === "output-available") {
		// The view binds plugin cancellations to their exact occurrence. An
		// explicit dismissal still belongs in history; don't recover its text
		// from untrusted tool arguments when the saved prompt is unreadable.
		if (readPluginQuestionCancellation(details)?.reason === "dismissed") return { kind: "dismissed" as const, label: translate("transcriptDocks.dismissedQuestionLabel"), question: undefined };
	}
	return { kind: "status" as const, unavailable: annotation.status === "unreadable" || part.state === "output-error" };
}

/** Visibility boundary precedes all generic tool/input/error rendering.
 *  `shownInDock`: this part is the pending question the dock is showing.
 *  The dock then carries it, so the transcript shows nothing for it. */
export function PluginQuestionPart({ part, chatId, shownInDock = false }: { part: LhViewPart; chatId: string; shownInDock?: boolean }) {
	const t = useT();
	const { snapshot: plugins } = usePlugins();
	const presentation = pluginQuestionTranscript(part, shownInDock, t);
	if (presentation.kind === "hidden") return null;
	if (presentation.kind === "answered") {
		const { snapshot, answer } = presentation;
		const registration = plugins.questionRenderers?.find(entry => questionRendererMatches(snapshot, entry));
		return <>
			<PluginQuestionAnswered snapshot={snapshot} answer={answer} chatId={chatId} registration={registration} />
			<SubmittedImages images={answer.images?.answer} />
		</>;
	}
	if (presentation.kind === "dismissed") return <DismissedQuestionCard label={presentation.label} question={presentation.question} translate={t} />;
	return <p role="status" className="py-1 text-xs text-muted-foreground">{presentation.unavailable ? t("pluginChromeMeta.questionUnavailable") : t("pluginChromeMeta.preparingQuestion")}</p>;
}
