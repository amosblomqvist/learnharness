/** Ref callback for `.lh-fade-x` scrollers: sets `data-overflow-x="true"` only
 *  while the content is wider than the box. Rechecks on resize of the scroller
 *  or a child, and when the subtree changes. */
export function overflowXRef(el: HTMLElement | null) {
	if (!el) return;
	const check = () => {
		const over = el.scrollWidth > el.clientWidth;
		if (over === el.hasAttribute("data-overflow-x")) return;
		if (over) el.setAttribute("data-overflow-x", "true");
		else el.removeAttribute("data-overflow-x");
	};
	const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(check);
	const observe = () => {
		resize?.observe(el);
		for (const child of el.children) resize?.observe(child);
		check();
	};
	const mutation = typeof MutationObserver === "undefined" ? null : new MutationObserver(observe);
	mutation?.observe(el, { childList: true, subtree: true, characterData: true });
	observe();
	return () => {
		resize?.disconnect();
		mutation?.disconnect();
	};
}
