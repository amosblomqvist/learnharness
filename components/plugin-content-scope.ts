import { parentThroughShadow } from "./focus-origin";

// A portaled content node is not necessarily a descendant of its widget's
// store target. Record the exact mount so its child overlays expire with it.
interface PluginMountScope { signal: AbortSignal; activation: AbortSignal; ownsAnchors: boolean; registration?: AbortSignal }
const contentScopes = new WeakMap<HTMLElement, PluginMountScope>();

export function bindPluginContentScope(container: HTMLElement, signal: AbortSignal, activation: AbortSignal, ownsAnchors = true, registration?: AbortSignal) {
	const scope = { signal, activation, ownsAnchors, registration };
	contentScopes.set(container, scope);
	return () => { if (contentScopes.get(container) === scope) contentScopes.delete(container); };
}

export function pluginMountScope(node: HTMLElement) {
	for (let element: HTMLElement | null = node; element; element = element.parentElement) {
		const scope = contentScopes.get(element);
		if (scope) return scope;
	}
}

export function anchorContentScope(anchor: HTMLElement) {
	for (let element: HTMLElement | null = anchor; element; element = element.parentElement) {
		const scope = contentScopes.get(element);
		if (scope?.ownsAnchors) return scope.signal;
	}
}

/** For a control mounted directly in a top-bar item, also in a shadow root there. The host
 * remounts the item to move it between the bar and More, so `mount` can end long before
 * the item's `registration`. */
export function topBarItemScope(anchor: HTMLElement) {
	for (let element: Element | null = anchor; element; element = parentThroughShadow(element)) {
		const scope = contentScopes.get(element as HTMLElement);
		if (scope?.ownsAnchors) return scope.registration && { mount: scope.signal, registration: scope.registration };
	}
}
