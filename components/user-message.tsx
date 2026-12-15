"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { PencilIcon, Trash2Icon } from "lucide-react";
import type { ImageContent } from "@earendil-works/pi-ai";
import { PathText } from "@/components/file-path-chip";
import { SubmittedImages } from "@/components/submitted-images";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** How long the delete button waits for its confirming second press. */
const CONFIRM_MS = 4000;

/** Both resolve to the reason nothing changed, or null once it did. */
export interface UserMessageActions {
	edit(text: string): Promise<string | null>;
	remove(): Promise<string | null>;
}

/** A learner message in the transcript: a full-width card band with a rail,
 * the same geometry as the thinking rows. Text renders plain, so `$` stays `$`.
 * With `actions` it can be edited in place or deleted in two presses. */
export function UserMessage({ text, images, older, hasFollowing, locked = false, actions }: {
	text: string;
	images: ImageContent[];
	older: boolean;
	/** Later messages exist, so a change drops them too. */
	hasFollowing: boolean;
	/** A reply is running: keep an open editor, but accept no change. */
	locked?: boolean;
	actions?: UserMessageActions;
}) {
	const [draft, setDraft] = useState<string | null>(null);
	const [armed, setArmed] = useState(false);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const editButton = useRef<HTMLButtonElement>(null);
	const input = useRef<HTMLTextAreaElement>(null);
	const editing = actions !== undefined && draft !== null;
	const canSend = !locked && !pending && draft !== null && (draft.trim() !== "" || images.length > 0);

	useEffect(() => {
		if (!editing || !input.current) return;
		input.current.focus();
		input.current.setSelectionRange(input.current.value.length, input.current.value.length);
	}, [editing]);
	useEffect(() => {
		if (!armed) return;
		const timer = setTimeout(() => setArmed(false), CONFIRM_MS);
		return () => clearTimeout(timer);
	}, [armed]);

	const run = async (change: () => Promise<string | null>) => {
		setPending(true);
		setError(null);
		const failure = await change();
		setPending(false);
		setError(failure);
		return failure === null;
	};
	const submit = async () => {
		if (!actions || draft === null || !canSend) return;
		if (await run(() => actions.edit(draft.trim()))) setDraft(null);
	};
	const cancel = () => {
		if (pending) return;
		setDraft(null);
		setError(null);
		requestAnimationFrame(() => editButton.current?.focus());
	};
	const remove = () => {
		if (!actions) return;
		if (!armed) { setArmed(true); return; }
		setArmed(false);
		void run(actions.remove);
	};
	const editorKeys = (event: KeyboardEvent) => {
		if (event.nativeEvent.isComposing) return;
		if (event.key === "Escape") cancel();
		else if (event.key === "Enter" && !event.shiftKey) void submit();
		else return;
		event.preventDefault();
		event.stopPropagation();
	};

	const deleteNote = hasFollowing ? "Later messages are deleted too." : undefined;
	return (
		<div
			data-testid="user-message" data-learner-passage=""
			data-older-transcript-row={older ? "" : undefined}
			className="group relative my-2 w-full border-l-[calc(3ch-14px)] border-muted-foreground/30 bg-card py-1 pl-[14px] pr-4 font-ui text-xs"
		>
			<div className="font-medium uppercase tracking-wide text-muted-foreground">You</div>
			{editing ? (
				<textarea
					ref={input}
					rows={1}
					aria-label="Edit message"
					data-testid="edit-message-input"
					className="lh-prose field-sizing-content block max-h-60 w-full resize-none bg-transparent text-foreground outline-none"
					value={draft}
					readOnly={pending}
					onChange={(event) => setDraft(event.target.value)}
					onKeyDown={editorKeys}
				/>
			) : (
				<div className="lh-prose whitespace-pre-wrap text-foreground"><PathText text={text} /></div>
			)}
			<SubmittedImages images={images} />
			{editing && (
				<div className="flex items-center justify-end gap-2 py-1">
					{hasFollowing && <p className="mr-auto text-muted-foreground">Later messages will be replaced.</p>}
					<Button type="button" variant="ghost" size="xs" disabled={pending} onClick={cancel}>Cancel</Button>
					<Button type="button" size="xs" data-testid="edit-message-send" disabled={!canSend} onClick={() => void submit()}>Send</Button>
				</div>
			)}
			{actions && !editing && !locked && (
				<div className={cn(
					"absolute right-2 top-0.5 flex items-center gap-1 bg-card transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100",
					armed || pending ? "opacity-100" : "opacity-0",
				)}>
					<Button ref={editButton} type="button" variant="ghost" size="icon-xs" className="text-muted-foreground" disabled={pending}
						data-testid="edit-message" aria-label="Edit message" title="Edit message" onClick={() => { setError(null); setArmed(false); setDraft(text); }}>
						<PencilIcon aria-hidden />
					</Button>
					{/* One element in both states, so the second press keeps focus. */}
					<button type="button" disabled={pending} data-testid="delete-message"
						aria-label={armed ? ["Confirm delete.", deleteNote].filter(Boolean).join(" ") : "Delete message"}
						title={armed ? deleteNote ?? "Confirm delete" : "Delete message"}
						className={cn(
							"cursor-pointer text-xs transition-colors outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50",
							armed ? "lh-pill flex items-center border border-destructive/50 text-destructive [--pill:1.5rem] hover:bg-destructive/10"
								: buttonVariants({ variant: "ghost", size: "icon-xs", className: "text-muted-foreground hover:text-destructive" }),
						)}
						onClick={remove}
						onBlur={() => setArmed(false)}
						onKeyDown={(event) => { if (event.key === "Escape" && armed) { event.stopPropagation(); setArmed(false); } }}>
						{armed ? "Delete" : <Trash2Icon aria-hidden className="size-3" />}
					</button>
				</div>
			)}
			{error && <p role="alert" className="py-1 text-destructive">{error}</p>}
		</div>
	);
}
