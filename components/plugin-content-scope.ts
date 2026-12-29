// A portaled content node is not necessarily a descendant of its widget's
// store target. Record the exact mount so its child overlays expire with it.
interface PluginMountScope { signal: AbortSignal; activation: AbortSignal; ownsAnchors: boolean }
const contentScopes = new WeakMap<HTMLElement, PluginMountScope>();

export function bindPluginContentScope(container: HTMLElement, signal: AbortSignal, activation: AbortSignal, ownsAnchors = true) {
	const scope = { signal, activation, ownsAnchors };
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
