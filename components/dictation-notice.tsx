"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { XIcon } from "lucide-react";
import { useT } from "@/components/i18n";
import type { Dictation, DictationSetupRequest } from "@/components/dictation";
import { DictationSetupDialog } from "@/components/dictation-setup-dialog";
import { useOptionalInteractionLayers, type InteractionLayersController, type LayerId } from "@/components/interaction-layers";
import { isInteractionScopeEligible } from "@/components/plugin-input-focus";

const SCOPE = "[data-dictation-scope]";
const INPUT = '[data-file-path-input], textarea, [role="textbox"]';
const MIC = '[data-testid="dictation-toggle"], [data-testid="side-dictation-toggle"]';

function inputFor(scope: HTMLElement, layers: InteractionLayersController | null | undefined) {
	const focusRoot = scope.getRootNode() as Document | ShadowRoot;
	const active = focusRoot.activeElement;
	const candidates = [active?.matches(INPUT) ? active as HTMLElement : null,
		...scope.querySelectorAll<HTMLElement>(INPUT), ...scope.querySelectorAll<HTMLElement>(MIC)];
	return candidates.find(node => node?.closest(SCOPE) === scope && isInteractionScopeEligible(node, layers)) ?? undefined;
}

/** Feedback lives in the initiating input. Only missing setup can open a
 * dialog, and only if the asynchronous attempt hasn't lost focus authority. */
export function DictationNotice({ error, setupRequest, clearError }: Pick<Dictation, "error" | "setupRequest" | "clearError">) {
	const t = useT();
	const anchor = useRef<HTMLDivElement>(null);
	const layers = useOptionalInteractionLayers();
	const [offer, setOffer] = useState<{ request: DictationSetupRequest; ownerId: LayerId | null; input?: HTMLElement } | null>(null);
	useLayoutEffect(() => {
		if (!setupRequest) { setOffer(null); return; }
		if (offer?.request === setupRequest) return;
		const scope = anchor.current?.closest<HTMLElement>(SCOPE);
		if (!layers || !scope || layers.getFocusRevision() !== setupRequest.focusRevision || !isInteractionScopeEligible(scope, layers)) {
			clearError();
			return;
		}
		setOffer({ request: setupRequest, ownerId: layers.ownerOf(scope)?.id ?? null, input: inputFor(scope, layers) });
	}, [clearError, layers, offer, setupRequest]);

	if (!error) return null;
	if (setupRequest) return <div ref={anchor} className="contents">
		{offer?.request === setupRequest && <DictationSetupDialog ownerId={offer.ownerId} returnFocusTarget={offer.input} onClose={clearError} />}
	</div>;

	return <div ref={anchor} data-testid="dictation-error-notice"
		className="pointer-events-auto mx-auto mb-2 flex w-fit max-w-full items-center gap-2 rounded-lg border border-border bg-card px-2 py-1 font-ui text-xs">
		<p role="alert" className="min-w-0 text-destructive [overflow-wrap:anywhere]">{error}</p>
		<button type="button" aria-label={t("dictation.dismissNotice")} data-testid="dictation-notice-dismiss"
			onKeyDown={event => {
				if (!event.altKey && !event.ctrlKey && !event.metaKey && (event.key === "Enter" || event.key === " ")) event.stopPropagation();
			}}
			onClick={() => {
				const scope = anchor.current?.closest<HTMLElement>(SCOPE);
				if (scope && anchor.current?.contains(scope.ownerDocument.activeElement)) inputFor(scope, layers)?.focus();
				clearError();
			}}
			className="flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
			<XIcon aria-hidden className="size-3" />
		</button>
	</div>;
}
