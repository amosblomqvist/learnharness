"use client";

import type { LhViewPart, PluginActionPlacement, PluginAssistantAnswer, PluginAssistantAnswerActionContext, PluginSurfaceTarget } from "@/src/core";
import { ActionIcon, type PlacedPluginAction } from "./plugin-chrome";
import type { FrontendPlugin, PluginFrontendManager } from "./plugin-manager";
import { findCurrentSurfaceBoundary, findSurfaceBoundary } from "./plugin-surface-targets";

type AnswerPlacement = Extract<PluginActionPlacement, { location: "assistant-answer" }>;
type AnswerKind = PluginAssistantAnswerActionContext["kind"];
interface PlacedAnswerAction extends PlacedPluginAction {
	placement: AnswerPlacement;
}

export function assistantAnswerActionsFor(plugins: readonly FrontendPlugin[], kind: AnswerKind): PlacedAnswerAction[] {
	return plugins.flatMap(plugin => {
		if (!plugin.info.enabled || plugin.phase !== "active") return [];
		return plugin.placements.flatMap(placement => {
			if (placement.location !== "assistant-answer" || !placement.sessions.includes(kind)) return [];
			const action = plugin.actions.find(candidate => candidate.id === placement.actionId);
			return action ? [{ key: `${plugin.info.id}/${placement.id}`, placement, pluginId: plugin.info.id,
				pluginIcon: plugin.info.manifest?.icon, action, busy: plugin.actionBusy.includes(action.id), iconOnlyInTopBar: false }] : [];
		});
	});
}

/** Match the exact input of the host's prose renderer, not raw assistant or
 * tool history. Unsettled text does not receive a control. */
export function eligibleAssistantAnswer(part: LhViewPart, sourceId: string | null | undefined, confirmed: ReadonlySet<string>,
	streaming: boolean): PluginAssistantAnswer | undefined {
	if (part.type !== "text" || part.state === "streaming" || streaming || !part.id || !sourceId ||
		!confirmed.has(sourceId) || typeof part.text !== "string" || !part.text.trim()) return;
	return { messageId: sourceId, partId: part.id, markdown: part.text };
}

export function PluginAssistantAnswerActions({ items, manager, sessionId, kind, surfaceTarget, answer }: {
	items: readonly PlacedAnswerAction[];
	manager: PluginFrontendManager;
	sessionId: string;
	kind: AnswerKind;
	surfaceTarget: PluginSurfaceTarget;
	answer: PluginAssistantAnswer;
}) {
	if (!items.length) return null;
	// Outside the source passage: controls never change text selection, source
	// anchors or transcript search.
	return <div role="group" aria-label="Assistant answer actions" data-session-find-exclude="" className="lh-answer-actions float-right flex max-w-full flex-wrap justify-end gap-1 pl-2">
		{items.map(item => <button key={item.key} type="button" data-plugin-answer-action={item.key}
			title={item.action.name} aria-label={item.action.name} aria-busy={item.busy || undefined}
			disabled={item.busy || item.action.disabled === true}
			className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
			onClick={event => {
				const anchor = event.currentTarget;
				manager.tryRunAssistantAnswerAction(item.pluginId, item.action, item.placement, () => {
					const page = findSurfaceBoundary(surfaceTarget);
					if (!page || findCurrentSurfaceBoundary(anchor.ownerDocument) !== page ||
						!page.body.contains(anchor) || !page.controller.isElementEligible(anchor)) return;
					return { placement: "assistant-answer", surface: "assistant-answer", sessionId, kind,
						surfaceTarget, answer, signal: page.signal };
				});
			}}>
			<ActionIcon item={item} />
		</button>)}
	</div>;
}
