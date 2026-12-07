"use client";

import { createContext, useContext, useId, useMemo, useRef, type RefObject } from "react";
import { ChevronLeftIcon, ChevronRightIcon, MaximizeIcon, PinIcon, PinOffIcon, XIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { embedLearnerImage, imageSvgDocument, type SessionFigure } from "@/src/core";
import { SvgImage } from "@/components/artifacts/svg-image";
import { useImageSnapshot } from "@/components/artifacts/use-image-snapshot";
import { blurAfterPointerClick } from "@/components/focus-hygiene";
import { InteractionLayerOwner, useInteractionLayer } from "@/components/interaction-layers";
import { renderMermaid } from "@/components/mermaid-render";
import { useChartFont, useSessionMermaid } from "@/components/session-overlay";

export interface SessionFigureMatch {
	messageId?: string;
	snapshotId?: string;
	chart?: string;
}

export interface SessionFigureActions {
	activeFigureId: string | null;
	pinned: boolean;
	pinFigureByMatch: (match: SessionFigureMatch) => void;
}

export const SessionFigureContext = createContext<SessionFigureActions | null>(null);

export function useSessionFigure(): SessionFigureActions | null {
	return useContext(SessionFigureContext);
}

interface ResolvedStage {
	content: React.ReactNode;
	canExpand: boolean;
	openFullscreen: () => void;
}

function useResolvedFigureStage(
	figure: SessionFigure,
	holderRef: RefObject<HTMLDivElement | null>,
	stageClassName?: string,
): ResolvedStage {
	const overlay = useSessionMermaid();
	const chartId = useId();
	const snapshotId =
		figure.kind === "image"
			? figure.snapshotId
			: figure.kind === "visual"
				? figure.snapshotId
				: undefined;
	const snapshot = useImageSnapshot(snapshotId);
	const { fontFamily: chartFont, fontEpoch } = useChartFont(holderRef);

	const mermaidRendered = useMemo(() => {
		if (figure.kind !== "mermaid") return null;
		void fontEpoch;
		return renderMermaid(figure.chart, chartFont, `fig-${chartId}`);
	}, [figure, chartFont, fontEpoch, chartId]);

	if (figure.kind === "visual") {
		if (figure.snapshotId && !snapshot.image) {
			return {
				content: (
					<div className="px-2 py-4 text-center text-xs text-muted-foreground" role="status">
						{snapshot.failed ? "Figure image unavailable." : "Loading figure…"}
					</div>
				),
				canExpand: false,
				openFullscreen: () => {},
			};
		}
		const resolvedSvg = figure.snapshotId && snapshot.image ? embedLearnerImage(figure.svg, snapshot.image) : figure.svg;
		const canExpand = overlay !== null;
		return {
			content: (
				<div
					className={cn("flex max-h-full max-w-full items-center justify-center overflow-hidden rounded-md bg-white", stageClassName)}
					style={{ filter: figure.inverted ? "invert(1) hue-rotate(180deg)" : undefined }}
				>
					<SvgImage svg={resolvedSvg} className="block max-h-full max-w-full object-contain" />
				</div>
			),
			canExpand,
			openFullscreen: () => overlay?.openFigure(resolvedSvg, figure.inverted),
		};
	}

	if (figure.kind === "image") {
		if (!snapshot.image) {
			return {
				content: (
					<div className="px-2 py-4 text-center text-xs text-muted-foreground" role="status">
						{snapshot.failed ? "Image snapshot unavailable." : "Loading figure…"}
					</div>
				),
				canExpand: false,
				openFullscreen: () => {},
			};
		}
		const loadedImage = snapshot.image;
		const canExpand = overlay !== null;
		return {
			content: (
				// In-memory snapshot data URI; Next image optimization does not apply.
				// eslint-disable-next-line @next/next/no-img-element
				<img
					src={`data:${loadedImage.mimeType};base64,${loadedImage.data}`}
					alt={figure.label}
					className={cn("block max-h-full max-w-full rounded-md object-contain", stageClassName)}
					draggable={false}
				/>
			),
			canExpand,
			openFullscreen: () => overlay?.openFigure(imageSvgDocument(loadedImage), false),
		};
	}

	if (figure.kind === "mermaid") {
		const canExpand = overlay !== null;
		return {
			content: mermaidRendered?.svg ? (
				<div
					className={cn(
						"flex h-full w-full items-center justify-center overflow-hidden [&_svg]:h-auto [&_svg]:max-h-full [&_svg]:w-auto [&_svg]:max-w-full",
						stageClassName,
					)}
					dangerouslySetInnerHTML={{ __html: mermaidRendered.svg }}
				/>
			) : (
				<div className="px-2 py-4 text-center text-xs text-muted-foreground">
					{mermaidRendered?.error ?? "Diagram unavailable."}
				</div>
			),
			canExpand,
			openFullscreen: () => overlay?.openMermaid(figure.chart),
		};
	}

	const src = `data:${figure.mimeType};base64,${figure.data}`;
	const canExpand = Boolean(overlay?.openImage);
	return {
		content: (
			// Native learner image data URI; Next image optimization does not apply.
			// eslint-disable-next-line @next/next/no-img-element
			<img
				src={src}
				alt={figure.label}
				className={cn("block max-h-full max-w-full rounded-md object-contain", stageClassName)}
				draggable={false}
			/>
		),
		canExpand,
		openFullscreen: () => {
			const img = holderRef.current?.querySelector("img");
			const width = img?.naturalWidth || 800;
			const height = img?.naturalHeight || 600;
			overlay?.openImage?.({ src, width, height });
		},
	};
}

export function FigureMarginalia({
	figure,
	total,
	highlighted = false,
	onPrev,
	onNext,
	onUnpin,
}: {
	figure: SessionFigure;
	total: number;
	highlighted?: boolean;
	onPrev: () => void;
	onNext: () => void;
	onUnpin: () => void;
}) {
	const holderRef = useRef<HTMLDivElement>(null);
	const stage = useResolvedFigureStage(figure, holderRef, "max-h-[168px]");

	return (
		<div
			data-testid="figure-marginalia-card"
			className={cn(
				"flex w-full flex-col gap-1.5 rounded-xl border bg-card/95 p-2 shadow-sm backdrop-blur-sm transition-[border-color,box-shadow] duration-300",
				highlighted ? "border-primary ring-2 ring-ring" : "border-border",
			)}
		>
			<div className="flex items-center justify-between gap-1 text-[0.6875rem] font-medium uppercase tracking-wide text-muted-foreground">
				<span className="truncate">{total > 1 ? `Pin · ${figure.index}/${total}` : "Pin"}</span>
				<div className="flex shrink-0 items-center gap-0.5">
					{total > 1 && (
						<>
							<button
								type="button"
								data-testid="figure-prev"
								aria-label="Previous figure"
								title="Previous figure"
								onClick={(e) => {
									blurAfterPointerClick(e);
									onPrev();
								}}
								className="rounded p-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
							>
								<ChevronLeftIcon className="size-3.5" />
							</button>
							<button
								type="button"
								data-testid="figure-next"
								aria-label="Next figure"
								title="Next figure"
								onClick={(e) => {
									blurAfterPointerClick(e);
									onNext();
								}}
								className="rounded p-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
							>
								<ChevronRightIcon className="size-3.5" />
							</button>
						</>
					)}
					<button
						type="button"
						data-testid="figure-unpin"
						aria-label="Unpin figure"
						title="Unpin figure"
						onClick={(e) => {
							blurAfterPointerClick(e);
							onUnpin();
						}}
						className="rounded p-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						<PinOffIcon className="size-3" />
					</button>
				</div>
			</div>

			<div
				ref={holderRef}
				data-testid="figure-stage"
				onClick={stage.canExpand ? stage.openFullscreen : undefined}
				className={cn(
					"flex min-h-[88px] max-h-[176px] w-full items-center justify-center overflow-hidden rounded-lg border border-border/60 bg-background/70 p-1.5",
					stage.canExpand && "cursor-zoom-in",
				)}
			>
				{stage.content}
			</div>

			<div className="flex items-center justify-between gap-1.5">
				<span className="min-w-0 truncate text-xs font-medium text-foreground" title={figure.label}>
					{figure.label}
				</span>
				{stage.canExpand && (
					<button
						type="button"
						data-testid="figure-marginalia-expand"
						aria-label="Open figure fullscreen"
						title="Open fullscreen"
						onClick={(e) => {
							blurAfterPointerClick(e);
							stage.openFullscreen();
						}}
						className="shrink-0 rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						<MaximizeIcon className="size-3.5" />
					</button>
				)}
			</div>
		</div>
	);
}

export function FigurePopover({
	figure,
	total,
	pinned,
	canPin,
	onPrev,
	onNext,
	onTogglePin,
	onClose,
}: {
	figure: SessionFigure;
	total: number;
	pinned: boolean;
	canPin: boolean;
	onPrev: () => void;
	onNext: () => void;
	onTogglePin: () => void;
	onClose: () => void;
}) {
	const rootRef = useRef<HTMLDivElement>(null);
	const holderRef = useRef<HTMLDivElement>(null);
	const stage = useResolvedFigureStage(figure, holderRef, "max-h-[40dvh]");
	const layer = useInteractionLayer({
		kind: "view",
		enabled: true,
		rootRef,
		onClose: () => {
			onClose();
			return "closed";
		},
	});

	const heading = `${total > 1 ? `Figure ${figure.index}/${total}` : "Figure"}${
		figure.label && figure.label !== "Figure" ? ` · ${figure.label}` : ""
	}`;

	return (
		<InteractionLayerOwner.Provider value={layer.id}>
			<div
				ref={rootRef}
				data-testid="figure-popover"
				role="region"
				aria-label={heading}
				style={{ zIndex: 100 + layer.order }}
				className="pointer-events-auto absolute inset-x-4 bottom-4 mx-auto flex max-w-xl flex-col gap-2.5 rounded-xl border bg-popover/95 p-3 shadow-xl backdrop-blur-sm"
			>
				<div className="flex items-center justify-between gap-2">
					<span className="min-w-0 truncate text-xs font-semibold uppercase tracking-wide text-foreground">
						{heading}
					</span>
					<div className="flex shrink-0 items-center gap-1">
						{total > 1 && (
							<>
								<button
									type="button"
									data-testid="figure-popover-prev"
									aria-label="Previous figure"
									title="Previous figure"
									onClick={(e) => {
										blurAfterPointerClick(e);
										onPrev();
									}}
									className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
								>
									<ChevronLeftIcon className="size-3.5" />
								</button>
								<button
									type="button"
									data-testid="figure-popover-next"
									aria-label="Next figure"
									title="Next figure"
									onClick={(e) => {
										blurAfterPointerClick(e);
										onNext();
									}}
									className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
								>
									<ChevronRightIcon className="size-3.5" />
								</button>
							</>
						)}
						{canPin && (
							<button
								type="button"
								data-testid="figure-popover-pin"
								aria-label={pinned ? "Unpin figure" : "Pin figure"}
								onClick={(e) => {
									blurAfterPointerClick(e);
									onTogglePin();
								}}
								className="inline-flex items-center gap-1 rounded-md border border-border/80 px-2 py-1 text-xs font-medium text-foreground transition-colors hover:bg-accent"
							>
								{pinned ? (
									<>
										<PinOffIcon className="size-3" />
										Unpin
									</>
								) : (
									<>
										<PinIcon className="size-3" />
										Pin
									</>
								)}
							</button>
						)}
						{stage.canExpand && (
							<button
								type="button"
								data-testid="figure-popover-expand"
								aria-label="Open figure fullscreen"
								title="Open fullscreen"
								onClick={(e) => {
									blurAfterPointerClick(e);
									stage.openFullscreen();
								}}
								className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
							>
								<MaximizeIcon className="size-3.5" />
							</button>
						)}
						<button
							type="button"
							data-testid="figure-popover-close"
							aria-label="Close figure popover"
							onClick={(e) => {
								blurAfterPointerClick(e);
								onClose();
							}}
							className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
						>
							<XIcon className="size-3.5" />
						</button>
					</div>
				</div>

				<div
					ref={holderRef}
					data-testid="figure-stage"
					onClick={stage.canExpand ? stage.openFullscreen : undefined}
					className={cn(
						"flex min-h-[160px] max-h-[42dvh] w-full items-center justify-center overflow-hidden rounded-lg border border-border/60 bg-background/70 p-2",
						stage.canExpand && "cursor-zoom-in",
					)}
				>
					{stage.content}
				</div>
			</div>
		</InteractionLayerOwner.Provider>
	);
}
