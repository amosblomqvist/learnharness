"use client";

import { Children, useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react";
import { EllipsisIcon } from "lucide-react";
import { PluginIcon } from "@/components/plugin-icon";
import type { PluginAction, PluginActionContext, PluginSurfaceTarget } from "@/src/core";
import type { FrontendPlugin, RegisteredTopBarItem } from "@/components/plugin-manager";
import { AnchoredPopover } from "./anchored-popover";
import { findCurrentSurfaceBoundary, findSurfaceBoundary, type SurfaceBoundary } from "./plugin-surface-targets";
import { usePlugins } from "@/components/plugins";
import { useSidebar } from "@/components/sidebar";
import { useInteractionLayers } from "@/components/interaction-layers";
import { MenuShell } from "@/components/menu-shell";
import { Hint } from "@/components/ui/hint";
import { sanitizePluginSvg } from "@/lib/sanitize-plugin-svg";

export interface PlacedPluginAction {
	key: string;
	pluginId: string;
	pluginIcon?: string;
	action: PluginAction;
	busy: boolean;
	iconOnlyInTopBar: boolean;
}

/** Registration is not placement. View targets always belong to the placing plugin. */
export function placedPluginActions(plugins: readonly FrontendPlugin[], context: PluginActionContext): PlacedPluginAction[] {
	return plugins.flatMap(plugin => {
		if (!plugin.info.enabled || plugin.phase !== "active") return [];
		return plugin.placements.flatMap(placement => {
			if (placement.location !== context.placement) return [];
			if (placement.location === "top-bar") {
				if (context.placement !== "top-bar") return [];
				if (context.surface === "session" && !placement.sessions?.includes(context.kind)) return [];
				if (context.surface === "plugin-view" && (context.pluginId !== plugin.info.id || !placement.views?.includes(context.viewId))) return [];
			}
			const action = plugin.actions.find(item => item.id === placement.actionId);
			return action ? [{ key: `${plugin.info.id}/${placement.id}`, pluginId: plugin.info.id, pluginIcon: plugin.info.manifest?.icon,
				action, busy: plugin.actionBusy.includes(action.id), iconOnlyInTopBar: placement.location === "top-bar" && placement.iconOnly === true }] : [];
		});
	});
}

type TopBarContext = Extract<PluginActionContext, { placement: "top-bar" }>;

export function placedPluginTopBarItems(plugins: readonly FrontendPlugin[], context: TopBarContext): RegisteredTopBarItem[] {
	return plugins.flatMap(plugin => !plugin.info.enabled || plugin.phase !== "active" ? [] :
		(plugin.topBarItems ?? []).filter(item => context.surface === "session" ? item.sessions.includes(context.kind) :
			context.pluginId === plugin.info.id && item.views.includes(context.viewId)));
}

export function pluginActionDisabled(action: PluginAction, context: PluginActionContext): boolean {
	// Plugin callbacks are trusted, but a broken predicate must not break host chrome.
	try { return typeof action.disabled === "function" ? action.disabled(context) : action.disabled === true; }
	catch { return true; }
}

function ActionIcon({ item }: { item: PlacedPluginAction }) {
	const sanitized = item.action.icon ? sanitizePluginSvg(item.action.icon) : null;
	return sanitized
		? <span aria-hidden="true" className="inline-flex size-4 shrink-0 items-center justify-center [&>svg]:size-full" dangerouslySetInnerHTML={{ __html: sanitized }} />
		: <PluginIcon name={item.pluginIcon} className="size-4 shrink-0" />;
}

function ActionButton({ item, context, captureContext, className, iconOnly = false, menuItem = false, onRun }: {
	item: PlacedPluginAction;
	context: PluginActionContext;
	captureContext?: () => PluginActionContext | undefined;
	className: string;
	iconOnly?: boolean;
	menuItem?: boolean;
	onRun?: () => void;
}) {
	const { manager } = usePlugins();
	return <Hint label={item.action.name} side={context.placement === "graph" ? "right" : "bottom"}>
		<button type="button" role={menuItem ? "menuitem" : undefined} data-plugin-action={item.key} title={item.action.name} aria-label={item.action.name}
			disabled={item.busy || pluginActionDisabled(item.action, context)} aria-busy={item.busy || undefined}
			className={`${className} disabled:pointer-events-none disabled:opacity-40`}
			onClick={() => { void manager?.runAction(item.pluginId, item.action, () => { const captured = captureContext ? captureContext() : context; if (captured) onRun?.(); return captured; }); }}>
			<ActionIcon item={item} />
			{!iconOnly && <span className="min-w-0 truncate">{item.action.name}</span>}
		</button>
	</Hint>;
}

const SIDEBAR_CONTEXT = { placement: "sidebar", surface: "sidebar" } as const;
const GRAPH_CONTEXT = { placement: "graph", surface: "graph" } as const;
const SIDEBAR_BUTTON = "flex min-w-0 w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-xs uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground";
const TOP_BUTTON = "flex h-9 min-w-0 max-w-48 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground";
const topButtonClass = (item: PlacedPluginAction) => item.iconOnlyInTopBar ? `${TOP_BUTTON} w-9 justify-center` : TOP_BUTTON;

/** Core teaching/practice children lead the same row-major grid as placed actions. */
export function PluginSidebarActions({ children }: { children: ReactNode }) {
	const { snapshot } = usePlugins();
	const actions = placedPluginActions(snapshot.plugins, SIDEBAR_CONTEXT);
	const count = Children.count(children) + actions.length;
	return <div data-testid="sidebar-actions" className={`lh-plugin-scroll mx-3 mb-2 grid max-h-[10.25rem] shrink-0 gap-1.5 overflow-y-auto ${count >= 6 ? "grid-cols-2" : "grid-cols-1"}`}>
		{children}
		{actions.map(item => <ActionButton key={item.key} item={item} context={SIDEBAR_CONTEXT} className={SIDEBAR_BUTTON} />)}
	</div>;
}

export function PluginGraphActions({ folderFilterVisible = false }: { folderFilterVisible?: boolean }) {
	const { snapshot } = usePlugins();
	const { open } = useSidebar();
	const actions = placedPluginActions(snapshot.plugins, GRAPH_CONTEXT);
	if (!actions.length) return null;
	// Only buttons intercept canvas input. Wheel events over a button still
	// bubble to this scroll container; transparent gaps target the canvas.
	// Reserve the header's h-9 control + top-2 inset when the filter is
	// mounted. With the sidebar closed, reserve the toggle/native lights
	// instead and keep the rail on the far left, independent of the filter.
	return <div data-testid="plugin-graph-actions" aria-label="Plugin graph actions"
		className={`lh-plugin-scroll lh-no-drag pointer-events-none absolute bottom-0 left-0 z-10 flex w-[3.25rem] flex-col gap-2 overflow-y-auto p-2 ${open ? (folderFilterVisible ? "top-11" : "top-0") : "lh-plugin-graph-closed top-11"}`}>
		{actions.map(item => <ActionButton key={item.key} item={item} context={GRAPH_CONTEXT} iconOnly
			className="pointer-events-auto flex size-9 shrink-0 items-center justify-center rounded-xl border bg-card/85 text-muted-foreground shadow-lg backdrop-blur transition-colors hover:bg-accent hover:text-foreground" />)}
	</div>;
}

/** Count whole buttons only; reserve the overflow trigger whenever any do not fit. */
export function fitPluginTopBarActions(widths: readonly number[], available: number, gap = 4, trigger = 36): number {
	const all = widths.reduce((sum, width) => sum + width, 0) + Math.max(0, widths.length - 1) * gap;
	if (all <= available) return widths.length;
	let used = trigger, count = 0;
	for (const width of widths) {
		if (used + gap + width > available) break;
		used += gap + width; count++;
	}
	return count;
}

export function hasTopBarSessionPlacement(plugins: readonly FrontendPlugin[]): boolean {
	for (const plugin of plugins) {
		if (!plugin.info.enabled || plugin.phase !== "active") continue;
		for (const placement of plugin.placements) {
			if (
				placement.location === "top-bar" &&
				(placement.sessions?.length ?? 0) > 0 &&
				plugin.actions.some(action => action.id === placement.actionId)
			) {
				return true;
			}
		}
		if ((plugin.topBarItems ?? []).some(item => item.sessions.length > 0)) {
			return true;
		}
	}
	return false;
}

/** Draft notifications refresh action predicates, not the owning session transcript. */
export function PluginSessionTopBarActions({ readContext, captureContext, refreshRef }: {
	readContext: () => Extract<PluginActionContext, { placement: "top-bar"; surface: "session" }> | undefined;
	captureContext: () => PluginActionContext | undefined;
	refreshRef: RefObject<(() => void) | null>;
}) {
	const { snapshot } = usePlugins();
	const [, refresh] = useState(0);
	useLayoutEffect(() => {
		const notify = () => refresh(value => value + 1);
		refreshRef.current = notify;
		return () => { if (refreshRef.current === notify) refreshRef.current = null; };
	}, [refreshRef]);
	if (!hasTopBarSessionPlacement(snapshot.plugins)) return null;
	// Avoid passing `{ get view() }` directly as a React prop to prevent React dev
	// prop-diffing from eagerly invoking capturePluginSessionView when unnecessary.
	return <PluginTopBarActionsBody readContext={readContext} captureContext={captureContext} />;
}

const OVERFLOW_ACTION = "flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-2 text-left text-xs text-muted-foreground hover:bg-accent hover:text-foreground";
const LOCAL_CONTROL_KEYS = /^(?:[0-9 ]|Arrow(?:Up|Down|Left|Right)|Home|End)$/;

function TopBarMount({ item, page, readContext }: { item: RegisteredTopBarItem; page: SurfaceBoundary; readContext: () => TopBarContext | undefined }) {
	const container = useRef<HTMLDivElement>(null);
	const latest = useRef(readContext);
	latest.current = readContext;
	const [error, setError] = useState<string>();
	useLayoutEffect(() => {
		const root = container.current!;
		setError(undefined);
		const off = item.mount(root, page, () => latest.current(), setError);
		// The native bubble path identifies the original custom-control origin,
		// even if a leaf handler already blurred. Preserve leaf handlers and
		// browser defaults without sending the key on to a native question.
		const local = (event: KeyboardEvent) => {
			if (event.altKey || event.ctrlKey || event.metaKey) return;
			if (event.key === "Enter" || LOCAL_CONTROL_KEYS.test(event.key)) event.stopPropagation();
		};
		root.addEventListener("keydown", local);
		return () => { root.removeEventListener("keydown", local); off(); };
	}, [item, page]);
	return <div data-plugin-top-bar-item={item.key} role="group" aria-label={item.label} className="relative flex max-w-full shrink-0 items-center overflow-hidden"
		style={{ width: item.width, height: 36 }}>
		<div ref={container} className="flex min-w-0 flex-1 items-center" />
		{error && <span role="status" title={error} className="truncate text-xs text-destructive">{item.label}: unavailable</span>}
	</div>;
}

/** A mixed panel is not a menu. Maintain row navigation only on the
 * standard actions themselves; nothing walks or intercepts custom controls. */
function walkOverflowActions(event: ReactKeyboardEvent<HTMLDivElement>) {
	if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
	const key = event.key;
	if (key !== "ArrowDown" && key !== "ArrowUp" && key !== "Home" && key !== "End") return;
	const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button[data-plugin-action]:not([disabled])")];
	const index = buttons.indexOf(event.target as HTMLButtonElement);
	if (index < 0) return;
	const next = key === "Home" ? 0 : key === "End" ? buttons.length - 1 : (index + (key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
	event.preventDefault();
	buttons[next]?.focus();
}

export function PluginTopBarActions({ context, captureContext, surfaceTarget }: { context: TopBarContext; captureContext?: () => PluginActionContext | undefined; surfaceTarget?: PluginSurfaceTarget }) {
	const contextRef = useRef(context);
	contextRef.current = context;
	const readContext = useCallback(() => contextRef.current, []);
	return <PluginTopBarActionsBody readContext={readContext} captureContext={captureContext} surfaceTarget={surfaceTarget} />;
}

function PluginTopBarActionsBody({ readContext, captureContext, surfaceTarget }: {
	readContext: () => TopBarContext | undefined;
	captureContext?: () => PluginActionContext | undefined;
	surfaceTarget?: PluginSurfaceTarget;
}) {
	const { snapshot } = usePlugins();
	const context = readContext();
	const actions = context ? placedPluginActions(snapshot.plugins, context) : [];
	const page = context ? findSurfaceBoundary(context.surface === "session" ? context.surfaceTarget : surfaceTarget) : undefined;
	const items = context && page ? placedPluginTopBarItems(snapshot.plugins, context) : [];
	const readItemContext = () => {
		if (!context || !page || findCurrentSurfaceBoundary(page.frame.ownerDocument) !== page) return;
		const value = captureContext ? captureContext() : context;
		if (value?.placement !== "top-bar" || (value.surface === "session" && value.surfaceTarget !== page.target)) return;
		return { ...value }; // Detach the outer context and force any lazy session snapshot now.
	};
	const root = useRef<HTMLDivElement>(null);
	const probes = useRef<HTMLDivElement>(null);
	const trigger = useRef<HTMLButtonElement>(null);
	const [visible, setVisible] = useState(0);
	const [menuOpen, setMenuOpen] = useState(false);
	const interactions = useInteractionLayers();
	const actionCount = Math.min(visible, actions.length);
	const itemCount = Math.max(0, visible - actions.length);
	const excess = actions.slice(actionCount);
	const extraItems = items.slice(itemCount);
	const mixed = extraItems.length > 0;
	const hasOverflow = excess.length > 0 || mixed;
	const signature = JSON.stringify([actions.map(item => [item.key, item.iconOnlyInTopBar ? null : item.action.name]), items.map(item => [item.key, item.width])]);
	const itemWidths = useRef<number[]>([]);
	itemWidths.current = items.map(item => item.width);

	useLayoutEffect(() => {
		const host = root.current;
		const header = host?.closest("header");
		if (!host || !header || !probes.current) return;
		const flow = host.parentElement?.hasAttribute("data-top-bar-flow") ? host.parentElement : null;
		const reveal = header.querySelector<HTMLElement>(":scope > [data-right-panel-reveal]");
		let active = true;
		const measure = () => {
			if (!active || !probes.current) return;
			// The companion's visible reveal reserves its own slot outside a
			// bounded chrome rail. Otherwise that rail is display:contents.
			const layout = flow && reveal && !reveal.hidden ? flow : header;
			const style = getComputedStyle(layout);
			const siblings = Array.from((flow ?? header).children).filter(child => child !== host && !(child as HTMLElement).hidden) as HTMLElement[];
			const gap = parseFloat(style.columnGap) || 0;
			let available = layout.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0) - gap * siblings.length;
			let title: HTMLElement | undefined;
			for (const sibling of siblings) {
				if (sibling.hasAttribute("data-plugin-chrome-title")) { title = sibling; continue; }
				const css = getComputedStyle(sibling);
				const width = Number(css.flexGrow) > 0 ? parseFloat(css.minWidth) || 0 : sibling.getBoundingClientRect().width;
				available -= width + (parseFloat(css.marginLeft) || 0) + (parseFloat(css.marginRight) || 0);
			}
			// Long titles may truncate, but never take the only overflow trigger's slot.
			if (title) available -= Math.min(title.scrollWidth, Math.max(0, available - 36));
			const widths = Array.from(probes.current!.children).map(child => child.getBoundingClientRect().width);
			setVisible(fitPluginTopBarActions([...widths, ...itemWidths.current], Math.max(36, available)));
		};
		measure();
		const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
		observer?.observe(header);
		if (flow) observer?.observe(flow);
		if (reveal) observer?.observe(reveal);
		for (const sibling of Array.from((flow ?? header).children)) if (sibling !== host) observer?.observe(sibling);
		window.addEventListener("resize", measure);
		void document.fonts?.ready.then(measure);
		return () => { active = false; observer?.disconnect(); window.removeEventListener("resize", measure); };
	}, [signature]);

	useEffect(() => {
		if (!hasOverflow) setMenuOpen(false);
	}, [hasOverflow]);

	useEffect(() => {
		if (!menuOpen || mixed) return;
		const dismiss = (event: PointerEvent) => {
			const popup = interactions.getTopLayer();
			if (popup?.kind !== "popup" || popup.anchorRef?.current !== trigger.current || !interactions.isElementEligible(popup.rootRef.current)) return;
			const target = event.target as Node;
			if (!root.current?.contains(target) && !popup.rootRef.current?.contains(target)) setMenuOpen(false);
		};
		document.addEventListener("pointerdown", dismiss);
		return () => { document.removeEventListener("pointerdown", dismiss); };
	}, [menuOpen, mixed, interactions]);

	if (!context || (!actions.length && !items.length)) return null;
	return <div ref={root} data-testid="plugin-top-bar-actions" className="lh-no-drag relative flex shrink-0 items-center gap-1">
		{/* Off-flow intrinsic probes never create focus targets or drag-mask holes. */}
		<div ref={probes} aria-hidden="true" className="pointer-events-none invisible fixed left-0 top-0 flex w-max gap-1">
			{actions.map(item => <span key={item.key} className={topButtonClass(item)}><ActionIcon item={item} />
				{!item.iconOnlyInTopBar && <span className="min-w-0 truncate">{item.action.name}</span>}
			</span>)}
		</div>
		{actions.slice(0, actionCount).map(item => <ActionButton key={item.key} item={item} context={context} captureContext={captureContext}
			iconOnly={item.iconOnlyInTopBar} className={topButtonClass(item)} />)}
		{page && items.slice(0, itemCount).map(item => <TopBarMount key={item.key} item={item} page={page} readContext={readItemContext} />)}
		{hasOverflow && <Hint label="More plugin actions" side="bottom"><button ref={trigger} type="button" title="More plugin actions" aria-label="More plugin actions"
			aria-haspopup={mixed ? "dialog" : "menu"} aria-expanded={menuOpen} onClick={() => setMenuOpen(open => !open)}
			className="flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"><EllipsisIcon className="size-4" /></button></Hint>}
		{menuOpen && mixed && page && <AnchoredPopover anchorRef={trigger} title="More plugin actions" testid="plugin-top-bar-popover"
			onClose={() => { setMenuOpen(false); return "closed"; }} returnFocus
			initialFocusSelector="[data-plugin-overflow-actions] button[data-plugin-action]"
			className="w-64 rounded-xl border border-border bg-popover p-1 shadow-lg">
			{excess.length > 0 && <div data-plugin-overflow-actions="" onKeyDown={event => {
				if (interactions.isElementEligible(event.currentTarget)) walkOverflowActions(event);
			}}>
				{excess.map(item => <ActionButton key={item.key} item={item} context={context} captureContext={captureContext}
					onRun={() => setMenuOpen(false)} className={OVERFLOW_ACTION} />)}
			</div>}
			{extraItems.map(item => <div key={item.key} className="flex flex-wrap items-center justify-between gap-x-2 px-2 py-1 text-xs text-muted-foreground">
				<span>{item.label}</span><TopBarMount item={item} page={page} readContext={readItemContext} />
			</div>)}
		</AnchoredPopover>}
		{menuOpen && !mixed && excess.length > 0 && <MenuShell anchorRef={trigger} testid="plugin-top-bar-menu" onClose={(reason) => { setMenuOpen(false); if (reason === "escape") trigger.current?.focus(); return "closed"; }} preferredSide="down" align="right"
			menuClass="lh-no-drag w-64 rounded-xl border border-border bg-popover p-1 shadow-lg">
			<div role="menu" aria-label="More plugin actions">
			{excess.map(item => <ActionButton key={item.key} item={item} context={context} captureContext={captureContext} menuItem onRun={() => setMenuOpen(false)}
				className={OVERFLOW_ACTION} />)}
			</div>
		</MenuShell>}
	</div>;
}
