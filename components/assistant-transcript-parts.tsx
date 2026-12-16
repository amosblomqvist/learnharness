import type { ReactNode } from "react";
import type { LhViewPart } from "@/src/core";
import { Reasoning, ReasoningContent, ReasoningText, ReasoningTrigger } from "@/components/ai-elements/reasoning";

export function AssistantTranscriptParts({ parts, activeMarkdownPartId, isThinkingTool, hasStepBoundary, renderStepAnchor, renderStepDivider, renderPart }: {
	parts: readonly LhViewPart[];
	activeMarkdownPartId?: string;
	isThinkingTool: (index: number) => boolean;
	hasStepBoundary: (index: number) => boolean;
	renderStepAnchor?: (sourceMessageId: string) => ReactNode;
	renderStepDivider?: (index: number) => ReactNode;
	renderPart: (part: LhViewPart, index: number) => ReactNode;
}) {
	const isThinkingPart = (index: number) => parts[index]!.type === "reasoning" || isThinkingTool(index);
	let lastThinkingIndex = -1;
	return parts.map((part, index) => {
		if (index <= lastThinkingIndex) return null;
		if (!isThinkingPart(index)) return renderPart(part, index);

		// Provider step markers can sit between a tool call and the next
		// thought. Phase dividers and side questions keep their own positions.
		lastThinkingIndex = index;
		for (let nextIndex = index + 1; nextIndex < parts.length; nextIndex++) {
			const next = parts[nextIndex]!;
			if (next.type === "step-start" && !hasStepBoundary(nextIndex)) continue;
			if (!isThinkingPart(nextIndex)) break;
			lastThinkingIndex = nextIndex;
		}

		// Keep navigation targets accessible even when collapsed. On expand,
		// show exactly the separators chosen by the transcript's step rules.
		const anchors: ReactNode[] = [];
		const steps: ReactNode[] = [];
		let isStreaming = false;
		for (let nextIndex = index; nextIndex <= lastThinkingIndex; nextIndex++) {
			const next = parts[nextIndex]!;
			if (next.type === "step-start") {
				if (next.sourceMessageId) anchors.push(renderStepAnchor?.(next.sourceMessageId));
				steps.push(renderStepDivider?.(nextIndex));
				continue;
			}
			// A group may contain settled Markdown alongside an active block.
			// Only the active one gets incomplete-Markdown repair.
			const streaming = next.type === "reasoning"
				? next.id !== undefined && next.id === activeMarkdownPartId
				: next.state === "input-streaming";
			isStreaming ||= streaming;
			steps.push(next.type === "reasoning"
				? <ReasoningText key={nextIndex} streaming={streaming}>{next.text ?? ""}</ReasoningText>
				: renderPart(next, nextIndex));
		}

		return (
			<Reasoning key={`thinking-${index}`} isStreaming={isStreaming} className="mb-2">
				{anchors}
				<ReasoningTrigger />
				<ReasoningContent>{steps}</ReasoningContent>
			</Reasoning>
		);
	});
}
