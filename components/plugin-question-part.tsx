"use client";

import type { LhViewPart } from "@/src/core";
import { readPluginQuestionAnswer, readPluginQuestionCancellation } from "@/src/core";
import { usePlugins } from "./plugins";
import { SubmittedImages } from "./submitted-images";
import { PluginQuestionAnswered } from "./plugin-question-slots";
import { useI18n } from "@/components/i18n";

/** Visibility boundary precedes all generic tool/input/error rendering.
 *  `shownInDock`: this part is the pending question the dock is showing.
 *  The dock then carries it, so the transcript shows nothing for it. */
export function PluginQuestionPart({ part, chatId, shownInDock = false }: { part: LhViewPart; chatId: string; shownInDock?: boolean }) {
	const { t } = useI18n();
	const { snapshot: plugins } = usePlugins();
	const annotation = part.pluginQuestion;
	if (!annotation) return null;
	if (annotation.status === "posed") {
		const snapshot = annotation.snapshot;
		const answer = readPluginQuestionAnswer(part.result?.details ?? part.output, snapshot);
		if (answer) {
			const registration = plugins.questionRenderers?.find(entry => entry.pluginId === snapshot.pluginId && entry.renderer.id === snapshot.typeId && entry.renderer.supportedContractVersions.includes(snapshot.contractVersion));
			return <>
				<PluginQuestionAnswered snapshot={snapshot} answer={answer} chatId={chatId} registration={registration} />
				<SubmittedImages images={answer.images?.answer} />
			</>;
		}
		const cancellation = readPluginQuestionCancellation(part.result?.details ?? part.output, snapshot);
		if (cancellation) return <p className="py-1 text-xs text-muted-foreground">{t("question.questionDismissed")}</p>;
		if (shownInDock && part.state !== "output-error") return null;
	}
	return <p role="status" className="py-1 text-xs text-muted-foreground">{annotation.status === "unreadable" || part.state === "output-error" ? t("chat.questionUnavailable") : t("chat.preparingQuestion")}</p>;
}
