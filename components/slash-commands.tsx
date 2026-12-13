"use client";

import { createContext, useContext, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { cn } from "../lib/utils";
import { INTERACTION_LAYER_Z_BASE } from "./host-dialog";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { computeMenuPlacement } from "./menu-shell";
import { isInteractionScopeEligible } from "./plugin-input-focus";

export type SlashCommand = {
	id: string;
	description: string;
	disabled?: boolean;
	disabledReason?: string;
	/** Read only for a matching command while the menu can be used. */
	disabledWhen?: () => boolean;
} & ({ run: () => void; invoke?: never } | {
	run?: never;
	/** Validate the live action before consuming the current editor token. */
	invoke: (consume: () => boolean) => void;
});

const CommandsContext = createContext<readonly SlashCommand[]>([]);

export function SlashCommandsProvider({ commands, children }: { commands: readonly SlashCommand[]; children: ReactNode }) {
	return <CommandsContext.Provider value={commands}>{children}</CommandsContext.Provider>;
}

const noSubscribe = () => () => {};
const closed = () => false;

export function useSlashCommands({ editorRef, value, singleLine, composing, replace }: {
	editorRef: RefObject<HTMLDivElement | null>;
	value: string;
	singleLine: boolean;
	composing: RefObject<boolean>;
	replace: (source: string, start: number, end: number, text: string) => boolean;
}) {
	const commands = useContext(CommandsContext);
	const controller = useOptionalInteractionLayers();
	const id = useId();
	const menuRef = useRef<HTMLDivElement>(null);
	const [focused, setFocused] = useState(false);
	const [inComposition, setInComposition] = useState(false);
	const available = !singleLine && commands.length > 0;
	const token = available ? /^[ \t]*(\/[a-z]*)[ \t]*$/i.exec(value)?.[1] ?? null : null;
	const [navigation, setNavigation] = useState<{ token: string | null; selectedId?: string; dismissed?: boolean }>({ token });
	if (navigation.token !== token) setNavigation({ token });
	const canInteract = () => {
		const editor = editorRef.current;
		return !!editor && editor.ownerDocument.activeElement === editor && !composing.current && isInteractionScopeEligible(editor, controller);
	};
	const wantsMenu = focused && token !== null && !navigation.dismissed && !inComposition;
	// An overlay can cover a focused editor without an immediate blur.
	const eligible = useSyncExternalStore(wantsMenu && controller ? controller.subscribe : noSubscribe, wantsMenu ? canInteract : closed, closed);
	const prefix = token?.slice(1).toLowerCase();
	const matches = eligible && prefix !== undefined ? commands.filter(command => command.id.startsWith(prefix))
		.map(command => command.disabledWhen && !command.disabled ? { ...command, disabled: command.disabledWhen() } : command) : [];
	const open = matches.length > 0;
	const enabled = matches.filter(command => !command.disabled);
	const first = enabled[0];
	const selected = enabled.find(command => command.id === navigation.selectedId) ?? first;
	const optionId = (command: SlashCommand) => `${id}-${command.id}`;
	const dismiss = () => setNavigation({ token, dismissed: true });
	const replaceToken = (text: string) => {
		if (token === null || !canInteract()) return false;
		const start = value.length - value.trimStart().length;
		return replace(value, start, start + token.length, text);
	};
	const execute = (command: SlashCommand) => {
		if (command.disabled || !canInteract()) return;
		const consume = () => replaceToken("");
		if (command.invoke) command.invoke(consume);
		else if (consume()) command.run();
	};
	const keyHandler = useRef<(event: KeyboardEvent) => boolean>(() => false);
	useLayoutEffect(() => {
		keyHandler.current = event => {
			if (!open || !canInteract() || event.isComposing || event.keyCode === 229) return false;
			const { key } = event;
			const modified = event.ctrlKey || event.metaKey;
			if (key === "Enter" && event.shiftKey && !modified && !event.altKey) { dismiss(); return false; }
			if (key !== "Enter" && (event.shiftKey || modified || event.altKey)) return false;
			if (key !== "ArrowDown" && key !== "ArrowUp" && key !== "Tab" && key !== "Escape" && key !== "Enter") return false;
			event.preventDefault();
			event.stopPropagation();
			if (key === "Escape") {
				controller?.claimEscape(event);
				dismiss();
			} else if (key === "Enter") {
				if (selected && !event.repeat && !event.altKey) execute(selected);
			} else if (key === "Tab") {
				if (selected) replaceToken(`/${selected.id}`);
			} else if (selected) {
				const delta = key === "ArrowDown" ? 1 : -1;
				const index = (enabled.indexOf(selected) + delta + enabled.length) % enabled.length;
				setNavigation({ token, selectedId: enabled[index]!.id });
			}
			return true;
		};
	});
	useLayoutEffect(() => {
		const editor = editorRef.current;
		if (!open || !editor) return;
		const handle = (event: KeyboardEvent) => keyHandler.current(event);
		if (controller) return controller.registerEditorKeys(editor, handle);
		editor.addEventListener("keydown", handle);
		return () => editor.removeEventListener("keydown", handle);
	}, [controller, editorRef, open]);

	const editor = editorRef.current;
	const portal = open && editor ? controller?.getPortalContainer(editor) ?? editor.ownerDocument.body : null;
	useLayoutEffect(() => {
		const menu = menuRef.current;
		const window = editor?.ownerDocument.defaultView;
		if (!portal || !menu || !editor || !window) return;
		const place = () => {
			const rect = editor.getBoundingClientRect();
			const viewport = { width: window.innerWidth, height: window.innerHeight };
			const width = Math.max(0, Math.min(352, viewport.width - 16));
			const left = Math.max(8, Math.min(rect.left, viewport.width - width - 8));
			menu.style.width = `${width}px`;
			const placement = computeMenuPlacement({ top: rect.top, bottom: rect.bottom, left, right: left + width }, viewport, menu.scrollHeight, "up", "left");
			menu.style.top = placement.side === "down" ? `${placement.style.top}px` : "auto";
			menu.style.bottom = placement.side === "up" ? `${placement.style.bottom}px` : "auto";
			menu.style.left = `${left}px`;
			menu.style.maxHeight = `${placement.maxHeight}px`;
			menu.style.visibility = "visible";
		};
		const onScroll = (event: Event) => { if (event.target !== menu) place(); };
		place();
		window.addEventListener("resize", place);
		window.addEventListener("scroll", onScroll, true);
		const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
		observer?.observe(editor);
		return () => {
			window.removeEventListener("resize", place);
			window.removeEventListener("scroll", onScroll, true);
			observer?.disconnect();
		};
	}, [editor, portal, token, matches.length]);
	const selectedOptionId = selected && optionId(selected);
	useLayoutEffect(() => {
		const menu = menuRef.current;
		const option = selectedOptionId && menu?.ownerDocument.getElementById(selectedOptionId);
		if (!menu || !option) return;
		const menuRect = menu.getBoundingClientRect();
		const optionRect = option.getBoundingClientRect();
		if (optionRect.top < menuRect.top) menu.scrollTop += optionRect.top - menuRect.top;
		else if (optionRect.bottom > menuRect.bottom) menu.scrollTop += optionRect.bottom - menuRect.bottom;
	}, [selectedOptionId]);

	return {
		open,
		focus: () => { if (!singleLine) setFocused(true); },
		blur: () => {
			if (!singleLine) setFocused(false);
			if (navigation.dismissed || navigation.selectedId) setNavigation({ token });
		},
		setInComposition: singleLine ? undefined : setInComposition,
		aria: open ? { "aria-controls": id, "aria-expanded": true, "aria-autocomplete": "list" as const, "aria-activedescendant": selectedOptionId } : undefined,
		menu: portal && createPortal(<div
			ref={menuRef} id={id} role="listbox" aria-label="Slash commands"
			className="lh-no-drag overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg"
			style={{ position: "fixed", zIndex: INTERACTION_LAYER_Z_BASE + (controller?.ownerOf(editor)?.order ?? 0) + 1, visibility: "hidden" }}
			onPointerDown={event => { if (event.button === 0) event.preventDefault(); }}
		>
			{matches.map(command => <div key={command.id} id={optionId(command)} role="option"
				aria-selected={command === selected} aria-disabled={command.disabled || undefined}
				className={cn("grid grid-cols-[7rem_1fr] items-baseline gap-2 rounded-md px-2 py-1.5 text-sm",
					command.disabled ? "cursor-default opacity-60" : "cursor-pointer", command === selected && "bg-accent text-accent-foreground")}
				onPointerMove={event => {
					if (event.pointerType === "mouse" && !command.disabled && command !== selected) setNavigation({ token, selectedId: command.id });
				}}
				onClick={() => execute(command)}>
				<span className="font-mono font-medium">/{command.id}</span>
				<span className="text-xs text-muted-foreground">{command.disabled && command.disabledReason ? command.disabledReason : command.description}</span>
			</div>)}
		</div>, portal),
	};
}
