/** Ref callback for `.lh-fade-x` scrollers: sets `data-fade-start="true"` while
 *  content is hidden before the viewport and `data-fade-end="true"` while it is
 *  hidden after it. Rechecks on scroll, on resize of the scroller or a child,
 *  and when the subtree changes. LTR only. */
export function overflowXRef(el: HTMLElement | null) {
	if (!el) return;
	const set = (name: string, on: boolean) => {
		if (on === el.hasAttribute(name)) return;
		if (on) el.setAttribute(name, "true");
		else el.removeAttribute(name);
	};
	const check = () => {
		set("data-fade-start", el.scrollLeft > 1);
		set("data-fade-end", el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
	};
	const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(check);
	const observe = () => {
		resize?.observe(el);
		for (const child of el.children) resize?.observe(child);
		check();
	};
	const mutation = typeof MutationObserver === "undefined" ? null : new MutationObserver(observe);
	mutation?.observe(el, { childList: true, subtree: true, characterData: true });
	el.addEventListener("scroll", check, { passive: true });
	observe();
	return () => {
		el.removeEventListener("scroll", check);
		resize?.disconnect();
		mutation?.disconnect();
	};
}
