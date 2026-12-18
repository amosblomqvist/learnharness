"use client";

import { useEffect, useRef, useState } from "react";
import {
	AudioLinesIcon,
	DownloadIcon,
	FlameIcon,
	FootprintsIcon,
	GlassesIcon,
	GripHorizontalIcon,
	HeartIcon,
	LayersIcon,
	Maximize2Icon,
	PictureInPicture2Icon,
	PlayIcon,
	Settings2Icon,
	SparklesIcon,
	SquareIcon,
	Volume2Icon,
	VolumeXIcon,
	XIcon,
} from "lucide-react";
import {
	COMPANION_EXPRESSIONS,
	EDGE_NEURAL_VOICES,
	EXPRESSION_BY_ID,
	KOKORO_CURATED_VOICES,
	companionBondProgress,
	companionLevelProgress,
	type CompanionDockMode,
	type CompanionEffect,
	type CompanionExpression,
	type CompanionHitZone,
	type CompanionRenderEngine,
	type CompanionStats,
	type LocalTtsEngine,
} from "@/src/core";
import { LayeredCompanionCanvas } from "./layered-canvas";
import { CubismCompanionCanvas } from "./cubism-canvas";
import { CompanionRoamStage } from "./companion-roam-stage";
import { CompanionFocusStage } from "./companion-focus-stage";
import type { LocalTtsController } from "./use-local-tts";

export interface CompanionPanelProps {
	open: boolean;
	dockMode: CompanionDockMode;
	engine: CompanionRenderEngine;
	muted: boolean;
	cubismUrl: string;
	glassesOn?: boolean;
	focusOpen?: boolean;
	stats: CompanionStats;
	expression: CompanionExpression;
	speaking: boolean;
	hasReactionOverride?: boolean;
	roamPaused?: boolean;
	roamSizeIdx?: number;
	speechPulse: number;
	bubble: string | null;
	effect: CompanionEffect;
	effectTick: number;
	tts?: LocalTtsController;
	onClose: () => void;
	onToggleDockMode: () => void;
	onToggleRoamPaused?: () => void;
	onCycleRoamSize?: () => void;
	onSetEngine: (engine: CompanionRenderEngine) => void;
	onToggleMuted: () => void;
	onToggleGlasses?: () => void;
	onOpenFocus?: () => void;
	onCloseFocus?: () => void;
	onSetCubismUrl: (url: string) => void;
	onDismissBubble: () => void;
	onTap: () => void;
	onTapZone?: (zone: CompanionHitZone) => void;
	onHeadPatComplete?: () => void;
	onPreviewExpression: (expr: CompanionExpression) => void;
}

const FLOAT_SIZE_PRESETS = [
	{ id: "sm", label: "小", w: 224, h: 310 },
	{ id: "md", label: "中", w: 276, h: 382 },
	{ id: "lg", label: "大", w: 332, h: 460 },
] as const;

const ENGINE_LABELS: Record<LocalTtsEngine, string> = {
	"edge-neural": "Edge 少女",
	kokoro: "Kokoro 离线",
	"macos-say": "macOS 语音",
	browser: "浏览器语音",
};

export function CompanionPanel({
	open,
	dockMode,
	engine,
	muted,
	cubismUrl,
	glassesOn = true,
	focusOpen = false,
	stats,
	expression,
	speaking,
	hasReactionOverride = false,
	roamPaused = false,
	roamSizeIdx = 1,
	speechPulse,
	bubble,
	effect,
	effectTick,
	tts,
	onClose,
	onToggleDockMode,
	onToggleRoamPaused,
	onCycleRoamSize,
	onSetEngine,
	onToggleMuted,
	onToggleGlasses,
	onOpenFocus,
	onCloseFocus,
	onSetCubismUrl,
	onDismissBubble,
	onTap,
	onTapZone,
	onHeadPatComplete,
	onPreviewExpression,
}: CompanionPanelProps) {
	// Floating window drag offset (bottom-right anchored delta in px)
	const [floatPos, setFloatPos] = useState<{ right: number; bottom: number }>({ right: 20, bottom: 92 });
	const [sizeIdx, setSizeIdx] = useState(1);
	const [ttsSettingsOpen, setTtsSettingsOpen] = useState(false);
	const dragRef = useRef<{ startX: number; startY: number; startRight: number; startBottom: number } | null>(null);
	const popoverRef = useRef<HTMLDivElement | null>(null);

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

	// Close TTS settings popover on Escape or outside click
	useEffect(() => {
		if (!ttsSettingsOpen) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") setTtsSettingsOpen(false);
		};
		const onDown = (e: PointerEvent) => {
			const target = e.target as HTMLElement | null;
			if (!target) return;
			if (popoverRef.current?.contains(target)) return;
			if (target.closest("[data-testid='companion-tts-settings-toggle']")) return;
			setTtsSettingsOpen(false);
		};
		window.addEventListener("keydown", onKey);
		window.addEventListener("pointerdown", onDown);
		return () => {
			window.removeEventListener("keydown", onKey);
			window.removeEventListener("pointerdown", onDown);
		};
	}, [ttsSettingsOpen]);

	if (!open) return null;

	const handleZoneTap = (zone: CompanionHitZone) => {
		if (onTapZone) onTapZone(zone);
		else onTap();
	};

	const focusModal = focusOpen && (
		<CompanionFocusStage
			engine={engine}
			muted={muted}
			cubismUrl={cubismUrl}
			glassesOn={glassesOn}
			stats={stats}
			expression={expression}
			speaking={speaking}
			speechPulse={speechPulse}
			bubble={bubble}
			effect={effect}
			effectTick={effectTick}
			tts={tts}
			onClose={() => onCloseFocus?.()}
			onSetEngine={onSetEngine}
			onToggleMuted={onToggleMuted}
			onToggleGlasses={() => onToggleGlasses?.()}
			onSetCubismUrl={onSetCubismUrl}
			onDismissBubble={onDismissBubble}
			onTapZone={handleZoneTap}
			onHeadPatComplete={() => onHeadPatComplete?.()}
			onPreviewExpression={onPreviewExpression}
		/>
	);

	if (dockMode === "roam") {
		return (
			<>
				{!focusOpen && (
					<CompanionRoamStage
						engine={engine}
						muted={muted}
						cubismUrl={cubismUrl}
						glassesOn={glassesOn}
						roamPaused={roamPaused}
						roamSizeIdx={roamSizeIdx}
						stats={stats}
						expression={expression}
						speaking={speaking}
						hasReactionOverride={hasReactionOverride}
						speechPulse={speechPulse}
						bubble={bubble}
						effect={effect}
						effectTick={effectTick}
						tts={tts}
						onClose={onClose}
						onCycleDockMode={onToggleDockMode}
						onToggleRoamPaused={() => onToggleRoamPaused?.()}
						onCycleRoamSize={() => onCycleRoamSize?.()}
						onSetEngine={onSetEngine}
						onToggleMuted={onToggleMuted}
						onToggleGlasses={() => onToggleGlasses?.()}
						onOpenFocus={() => onOpenFocus?.()}
						onSetCubismUrl={onSetCubismUrl}
						onDismissBubble={onDismissBubble}
						onTap={onTap}
						onTapZone={handleZoneTap}
						onHeadPatComplete={() => onHeadPatComplete?.()}
					/>
				)}
				{focusModal}
			</>
		);
	}

	const exprMeta = EXPRESSION_BY_ID[expression];
	const levelInfo = companionLevelProgress(stats.xp);
	const bondInfo = companionBondProgress(stats.bondXp ?? 0);
	const accuracy = stats.answered > 0 ? Math.round((stats.correct / stats.answered) * 100) : null;
	const isFloating = dockMode === "floating";
	const floatPreset = FLOAT_SIZE_PRESETS[sizeIdx]!;
	const isAudioSpeaking = Boolean(tts?.isSpeakingAudio);
	const effectiveSpeaking = speaking || isAudioSpeaking;

	const edgeInfo = tts?.serverStatus?.engines["edge-neural"];
	const kokoroInfo = tts?.serverStatus?.engines.kokoro;
	const macOsSayInfo = tts?.serverStatus?.engines["macos-say"];
	const activeEngineVoices =
		tts?.prefs.engine === "edge-neural"
			? (edgeInfo?.voices ?? EDGE_NEURAL_VOICES)
			: tts?.prefs.engine === "kokoro"
				? (kokoroInfo?.voices ?? KOKORO_CURATED_VOICES)
				: tts?.prefs.engine === "macos-say"
					? (macOsSayInfo?.voices ?? [])
					: [];

	const handleQuickTtsButton = () => {
		if (!tts) return;
		if (tts.isSpeakingAudio || tts.queuedCount > 0) {
			tts.stopAll();
			return;
		}
		tts.updatePrefs({ enabled: !tts.prefs.enabled });
	};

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
			className={`flex items-center justify-between gap-1 border-b border-border/70 px-2 py-1.5 ${
				isFloating ? "cursor-grab active:cursor-grabbing" : ""
			}`}
		>
			<div className="flex min-w-0 items-center gap-1.5">
				{isFloating && <GripHorizontalIcon className="size-3.5 shrink-0 text-muted-foreground/70" />}
				<span
					className={`size-2 shrink-0 rounded-full transition-colors ${
						effectiveSpeaking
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
					{isAudioSpeaking ? "朗读中" : speaking ? "讲解中" : exprMeta.shortLabel}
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
				{tts && (
					<>
						<button
							type="button"
							onClick={handleQuickTtsButton}
							title={
								isAudioSpeaking || tts.queuedCount > 0
									? "停止当前语音朗读"
									: tts.prefs.enabled
										? "语音朗读已开启（点击关闭）"
										: "开启本地语音朗读"
							}
							data-testid="companion-tts-toggle"
							className={`flex size-6 items-center justify-center rounded transition-colors hover:bg-accent ${
								isAudioSpeaking
									? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
									: tts.prefs.enabled
										? "text-primary hover:text-primary"
										: "text-muted-foreground/60 hover:text-foreground"
							}`}
						>
							{isAudioSpeaking ? (
								<SquareIcon className="size-3 fill-current" />
							) : (
								<AudioLinesIcon
									className={`size-3.5 ${tts.queuedCount > 0 ? "animate-pulse" : ""}`}
								/>
							)}
						</button>
						<button
							type="button"
							onClick={() => {
								setTtsSettingsOpen((v) => !v);
								void tts.refreshStatus();
							}}
							title="本地语音设置（引擎 / 音色 / 语速）"
							data-testid="companion-tts-settings-toggle"
							className={`flex size-6 items-center justify-center rounded transition-colors hover:bg-accent ${
								ttsSettingsOpen ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground"
							}`}
						>
							<Settings2Icon className="size-3.5" />
						</button>
					</>
				)}
				<button
					type="button"
					onClick={() => onOpenFocus?.()}
					title="进入近景特写互动（摸头杀 / 捏脸 / 羁绊 / 装扮）"
					data-testid="companion-focus-open"
					className="flex size-6 items-center justify-center rounded text-rose-500 transition-colors hover:bg-rose-500/15 hover:text-rose-400"
				>
					<Maximize2Icon className="size-3.5" />
				</button>
				<button
					type="button"
					onClick={() => onToggleGlasses?.()}
					title={glassesOn ? "摘下眼镜" : "戴上眼镜"}
					data-testid="companion-glasses-toggle"
					className={`flex size-6 items-center justify-center rounded transition-colors hover:bg-accent ${
						glassesOn ? "text-primary" : "text-muted-foreground hover:text-foreground"
					}`}
				>
					<GlassesIcon className="size-3.5" />
				</button>
				<button
					type="button"
					onClick={() => onSetEngine(engine === "layered" ? "cubism" : "layered")}
					title={engine === "layered" ? "当前：WebGL 2.5D 柔体引擎（点击切换 Live2D Cubism .moc3）" : "当前：Live2D Cubism（点击切回 WebGL 2.5D 柔体引擎）"}
					data-testid="companion-engine-toggle"
					className={`flex size-6 items-center justify-center rounded transition-colors hover:bg-accent ${
						engine === "cubism" ? "text-primary" : "text-muted-foreground hover:text-foreground"
					}`}
				>
					<LayersIcon className="size-3.5" />
				</button>
				<button
					type="button"
					onClick={onToggleMuted}
					title={muted ? "开启轻柔提示音效" : "静音提示音效"}
					data-testid="companion-mute-toggle"
					className="flex size-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
				>
					{muted ? <VolumeXIcon className="size-3.5" /> : <Volume2Icon className="size-3.5" />}
				</button>
				<button
					type="button"
					onClick={onToggleDockMode}
					title={isFloating ? "切换为无边框讲台漫步" : "切换为右下角悬浮立绘（再点可切讲台漫步）"}
					data-testid="companion-dock-toggle"
					className="flex size-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
				>
					{isFloating ? <FootprintsIcon className="size-3.5" /> : <PictureInPicture2Icon className="size-3.5" />}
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

	const ttsSettingsPopover = tts && ttsSettingsOpen && (
		<div
			ref={popoverRef}
			data-testid="companion-tts-popover"
			className="animate-in fade-in slide-in-from-top-1 absolute top-2 right-2 left-2 z-20 rounded-xl border border-border bg-card/98 p-2.5 text-[11px] shadow-lg backdrop-blur-md"
		>
			<div className="mb-2 flex items-center justify-between gap-1">
				<span className="font-medium text-foreground">伴学语音设置 (TTS)</span>
				<span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
					{tts.activeEngine ? ENGINE_LABELS[tts.activeEngine] : ENGINE_LABELS[tts.prefs.engine]}
				</span>
			</div>

			{/* Engine switcher */}
			<div className="grid grid-cols-2 gap-1">
				{(["edge-neural", "kokoro", "macos-say", "browser"] as const).map((eng) => {
					const active = tts.prefs.engine === eng;
					const disabled =
						(eng === "edge-neural" && edgeInfo && !edgeInfo.available) ||
						(eng === "macos-say" && macOsSayInfo && !macOsSayInfo.available) ||
						(eng === "kokoro" && kokoroInfo && !kokoroInfo.available);
					return (
						<button
							key={eng}
							type="button"
							disabled={Boolean(disabled)}
							onClick={() => tts.updatePrefs({ engine: eng })}
							data-testid={`tts-engine-${eng}`}
							className={`rounded-md px-1.5 py-1 text-[10px] font-medium transition-colors disabled:opacity-40 ${
								active
									? "bg-primary text-primary-foreground"
									: "bg-muted/80 text-muted-foreground hover:bg-accent hover:text-foreground"
							}`}
						>
							{ENGINE_LABELS[eng]}
						</button>
					);
				})}
			</div>

			{/* Edge Neural info badge */}
			{tts.prefs.engine === "edge-neural" && (
				<div className="mt-2 rounded-lg bg-muted/60 px-2 py-1.5 text-[10px] text-muted-foreground">
					<span className="text-emerald-600 dark:text-emerald-400">晓伊自然少女声</span> · 固定台词预渲染秒播，断网自动回落本地语音
				</div>
			)}

			{/* Kokoro model download status */}
			{tts.prefs.engine === "kokoro" && kokoroInfo && (
				<div className="mt-2 rounded-lg bg-muted/60 px-2 py-1.5 text-[10px]">
					{kokoroInfo.modelsReady ? (
						<div className="flex items-center justify-between text-emerald-600 dark:text-emerald-400">
							<span>Kokoro-82M 神经模型已就绪</span>
							{kokoroInfo.workerRunning && <span>常驻中</span>}
						</div>
					) : kokoroInfo.setup.status === "downloading" ? (
						<div className="space-y-1">
							<div className="flex items-center justify-between text-foreground">
								<span className="truncate">下载中：{kokoroInfo.setup.currentFile ?? "模型权重"}</span>
								<span className="font-mono">{kokoroInfo.setup.progress}%</span>
							</div>
							<div className="h-1 w-full overflow-hidden rounded-full bg-muted">
								<div
									className="h-full rounded-full bg-primary transition-all duration-300"
									style={{ width: `${Math.max(4, kokoroInfo.setup.progress)}%` }}
								/>
							</div>
							<div className="text-muted-foreground">下载期间自动使用 macOS 语音保底</div>
						</div>
					) : (
						<div className="flex items-center justify-between gap-2">
							<span className="text-muted-foreground">
								{kokoroInfo.setup.status === "error"
									? `下载失败：${kokoroInfo.setup.error?.slice(0, 36) ?? "网络错误"}`
									: "首次朗读自动后台下载 (~380MB)"}
							</span>
							<button
								type="button"
								onClick={() => void tts.startKokoroSetup()}
								className="inline-flex shrink-0 items-center gap-1 rounded bg-primary/15 px-1.5 py-0.5 font-medium text-primary hover:bg-primary/25"
							>
								<DownloadIcon className="size-2.5" />
								下载
							</button>
						</div>
					)}
				</div>
			)}

			{/* Voice selector */}
			{tts.prefs.engine !== "browser" && activeEngineVoices.length > 0 && (
				<label className="mt-2 block">
					<span className="mb-1 block text-[10px] text-muted-foreground">音色</span>
					<select
						value={tts.prefs.voice}
						onChange={(e) => tts.updatePrefs({ voice: e.target.value })}
						data-testid="tts-voice-select"
						className="h-7 w-full rounded-md border border-border bg-background px-2 text-[11px] text-foreground outline-none focus:border-primary"
					>
						<option value="auto">自动推荐（随中英文切换）</option>
						{activeEngineVoices.map((v) => (
							<option key={v.id} value={v.id}>
								{v.name}
							</option>
						))}
					</select>
				</label>
			)}

			{/* Rate slider */}
			<label className="mt-2 block">
				<div className="mb-0.5 flex items-center justify-between text-[10px] text-muted-foreground">
					<span>语速</span>
					<span className="font-mono text-foreground">{tts.prefs.rate.toFixed(2)}x</span>
				</div>
				<input
					type="range"
					min={0.8}
					max={1.4}
					step={0.05}
					value={tts.prefs.rate}
					onChange={(e) => tts.updatePrefs({ rate: Number(e.target.value) })}
					data-testid="tts-rate-slider"
					className="h-1.5 w-full cursor-pointer accent-primary"
				/>
			</label>

			{/* Behavior toggles */}
			<div className="mt-2 space-y-1.5 border-t border-border/60 pt-2">
				<label className="flex cursor-pointer items-center justify-between gap-2">
					<span className="text-foreground">AI 流式讲解自动朗读</span>
					<input
						type="checkbox"
						checked={tts.prefs.enabled && tts.prefs.autoReadStream}
						onChange={(e) =>
							tts.updatePrefs(
								e.target.checked
									? { enabled: true, autoReadStream: true }
									: { autoReadStream: false },
							)
						}
						className="accent-primary"
					/>
				</label>
				<label className="flex cursor-pointer items-center justify-between gap-2">
					<span className="text-foreground">朗读伴学鼓励气泡</span>
					<input
						type="checkbox"
						checked={tts.prefs.readBubbles}
						onChange={(e) => tts.updatePrefs({ readBubbles: e.target.checked })}
						className="accent-primary"
					/>
				</label>
				<label className="flex cursor-pointer items-center justify-between gap-2" title="关闭时朗读简短提示如「请看屏幕上的代码」；开启后完全跳过">
					<span className="text-foreground">直接跳过代码与公式</span>
					<input
						type="checkbox"
						checked={tts.prefs.skipCodeAndMath}
						onChange={(e) => tts.updatePrefs({ skipCodeAndMath: e.target.checked })}
						className="accent-primary"
					/>
				</label>
			</div>

			{/* Footer actions */}
			<div className="mt-2.5 flex items-center justify-between gap-2 border-t border-border/60 pt-2">
				<button
					type="button"
					onClick={() => (tts.isSpeakingAudio ? tts.stopAll() : tts.testVoice())}
					data-testid="companion-tts-test"
					className="inline-flex items-center gap-1 rounded-md bg-primary px-2.5 py-1 text-[10px] font-medium text-primary-foreground transition-opacity hover:opacity-90"
				>
					{tts.isSpeakingAudio ? (
						<>
							<SquareIcon className="size-2.5 fill-current" />
							停止试听
						</>
					) : (
						<>
							<PlayIcon className="size-2.5 fill-current" />
							一键试听
						</>
					)}
				</button>
				<button
					type="button"
					onClick={() => setTtsSettingsOpen(false)}
					className="rounded-md px-2 py-1 text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground"
				>
					完成
				</button>
			</div>
		</div>
	);

	const stageBody = (
		<div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-gradient-to-b from-primary/[0.03] via-transparent to-primary/[0.06]">
			{ttsSettingsPopover}

			{/* Encouraging teacher speech bubble */}
			{bubble && !ttsSettingsOpen && (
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
					speaking={effectiveSpeaking}
					speechPulse={speechPulse}
					effect={effect}
					effectTick={effectTick}
					glassesOn={glassesOn}
					audioLevelRef={tts?.audioLevelRef}
					onTap={onTap}
					onTapZone={handleZoneTap}
					onHeadPatComplete={() => onHeadPatComplete?.()}
					className="min-h-0 flex-1"
				/>
			) : (
				<CubismCompanionCanvas
					modelUrl={cubismUrl}
					expression={expression}
					speaking={effectiveSpeaking}
					audioLevelRef={tts?.audioLevelRef}
					onTapZone={handleZoneTap}
					onHeadPatComplete={() => onHeadPatComplete?.()}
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
				<div className="flex items-center gap-2">
					<button
						type="button"
						onClick={() => onOpenFocus?.()}
						title={`羁绊 ${bondInfo.title}（点击进入特写互动）`}
						data-testid="companion-bond-badge"
						className="inline-flex items-center gap-1 rounded-full bg-rose-500/12 px-1.5 py-0.5 text-[10px] font-medium text-rose-500 transition-colors hover:bg-rose-500/20"
					>
						<HeartIcon className="size-2.5 fill-current" />
						{bondInfo.title}
					</button>
					<span className="inline-flex items-center gap-1 font-mono text-[10px] text-muted-foreground">
						<SparklesIcon className="size-3 text-primary" />
						Lv.{levelInfo.level}
					</span>
				</div>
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
			<>
				{!focusOpen && (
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
				)}
				{focusModal}
			</>
		);
	}

	return (
		<>
			<aside
				data-testid="companion-docked-panel"
				aria-label="AI 伴学老师侧栏"
				className="flex h-full w-[264px] shrink-0 flex-col border-l border-border bg-background/95 xl:w-[300px]"
			>
				{headerBar}
				{stageBody}
				{motivationFooter}
			</aside>
			{focusModal}
		</>
	);
}
