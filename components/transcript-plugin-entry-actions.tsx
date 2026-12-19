"use client";

import { memo, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { PluginSurfaceTarget, PluginTranscriptEntry } from "@/src/core";
import { isInteractionElementVisible } from "./interaction-layers";
import { PluginIcon } from "./plugin-icon";
import type { PluginFrontendManager, TranscriptEntryActionAvailability, TranscriptEntryActionRegistration, TranscriptEntryActionTarget } from "./plugin-manager";
import { bindTranscriptOverflowAction, TRANSCRIPT_QUIET_ACTION_INK, TranscriptEntryActions, type DockOnlyTranscriptAction } from "./transcript-entry-actions";
import { readTranscriptEntryText } from "./transcript-entry-text";
import { Button } from "./ui/button";

export type TranscriptEntryDescriptor = Pick<PluginTranscriptEntry, "id" | "kind" | "author" | "streaming">;
export interface TranscriptPluginActionScope {
	readonly manager: PluginFrontendManager;
	readonly surfaceTarget: PluginSurfaceTarget;
	readonly sessionId: string;
	readonly actions: readonly { registration: TranscriptEntryActionRegistration; fallbackIcon?: string }[];
}

/** A stable row boundary survives adding, removing and repositioning controls.
 * Only actual controls mount the measured rail. */
export const TranscriptRowActions = memo(function TranscriptRowActions({ scope, id, kind, author, streaming, native, dockNeighbor }: {
	scope?: TranscriptPluginActionScope;
	id?: string;
	kind?: PluginTranscriptEntry["kind"];
	author?: PluginTranscriptEntry["author"];
	streaming?: boolean;
	native?: ReactNode;
	dockNeighbor?: DockOnlyTranscriptAction;
}) {
	const { surfaceTarget, sessionId } = scope ?? {};
	const entry = useMemo((): PluginTranscriptEntry | undefined => id && kind && sessionId ? { id, kind, author, sessionId, streaming: !!streaming } : undefined,
		[id, kind, author, sessionId, streaming]);
	const committed = useRef(entry);
	useLayoutEffect(() => { committed.current = entry; }, [entry]);
	const [mounted, setMounted] = useState<TranscriptEntryActionTarget>();
	useLayoutEffect(() => {
		if (!id || !sessionId || !surfaceTarget) return;
		const life = new AbortController();
		setMounted({ id, sessionId, surfaceTarget, signal: life.signal, readEntry: () => committed.current });
		return () => life.abort();
	}, [id, sessionId, surfaceTarget]);
	const target = mounted?.surfaceTarget === surfaceTarget && mounted?.sessionId === sessionId && mounted?.id === id && !mounted?.signal.aborted ? mounted : undefined;
	const cache = useMemo(() => new Map<TranscriptEntryActionRegistration, TranscriptEntryActionAvailability | null>(), [scope, target, entry]);
	const [, invalidate] = useState(0);
	useLayoutEffect(() => {
		if (!target || !scope) return;
		const subscriptions = scope.actions.map(({ registration }) => registration.subscribe(target.id, () => {
			cache.delete(registration);
			invalidate(revision => revision + 1);
		}));
		return () => { for (const unsubscribe of subscriptions) unsubscribe(); };
	}, [cache, scope, target]);
	const plugins = scope && target && entry ? scope.actions.flatMap(({ registration, fallbackIcon }) => {
		if (!cache.has(registration)) cache.set(registration, scope.manager.transcriptEntryActionAvailability(registration, target, entry));
		const button = cache.get(registration);
		return button ? [<TranscriptPluginButton key={registration.key} registration={registration} target={target}
			manager={scope.manager} button={button} icon={button.icon ?? fallbackIcon} />] : [];
	}) : [];
	return native || plugins.length ? <TranscriptEntryActions dockNeighbor={plugins.length ? dockNeighbor : undefined}>{native}{plugins}</TranscriptEntryActions> : null;
});

function TranscriptPluginButton({ registration, target, manager, button, icon }: {
	registration: TranscriptEntryActionRegistration;
	target: TranscriptEntryActionTarget;
	manager: PluginFrontendManager;
	button: TranscriptEntryActionAvailability;
	icon?: string;
}) {
	const ref = useRef<HTMLButtonElement>(null);
	const invoke = useMemo(() => (origin: HTMLButtonElement, anchor?: HTMLButtonElement) => {
		const direct = ref.current;
		const row = direct?.closest<HTMLElement>(".lh-transcript-action-entry");
		if (!direct || !row) return false;
		return manager.tryRunTranscriptEntryAction(registration, target, {
			isEligible(boundary) {
				if (!direct.isConnected || !boundary.body.contains(row) || !row.contains(direct) || direct.disabled) return false;
				if (!boundary.controller.isElementEligible(origin)) return false;
				if (!anchor) return origin === direct;
				const popup = boundary.controller.ownerOf(origin);
				return isInteractionElementVisible(anchor) && row.contains(anchor) && popup?.kind === "popup" && popup.anchorRef?.current === anchor;
			},
			readText: () => target.readEntry()?.kind === "message" ? readTranscriptEntryText(row) : undefined,
		});
	}, [registration, target, manager]);
	useLayoutEffect(() => {
		const node = ref.current;
		if (node) return bindTranscriptOverflowAction(node, invoke);
	}, [invoke]);
	return <Button ref={ref} type="button" variant="ghost" size="icon-xs" aria-label={button.label} title={button.label}
		disabled={button.disabled || button.busy} className={TRANSCRIPT_QUIET_ACTION_INK}
		data-transcript-plugin-action="" onClick={event => { invoke(event.currentTarget); }}>
		<PluginIcon name={icon} className="size-3.5" />
	</Button>;
}
