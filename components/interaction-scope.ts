"use client";

import { isInteractionElementVisible, type InteractionLayersController } from "./interaction-layers";

/** Strict command scope: covered/hidden fields never receive Find, Enter or Tab. */
export function isInteractionScopeEligible(scope: HTMLElement | null, controller: InteractionLayersController): boolean {
	if (!isInteractionElementVisible(scope)) return false;
	if (!controller.isElementEligible(scope)) return false;
	const foreground = controller.getTopLayer();
	// Content views retain sidebar pointer access, but own content-area keys.
	if (foreground?.kind === "view") {
		const owner = controller.ownerOf(scope);
		if (!owner || !controller.belongsTo(owner.id, foreground.id)) return false;
	}
	return true;
}

// Only model/thinking commands may address their own popup's origin.
export function isInputShortcutScopeEligible(scope: HTMLElement | null, controller: InteractionLayersController): boolean {
	return isInteractionScopeEligible(scope, controller) || controller.isPopupOrigin(scope);
}
