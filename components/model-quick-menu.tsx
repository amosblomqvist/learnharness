"use client";

/**
 * THE MODEL QUICK MENU — the conversation model control's one menu, laid
 * out like the Claude app's: the shortlisted (checked) models one line
 * each (✓ on the current one, 1–9 picks while the menu has focus), then
 * "Effort" and "More models", each opening a side flyout. More models is
 * the full ModelMenuList (search, prices, shortlist checkboxes).
 *
 * Flyouts are nested MenuShells. Placement: a virtual anchor beside the
 * main menu (right when it fits, else left), bottom-aligned with the row
 * that opened it. The real anchorRef is the control's container, so the
 * control's outside-pointer contract still recognizes them as its own.
 */

import { useEffect, useRef, useState, type RefObject } from "react";
import type { ModelCatalogEntry } from "@/src/core";
import { MenuShell, type MenuAlign } from "@/components/menu-shell";
import { ModelMenuList, ThinkingMenuList } from "@/components/settings/model-menu";
import { shortlistKey, useModelShortlist } from "@/components/model-shortlist";
import { THINKING_LABEL } from "@/components/thinking-default";
import { shortModelName } from "@/components/usage-format";
import { MenuRowHint } from "@/components/menu-row-hint";
import { EFFORT_HEADER, fastModeHint, modelFamilyHint, modelRouteDetail } from "@/components/model-hints";

type Flyout = { kind: "effort" | "more"; align: MenuAlign };

const MAIN_TESTID = "model-menu";
const EFFORT_W = 256; // w-64
const MORE_W = 352; // w-[22rem]
const FLYOUT_GAP = 4;
const HINT_W = 256; // MenuRowHint's max-w-64
// bg-accent is the hover surface (--muted equals the menu's own --card
// in every theme, so it shows nothing here): the same highlight as the
// control that opens this menu. focus-visible, not focus: a row focused
// by the pointer (rows take focus when they close a flyout) must not stay
// lit beside the row actually under the cursor; arrow keys still light it.
const ROW =
	"flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left text-card-foreground transition-colors hover:bg-accent focus-visible:bg-accent disabled:cursor-not-allowed disabled:opacity-50";

export function ModelQuickMenu({
	anchorRef,
	models,
	effectiveId,
	effectiveProvider,
	effectiveLevel,
	levels,
	levelsEmpty,
	moreFooter,
	error,
	onPickModel,
	onPickLevel,
	fastMode,
	fastModeAvailable,
	onToggleFastMode,
	onClose,
}: {
	/** The control's container: the main menu's anchor and the flyouts' owner. */
	anchorRef: RefObject<HTMLElement | null>;
	/** The federated catalog; undefined while loading. */
	models: ModelCatalogEntry[] | undefined;
	effectiveId: string | undefined;
	effectiveProvider: string | undefined;
	effectiveLevel: string | undefined;
	/** The current model's supported levels. */
	levels: string[];
	/** Shown in the effort flyout when there are no levels. */
	levelsEmpty: string;
	/** The full list's footer note (session model vs Strong default). */
	moreFooter?: string;
	error: string | null;
	onPickModel: (entry: ModelCatalogEntry) => void;
	onPickLevel: (level: string) => void;
	/** The stored fast-mode pick. */
	fastMode: boolean;
	/** The current model accepts fast mode (core/fast-mode.ts). */
	fastModeAvailable: boolean;
	onToggleFastMode: (on: boolean) => void;
	onClose: () => void;
}) {
	const { shortlist } = useModelShortlist();
	const [flyout, setFlyout] = useState<Flyout | null>(null);
	const effortRowRef = useRef<HTMLButtonElement>(null);
	const moreRowRef = useRef<HTMLButtonElement>(null);

	const isSelected = (m: ModelCatalogEntry) => m.id === effectiveId && m.provider === (effectiveProvider ?? m.provider);
	// Checked models, plus the one in use even when it is not checked; the
	// full list's order (by id).
	const top = models && shortlist
		? models.filter((m) => shortlist.has(shortlistKey(m)) || isSelected(m)).sort((a, b) => a.id.localeCompare(b.id))
		: undefined;

	const mainMenu = () => document.querySelector<HTMLElement>(`[data-testid="${MAIN_TESTID}"]`);

	// The main menu's hover hints sit to its right, or left when there is no room.
	const [hintSide, setHintSide] = useState<"left" | "right">("right");
	useEffect(() => {
		const frame = requestAnimationFrame(() => {
			const rect = mainMenu()?.getBoundingClientRect();
			if (rect && rect.right + HINT_W + 16 > window.innerWidth) setHintSide("left");
		});
		return () => cancelAnimationFrame(frame);
	}, []);
	const fastOn = fastMode && fastModeAvailable;

	const openFlyout = (kind: Flyout["kind"]) => {
		if (flyout?.kind === kind) return;
		const rect = mainMenu()?.getBoundingClientRect();
		const width = kind === "effort" ? EFFORT_W : MORE_W;
		const fitsRight = !rect || rect.right + FLYOUT_GAP + width + 8 <= window.innerWidth;
		setFlyout({ kind, align: fitsRight ? "left" : "right" });
	};
	const toggleFlyout = (kind: Flyout["kind"]) => {
		if (flyout?.kind === kind) setFlyout(null);
		else openFlyout(kind);
	};

	// The flyout's virtual anchor: a zero-height line at the opening row's
	// bottom (the flyout opens UP from it), just past the main menu's side.
	const flyoutRect = (row: RefObject<HTMLButtonElement | null>, align: MenuAlign) => () => {
		const menu = mainMenu()?.getBoundingClientRect();
		const r = row.current?.getBoundingClientRect();
		if (!menu || !r) return null;
		const top = r.bottom + 2 * FLYOUT_GAP;
		return align === "left"
			? { top, bottom: top, left: menu.right + FLYOUT_GAP, right: menu.right + FLYOUT_GAP }
			: { top, bottom: top, left: menu.left - FLYOUT_GAP, right: menu.left - FLYOUT_GAP };
	};

	// 1–9 pick the matching row while focus is in the main menu itself.
	useEffect(() => {
		if (flyout !== null || !top) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.metaKey || e.ctrlKey || e.altKey || !/^[1-9]$/.test(e.key)) return;
			if (!(document.activeElement instanceof Element) || !document.activeElement.closest(`[data-testid="${MAIN_TESTID}"]`)) return;
			const m = top[Number(e.key) - 1];
			if (!m) return;
			e.preventDefault();
			onPickModel(m);
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [flyout, top, onPickModel]);

	const closeFlyout = (row: RefObject<HTMLButtonElement | null>) => {
		setFlyout(null);
		row.current?.focus();
	};

	return (
		<MenuShell
			anchorRef={anchorRef}
			testid={MAIN_TESTID}
			preferredSide="up"
			onClose={() => { onClose(); return "closed"; }}
			menuClass="flex w-60 flex-col gap-0.5 rounded-xl border bg-card p-1.5 text-sm shadow-xl"
		>
			{error && <div className="px-2.5 py-1 text-xs text-destructive">{error}</div>}
			{top === undefined ? (
				<div className="px-2.5 py-1.5 text-muted-foreground">Loading models…</div>
			) : top.length === 0 ? (
				<div className="px-2.5 py-1.5 text-muted-foreground">No models — add a provider key in Keys</div>
			) : (
				top.map((m, i) => (
					<MenuRowHint
						key={`${m.provider}/${m.id}`}
						title={shortModelName(m.name, m.id)}
						text={modelFamilyHint(m.id, m.name)}
						detail={modelRouteDetail(m)}
						side={hintSide}
					>
					<button
						type="button"
						data-testid={`model-quick-${m.id.replace(/[^a-z0-9-]/gi, "_")}`}
						onClick={() => onPickModel(m)}
						onMouseEnter={(e) => { if (flyout) { setFlyout(null); e.currentTarget.focus(); } }}
						className={ROW}
					>
						<span className="min-w-0 truncate">{shortModelName(m.name, m.id)}</span>
						{isSelected(m) ? (
							<span aria-label="current model" className="shrink-0 text-(--lh-accent)">✓</span>
						) : i < 9 ? (
							<span aria-hidden className="shrink-0 text-xs tabular-nums text-muted-foreground">{i + 1}</span>
						) : null}
					</button>
					</MenuRowHint>
				))
			)}
			<div aria-hidden className="mx-1 my-1 border-t" />
			<button
				ref={effortRowRef}
				type="button"
				data-testid="model-menu-effort"
				aria-expanded={flyout?.kind === "effort"}
				disabled={effectiveId === undefined}
				onClick={() => toggleFlyout("effort")}
				onMouseEnter={() => openFlyout("effort")}
				onKeyDown={(e) => { if (e.key === "ArrowRight") { e.preventDefault(); openFlyout("effort"); } }}
				className={`${ROW}${flyout?.kind === "effort" ? " bg-accent" : ""}`}
			>
				<span>Effort</span>
				<span className="shrink-0 text-muted-foreground">
					{effectiveLevel === undefined ? "—" : (THINKING_LABEL[effectiveLevel] ?? effectiveLevel)}
				</span>
			</button>
			<button
				ref={moreRowRef}
				type="button"
				data-testid="model-menu-more"
				aria-expanded={flyout?.kind === "more"}
				onClick={() => toggleFlyout("more")}
				onMouseEnter={() => openFlyout("more")}
				onKeyDown={(e) => { if (e.key === "ArrowRight") { e.preventDefault(); openFlyout("more"); } }}
				className={`${ROW}${flyout?.kind === "more" ? " bg-accent" : ""}`}
			>
				<span>More models</span>
			</button>
			<div aria-hidden className="mx-1 my-1 border-t" />
			<div className="px-2.5 pt-0.5 text-xs text-muted-foreground">Fast mode</div>
			<MenuRowHint text={fastModeHint(effectiveProvider, effectiveId, models?.find(isSelected)?.route)} side={hintSide}>
				<button
					type="button"
					role="switch"
					data-testid="model-menu-fast-mode"
					aria-checked={fastOn}
					aria-disabled={!fastModeAvailable}
					onClick={() => { if (fastModeAvailable) onToggleFastMode(!fastMode); }}
					onMouseEnter={(e) => { if (flyout) { setFlyout(null); e.currentTarget.focus(); } }}
					className={`${ROW}${fastModeAvailable ? "" : " cursor-not-allowed opacity-50 hover:bg-transparent focus-visible:bg-transparent"}`}
				>
					<span>Enable fast mode</span>
					<span
						aria-hidden
						className={`relative h-4 w-7 shrink-0 rounded-full transition-colors ${fastOn ? "bg-(--lh-accent)" : "bg-muted-foreground/40"}`}
					>
						<span className={`absolute top-0.5 left-0.5 size-3 rounded-full bg-background transition-transform ${fastOn ? "translate-x-3" : ""}`} />
					</span>
				</button>
			</MenuRowHint>

			{flyout?.kind === "effort" && (
				<MenuShell
					anchorRef={anchorRef}
					getAnchorRect={flyoutRect(effortRowRef, flyout.align)}
					testid="thinking-menu"
					preferredSide="up"
					align={flyout.align}
					onClose={() => { closeFlyout(effortRowRef); return "closed"; }}
					menuClass="flex w-64 flex-col gap-0.5 rounded-xl border bg-card p-1.5 text-sm shadow-xl"
				>
					<div
						className="flex flex-col gap-0.5"
						onKeyDown={(e) => { if (e.key === "ArrowLeft") { e.preventDefault(); closeFlyout(effortRowRef); } }}
					>
						{levels.length > 0 && <p className="px-2 pt-1 pb-1.5 text-xs text-muted-foreground">{EFFORT_HEADER}</p>}
						<ThinkingMenuList
							levels={levels}
							effectiveLevel={effectiveLevel}
							onPick={onPickLevel}
							empty={levelsEmpty}
							hintSide={flyout.align === "left" ? "right" : "left"}
						/>
					</div>
				</MenuShell>
			)}
			{flyout?.kind === "more" && (
				<MenuShell
					anchorRef={anchorRef}
					getAnchorRect={flyoutRect(moreRowRef, flyout.align)}
					testid="model-more-menu"
					preferredSide="up"
					align={flyout.align}
					onClose={() => { closeFlyout(moreRowRef); return "closed"; }}
					menuClass="flex w-[22rem] flex-col rounded-xl border bg-card p-2 text-xs shadow-xl"
				>
					<ModelMenuList
						models={models}
						effectiveId={effectiveId}
						effectiveProvider={effectiveProvider}
						onPick={onPickModel}
						footer={moreFooter}
					/>
				</MenuShell>
			)}
		</MenuShell>
	);
}
