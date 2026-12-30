"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { EllipsisIcon, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MenuShell } from "./menu-shell";
import { useInteractionLayers } from "./interaction-layers";
import { rootRem } from "./question-layout";
import { fitRightPanelTabs, NATIVE_SIDE_PANEL, type RightPanelEntry, type RightPanelState } from "./right-panel-state";
import { translateEn, useT, type Translate } from "./i18n";

// The native tab keeps its own wording (sideThread anchor); plugin tabs get
// the generic "Close {title}" template. Pure helper: the optional translate
// parameter defaults to EN, the component injects the hook's t.
const labelForClose = (entry: RightPanelEntry, translate: Translate = translateEn) =>
	entry.id === NATIVE_SIDE_PANEL ? translate("sideThread.closeConversation") : translate("rightPanel.closeTab", { title: entry.title });
interface Layout { available: number; rem: number; natural: number[] }
const initialLayout: Layout = { available: Infinity, rem: 16, natural: [] };

/** The active tab never overflows. Other entries retain their original order
 * and mounted content; the More menu is just another way to select one. */
export function RightPanelTabs({ state, entries, active }: { state: RightPanelState; entries: readonly RightPanelEntry[]; active: string | null }) {
	const t = useT();
	const interaction = useInteractionLayers();
	const strip = useRef<HTMLDivElement>(null);
	const probes = useRef<HTMLDivElement>(null);
	const more = useRef<HTMLButtonElement>(null);
	const [menuOpen, setMenuOpen] = useState(false);
	const [layout, setLayout] = useState(initialLayout);
	const last = useRef(layout);
	const ids = entries.map(entry => entry.id);
	const signature = JSON.stringify(entries.map(entry => [entry.id, entry.title]));
	const fit = fitRightPanelTabs(ids, active, layout.available, layout.rem, layout.natural);
	useLayoutEffect(() => {
		const element = strip.current, probe = probes.current;
		if (!element || !probe) return;
		let live = true;
		const measure = () => {
			if (!live) return;
			const available = element.clientWidth;
			if (!(available > 0)) return; // no measurable layout yet
			const rem = rootRem(element.ownerDocument);
			const natural = Array.from(probe.children, child => child.getBoundingClientRect().width);
			const old = last.current;
			if (old.available === available && old.rem === rem && natural.length === old.natural.length && natural.every((n, i) => n === old.natural[i])) return;
			const before = fitRightPanelTabs(ids, active, old.available, old.rem, old.natural);
			const after = fitRightPanelTabs(ids, active, available, rem, natural);
			if (before.hidden.join("\0") !== after.hidden.join("\0")) {
				const focused = element.ownerDocument.activeElement;
				const focusedId = (focused as Element | null)?.closest?.<HTMLElement>("[data-right-panel-tab-slot]")?.dataset.rightPanelTabSlot;
				const menu = interaction.getSnapshot().some(layer => layer.anchorRef?.current === more.current && !!more.current);
				if ((focusedId && !after.visible.has(focusedId)) || menu || (focused === more.current && !after.hidden.length)) state.retireHeaderFocus();
			}
			last.current = { available, rem, natural };
			setLayout(last.current);
		};
		measure();
		const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
		observer?.observe(element); observer?.observe(probe);
		for (const child of probe.children) observer?.observe(child);
		window.addEventListener("resize", measure);
		void element.ownerDocument.fonts?.ready.then(measure);
		return () => { live = false; observer?.disconnect(); window.removeEventListener("resize", measure); };
	}, [state, interaction, signature, active]);
	useLayoutEffect(() => { state.completeTabFocus(); });
	useEffect(() => { if (!fit.hidden.length) setMenuOpen(false); }, [fit.hidden.length]);
	useEffect(() => {
		const trigger = more.current;
		if (!menuOpen || !trigger) return;
		const dismiss = (event: PointerEvent) => {
			// Match the site-owned overflow dismissal policy, but resolve its
			// exact panel origin rather than a newer unrelated main cover.
			const popup = interaction.getTopLayerFor(trigger);
			if (popup?.kind !== "popup" || popup.anchorRef?.current !== trigger || !interaction.isElementEligible(popup.rootRef.current)) return;
			const target = event.target as Node;
			if (!trigger.contains(target) && !popup.rootRef.current?.contains(target)) interaction.requestClose(popup.id, "outside");
		};
		const doc = trigger.ownerDocument;
		doc.addEventListener("pointerdown", dismiss);
		return () => doc.removeEventListener("pointerdown", dismiss);
	}, [menuOpen, interaction]);
	return <div ref={strip} data-right-panel-tab-strip="" className="relative flex min-w-0 flex-1 items-center gap-1">
		{/* Off-flow text probes include the optional X allowance; hover does
		    not alter any measurement or a tab's allocated outer width. */}
		<div ref={probes} aria-hidden="true" className="pointer-events-none invisible fixed left-0 top-0 flex w-max">
			{entries.map(entry => <span key={entry.id} className="whitespace-nowrap px-2 pr-8 text-xs">{entry.title}</span>)}
		</div>
		<div role="tablist" aria-label={t("rightPanel.tabsAria")} className="flex min-w-0 flex-1 items-center gap-1 overflow-clip">
			{entries.map((entry, index) => {
				const selected = active === entry.id, reserve = selected || fit.reserveInactive;
				return <div key={entry.id} role="presentation" hidden={!fit.visible.has(entry.id)} data-right-panel-tab-slot={entry.id}
					className={`group relative h-9 min-w-0 max-w-48 shrink overflow-hidden rounded-md transition-colors ${selected ? "bg-accent/70 text-foreground hover:bg-accent" : "text-muted-foreground hover:bg-accent hover:text-foreground focus-within:bg-accent focus-within:text-foreground"}`}
					style={{ minWidth: fit.minWidth }}>
					<span aria-hidden="true" className={`invisible block whitespace-nowrap px-2 text-xs ${reserve ? "pr-8" : ""}`}>{entry.title}</span>
					<button id={`${state.region.id}-tab-${entry.id}`} role="tab" aria-selected={selected} aria-controls={entry.root.id}
						aria-keyshortcuts={entry.focusContent ? "ArrowDown" : undefined} data-right-panel-tab={entry.id} tabIndex={selected ? 0 : -1} type="button" title={entry.title}
						className={`absolute inset-0 flex min-w-0 items-center rounded-md px-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50 ${reserve ? "pr-8" : "group-hover:pr-8 group-focus-within:pr-8"}`}
						onClick={() => state.select(entry.id)} onKeyDown={event => {
							if (selected && event.key === "ArrowDown" && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && entry.focusContent?.()) {
								event.preventDefault(); event.stopPropagation();
								return;
							}
							// Modified arrows belong to the app's shortcuts.
							if (event.altKey || event.ctrlKey || event.metaKey) return;
							const count = entries.length;
							const next = event.key === "ArrowLeft" ? (index + count - 1) % count : event.key === "ArrowRight" ? (index + 1) % count : event.key === "Home" ? 0 : event.key === "End" ? count - 1 : -1;
							if (next < 0) return;
							event.preventDefault(); event.stopPropagation(); state.select(entries[next]!.id, true);
						}}><span className="min-w-0 truncate">{entry.title}</span></button>
					<button type="button" aria-label={labelForClose(entry, t)} title={t("sideThread.close")} data-right-panel-tab-close={entry.id}
						className={`absolute right-1 top-1/2 flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-current transition-[opacity,background-color] hover:bg-muted-foreground/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 ${selected ? "" : "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100"}`}
						onClick={entry.close}><X className="size-3.5" aria-hidden="true" /></button>
				</div>;
			})}
		</div>
		{fit.hidden.length > 0 && <>
			<Button ref={more} type="button" size="icon" variant="ghost" data-right-panel-more="" aria-label={t("rightPanel.moreTabsAria")} title={t("rightPanel.moreTabsAria")}
				aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(open => !open)}><EllipsisIcon className="size-4" aria-hidden="true" /></Button>
			{menuOpen && <MenuShell anchorRef={more} preferredSide="down" align="right" testid="right-panel-more-menu" menuClass="lh-no-drag w-64 rounded-xl border border-border bg-popover p-1 shadow-lg"
				onClose={reason => { setMenuOpen(false); if (reason === "escape") more.current?.focus(); return "closed"; }}>
				<div role="menu" aria-label={t("rightPanel.moreTabsAria")}>
					{entries.filter(entry => !fit.visible.has(entry.id)).map(entry => <button key={entry.id} type="button" role="menuitem" title={entry.title}
						className="flex w-full min-w-0 items-center rounded-md px-2 py-2 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
						onClick={() => { setMenuOpen(false); state.select(entry.id, true); }}><span className="min-w-0 truncate">{entry.title}</span></button>)}
				</div>
			</MenuShell>}
		</>}
	</div>;
}
