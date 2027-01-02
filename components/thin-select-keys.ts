import type { InteractionLayersController } from "./interaction-layers";

const triggers = new WeakSet<HTMLElement>();

export function registerThinSelectTrigger(trigger: HTMLButtonElement): () => void {
	triggers.add(trigger);
	return () => { triggers.delete(trigger); };
}

/** A focused dropdown keeps activation and navigation keys out of a live
 * dock. This is not a global shortcut claim and never claims Tab. */
export function isFocusedThinSelectKey(event: KeyboardEvent, controller: InteractionLayersController | null): boolean {
	const target = event.target;
	if (!(target instanceof HTMLElement) || target.ownerDocument.activeElement !== target) return false;
	if (event.key !== "Enter" && event.key !== " " && !/^(?:[0-9]|Arrow(?:Up|Down|Left|Right))$/.test(event.key)) return false;
	if (triggers.has(target)) return true;
	const owner = controller?.ownerOf(target);
	const trigger = owner?.kind === "popup" ? owner.anchorRef?.current : null;
	return !!trigger && triggers.has(trigger);
}
