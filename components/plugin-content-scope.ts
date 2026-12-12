// A portaled content node is not necessarily a descendant of its widget's
// store target. Record the exact mount so its child overlays expire with it.
const contentScopes = new WeakMap<HTMLElement, AbortSignal>();

export function bindPluginContentScope(container: HTMLElement, signal: AbortSignal) {
	contentScopes.set(container, signal);
	return () => { if (contentScopes.get(container) === signal) contentScopes.delete(container); };
}

export function anchorContentScope(anchor: HTMLElement) {
	for (let element: HTMLElement | null = anchor; element; element = element.parentElement) {
		const signal = contentScopes.get(element);
		if (signal) return signal;
	}
}
