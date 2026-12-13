"use client";

import { useEffect, useRef, useState } from "react";
import {
	FlameIcon,
	GripHorizontalIcon,
	LayersIcon,
	PanelRightIcon,
	PictureInPicture2Icon,
	SparklesIcon,
	Volume2Icon,
	VolumeXIcon,
	XIcon,
} from "lucide-react";
import {
	COMPANION_EXPRESSIONS,
	EXPRESSION_BY_ID,
	companionLevelProgress,
	type CompanionDockMode,
	type CompanionEffect,
	type CompanionExpression,
	type CompanionRenderEngine,
	type CompanionStats,
} from "@/src/core";
import { LayeredCompanionCanvas } from "./layered-canvas";
import { CubismCompanionCanvas } from "./cubism-canvas";

export interface CompanionPanelProps {
	open: boolean;
	dockMode: CompanionDockMode;
	engine: CompanionRenderEngine;
	muted: boolean;
	cubismUrl: string;
	stats: CompanionStats;
	expression: CompanionExpression;
	speaking: boolean;
	speechPulse: number;
	bubble: string | null;
	effect: CompanionEffect;
	effectTick: number;
	onClose: () => void;
	onToggleDockMode: () => void;
	onSetEngine: (engine: CompanionRenderEngine) => void;
	onToggleMuted: () => void;
	onSetCubismUrl: (url: string) => void;
	onDismissBubble: () => void;
	onTap: () => void;
	onPreviewExpression: (expr: CompanionExpression) => void;
}

const FLOAT_SIZE_PRESETS = [
	{ id: "sm", label: "小", w: 224, h: 310 },
	{ id: "md", label: "中", w: 276, h: 382 },
	{ id: "lg", label: "大", w: 332, h: 460 },
] as const;

export function CompanionPanel({
	open,
	dockMode,
	engine,
	muted,
	cubismUrl,
	stats,
	expression,
	speaking,
	speechPulse,
	bubble,
	effect,
	effectTick,
	onClose,
	onToggleDockMode,
	onSetEngine,
	onToggleMuted,
	onSetCubismUrl,
	onDismissBubble,
	onTap,
	onPreviewExpression,
}: CompanionPanelProps) {
	// Floating window drag offset (bottom-right anchored delta in px)
	const [floatPos, setFloatPos] = useState<{ right: number; bottom: number }>({ right: 20, bottom: 92 });
	const [sizeIdx, setSizeIdx] = useState(1);
	const dragRef = useRef<{ startX: number; startY: number; startRight: number; startBottom: number } | null>(null);

	useEffect(() => {
		const onMove = (e: PointerEvent) => {
			if (!dragRef.current) return;
			const dx = e.clientX - dragRef.current.startX;
			const dy = e.clientY - dragRef.current.startY;
			const preset = FLOAT_SIZE_PRESETS[sizeIdx]!;
			const maxRight = Math.max(12, window.innerWidth - preset.w - 12);
			const maxBottom = Math.max(12, window.innerHeight - preset.h - 72);
			setFloatPos({
				right: Math.max(12, Math.min(maxRight, dragRef.current.startRight - dx)),
				bottom: Math.max(12, Math.min(maxBottom, dragRef.current.startBottom - dy)),
			});
		};
		const onUp = () => {
			dragRef.current = null;
		};
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
		return () => {
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
		};
	}, [sizeIdx]);

	if (!open) return null;

	const exprMeta = EXPRESSION_BY_ID[expression];
	const levelInfo = companionLevelProgress(stats.xp);
	const accuracy = stats.answered > 0 ? Math.round((stats.correct / stats.answered) * 100) : null;
	const isFloating = dockMode === "floating";
	const floatPreset = FLOAT_SIZE_PRESETS[sizeIdx]!;

	const headerBar = (
		<div
			onPointerDown={
				isFloating
					? (e) => {
							if ((e.target as HTMLElement).closest("button")) return;
							dragRef.current = {
								startX: e.clientX,
								startY: e.clientY,
								startRight: floatPos.right,
								startBottom: floatPos.bottom,
							};
						}
					: undefined
			}
			className={`flex items-center justify-between gap-1.5 border-b border-border/70 px-2.5 py-1.5 ${
				isFloating ? "cursor-grab active:cursor-grabbing" : ""
			}`}
		>
			<div className="flex min-w-0 items-center gap-1.5">
				{isFloating && <GripHorizontalIcon className="size-3.5 shrink-0 text-muted-foreground/70" />}
				<span
					className={`size-2 shrink-0 rounded-full transition-colors ${
						speaking
							? "animate-pulse bg-emerald-500"
							: expression === "thinking"
								? "animate-pulse bg-amber-500"
								: "bg-primary/70"
					}`}
				/>
				<span className="truncate text-xs font-medium text-foreground">伴学老师</span>
				<span
					data-testid="companion-expression-badge"
					className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground"
				>
					{speaking ? "讲解中" : exprMeta.shortLabel}
				</span>
			</div>

			<div className="flex shrink-0 items-center gap-0.5">
				{isFloating && (
					<button
						type="button"
						onClick={() => setSizeIdx((i) => (i + 1) % FLOAT_SIZE_PRESETS.length)}
						title={`切换尺寸（当前：${floatPreset.label}）`}
						className="flex h-6 items-center justify-center rounded px-1.5 text-[10px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						{floatPreset.label}
					</button>
				)}
				<button
					type="button"
					onClick={() => onSetEngine(engine === "layered" ? "cubism" : "layered")}
					title={engine === "layered" ? "切换到 Live2D Cubism (.moc3) 扩展槽" : "切回内置 36 层活体立绘"}
					data-testid="companion-engine-toggle"
					className={`flex h-6 items-center gap-1 rounded px-1.5 text-[10px] font-medium transition-colors hover:bg-accent ${
						engine === "cubism" ? "text-primary" : "text-muted-foreground hover:text-foreground"
					}`}
				>
					<LayersIcon className="size-3" />
					<span>{engine === "layered" ? "36层" : "Cubism"}</span>
				</button>
				<button
					type="button"
					onClick={onToggleMuted}
					title={muted ? "开启轻柔音效" : "静音音效"}
					data-testid="companion-mute-toggle"
					className="flex size-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
				>
					{muted ? <VolumeXIcon className="size-3.5" /> : <Volume2Icon className="size-3.5" />}
				</button>
				<button
					type="button"
					onClick={onToggleDockMode}
					title={isFloating ? "停靠到右侧伴学栏" : "切换为右下角悬浮立绘"}
					data-testid="companion-dock-toggle"
					className="flex size-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
				>
					{isFloating ? <PanelRightIcon className="size-3.5" /> : <PictureInPicture2Icon className="size-3.5" />}
				</button>
				<button
					type="button"
					onClick={onClose}
					title="收起伴学老师"
					data-testid="companion-close"
					className="flex size-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
				>
					<XIcon className="size-3.5" />
				</button>
			</div>
		</div>
	);

	const stageBody = (
		<div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-gradient-to-b from-primary/[0.03] via-transparent to-primary/[0.06]">
			{/* Encouraging teacher speech bubble */}
			{bubble && (
				<button
					type="button"
					onClick={onDismissBubble}
					data-testid="companion-bubble"
					className="animate-in fade-in slide-in-from-top-1 absolute top-2.5 right-2.5 left-2.5 z-10 cursor-pointer rounded-xl border border-border/80 bg-card/95 px-3 py-2 text-left text-xs leading-relaxed text-foreground shadow-sm backdrop-blur-md transition-opacity hover:opacity-90"
				>
					{bubble}
				</button>
			)}

			{engine === "layered" ? (
				<LayeredCompanionCanvas
					expression={expression}
					speaking={speaking}
					speechPulse={speechPulse}
					effect={effect}
					effectTick={effectTick}
					onTap={onTap}
					className="min-h-0 flex-1"
				/>
			) : (
				<CubismCompanionCanvas
					modelUrl={cubismUrl}
					expression={expression}
					speaking={speaking}
					onSwitchToLayered={() => onSetEngine("layered")}
					onChangeModelUrl={onSetCubismUrl}
					className="min-h-0 flex-1"
				/>
			)}
		</div>
	);

	const motivationFooter = (
		<div className="border-t border-border/70 bg-card/60 px-2.5 py-2">
			<div className="flex items-center justify-between gap-2 text-[11px]">
				<div className="flex items-center gap-2">
					<span
						data-testid="companion-streak"
						className={`inline-flex items-center gap-1 font-medium ${
							stats.streak >= 3
								? "text-amber-500"
								: stats.streak > 0
									? "text-foreground"
									: "text-muted-foreground"
						}`}
					>
						<FlameIcon className="size-3.5" />
						{stats.streak > 0 ? `${stats.streak} 连胜` : "准备答题"}
					</span>
					{accuracy !== null && (
						<span className="text-muted-foreground">
							正确 {stats.correct}/{stats.answered} ({accuracy}%)
						</span>
					)}
				</div>
				<span className="inline-flex items-center gap-1 font-mono text-[10px] text-muted-foreground">
					<SparklesIcon className="size-3 text-primary" />
					Lv.{levelInfo.level}
				</span>
			</div>

			{/* Subtle XP progress bar */}
			<div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-muted">
				<div
					className="h-full rounded-full bg-primary/80 transition-all duration-500"
					style={{ width: `${Math.max(4, levelInfo.percent)}%` }}
				/>
			</div>

			{/* Quick expression switcher in docked panel mode */}
			{!isFloating && (
				<div className="mt-2 flex flex-wrap gap-1">
					{COMPANION_EXPRESSIONS.map((item) => {
						const active = expression === item.id;
						return (
							<button
								key={item.id}
								type="button"
								onClick={() => onPreviewExpression(item.id)}
								data-testid={`companion-expr-${item.id}`}
								className={`rounded-full px-2 py-0.5 text-[10px] font-medium transition-colors ${
									active
										? "bg-primary text-primary-foreground"
										: "bg-muted/80 text-muted-foreground hover:bg-accent hover:text-foreground"
								}`}
							>
								{item.shortLabel}
							</button>
						);
					})}
				</div>
			)}
		</div>
	);

	if (isFloating) {
		return (
			<aside
				data-testid="companion-floating"
				aria-label="AI 伴学老师悬浮窗"
				style={{
					right: `${floatPos.right}px`,
					bottom: `${floatPos.bottom}px`,
					width: `${floatPreset.w}px`,
					height: `${floatPreset.h}px`,
				}}
				className="fixed z-30 flex flex-col overflow-hidden rounded-2xl border border-border/80 bg-card/85 shadow-xl backdrop-blur-md"
			>
				{headerBar}
				{stageBody}
				{motivationFooter}
			</aside>
		);
	}

	return (
		<aside
			data-testid="companion-docked-panel"
			aria-label="AI 伴学老师侧栏"
			className="flex h-full w-[264px] shrink-0 flex-col border-l border-border bg-background/95 xl:w-[300px]"
		>
			{headerBar}
			{stageBody}
			{motivationFooter}
		</aside>
	);
}
