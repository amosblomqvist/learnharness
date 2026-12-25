"use client";

import { useMemo } from "react";
import { ImagePlus } from "lucide-react";
import { visualSuggestions } from "@/src/core";
import { MessageResponse } from "./ai-elements/message";
import { Button } from "./ui/button";

/** Activated only for main tutor prose; user text and quoted code get no buttons. */
export function TutorVisualSuggestions({ text, streaming, settled, messageId, onVisualize, isBusy }: {
	text: string; streaming: boolean; settled: boolean; messageId?: string;
	onVisualize: (messageId: string, description: string) => void;
	isBusy: (messageId: string, description: string) => boolean;
}) {
	const tags = useMemo(() => visualSuggestions(text, streaming), [text, streaming]);
	if (!tags.length) return <MessageResponse streaming={streaming}>{text}</MessageResponse>;
	let cursor = 0;
	const content = tags.map(tag => {
		const before = text.slice(cursor, tag.start); cursor = tag.end;
		return <div key={tag.start}>
			{before.trim() && <MessageResponse streaming={streaming}>{before}</MessageResponse>}
			{!tag.pending && <div data-selection-visual="" data-visual-suggestion={tag.text} className="my-2">
				{settled && !streaming && messageId && <Button variant="outline" size="sm" title={tag.text}
					aria-label={`Visualize: ${tag.text}`} disabled={isBusy(messageId, tag.text)}
					onClick={() => onVisualize(messageId, tag.text)}><ImagePlus className="size-4" />Visualize</Button>}
			</div>}
		</div>;
	});
	const rest = text.slice(cursor);
	return <>{content}{rest.trim() && <MessageResponse streaming={streaming}>{rest}</MessageResponse>}</>;
}
