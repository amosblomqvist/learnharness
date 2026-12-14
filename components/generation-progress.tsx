import { useEffect, useState } from "react";
import type { LhMessage } from "@/src/core";

export function generationStage(messages: readonly LhMessage[]) {
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i]!;
		if (m.role === "user") break;
		if (m.role === "toolResult") {
			if (m.toolName === "experience_preview")
				return m.isError ? "Preview failed. Waiting for a correction" : "Preview ready. Waiting for tutor review";
			if (m.toolName === "experience") return m.isError ? "Couldn’t publish the exercise" : "Exercise sent";
			break;
		}
		if (m.role === "assistant") {
			for (const block of m.content) {
				if (block.type === "text" && block.text.trim()) return null;
				if (block.type === "toolCall") {
					if (block.name === "experience_preview") return "Testing the interactive preview";
					if (block.name === "experience") return "Publishing the exercise";
					return null;
				}
			}
		}
	}
	return undefined;
}

export function GenerationProgress({ messages }: { messages: readonly LhMessage[] }) {
	const [seconds, setSeconds] = useState(0);
	useEffect(() => {
		const start = Date.now();
		const timer = setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
		return () => clearInterval(timer);
	}, []);
	const stage = generationStage(messages);
	if (stage === null || (!stage && seconds < 5)) return null;
	return (
		<div className="flex flex-wrap items-center gap-x-2 font-ui text-xs text-muted-foreground">
			<span role="status">{stage ?? "Waiting for the tutor"}</span>
			<span role="timer" className="tabular-nums">
				{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
			</span>
			{seconds >= 60 && <span>You can stop this turn and ask for a smaller first version.</span>}
		</div>
	);
}

export function interruptedCodexTurn(messages: readonly LhMessage[]) {
	const last = messages.at(-1);
	return (
		last?.role === "assistant" && last.provider === "codex-cli" && last.stopReason === "aborted" && !last.content.length
	);
}
