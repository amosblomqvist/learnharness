"use client";

// Adapted from AI Elements Prompt Input (https://registry.ai-sdk.dev/prompt-input.json).
// The inner form owns submission so question forms can use the same shell.
// PathInput and AttachFilesButton keep file references local to the desktop.
import type { ComponentProps } from "react";
import { CornerDownLeftIcon, SquareIcon } from "lucide-react";
import { InputGroup, InputGroupButton } from "@/components/ui/input-group";

// Keep the Prompt Input shell mounted when a question replaces the editor.
export function PromptInput({ children, ref }: Pick<ComponentProps<"div">, "children" | "ref">) {
	return (
		<InputGroup
			ref={ref}
			data-attachment-composer=""
			className="lh-composer pointer-events-auto block h-auto overflow-hidden rounded-2xl border-border bg-card shadow-lg dark:bg-card"
		>
			{children}
		</InputGroup>
	);
}

export function PromptInputSubmit({
	status,
	onStop,
	sendLabel,
	disabled,
}: {
	status: "ready" | "streaming";
	onStop: () => void;
	sendLabel: string;
	disabled: boolean;
}) {
	const stopping = status === "streaming";
	return (
		<InputGroupButton
			size="icon-sm"
			type={stopping ? "button" : "submit"}
			variant={stopping ? "secondary" : "default"}
			aria-label={stopping ? "Stop" : sendLabel}
			disabled={disabled}
			onClick={stopping ? onStop : undefined}
			className="size-10 rounded-[10px] disabled:opacity-40"
		>
			{stopping ? <SquareIcon className="size-4" /> : <CornerDownLeftIcon className="size-5" />}
		</InputGroupButton>
	);
}
