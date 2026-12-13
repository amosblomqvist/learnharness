"use client";

import { useEffect, useState } from "react";
import {
	AudioLinesIcon,
	FlameIcon,
	GlassesIcon,
	HeartIcon,
	LayersIcon,
	PlayIcon,
	SparklesIcon,
	SquareIcon,
	Volume2Icon,
	VolumeXIcon,
	XIcon,
} from "lucide-react";
import {
	COMPANION_EXPRESSIONS,
	EXPRESSION_BY_ID,
	companionBondProgress,
	companionLevelProgress,
	type CompanionEffect,
	type CompanionExpression,
	type CompanionHitZone,
	type CompanionRenderEngine,
	type CompanionStats,
} from "@/src/core";
import { LayeredCompanionCanvas } from "./layered-canvas";
import { CubismCompanionCanvas } from "./cubism-canvas";
import type { LocalTtsController } from "./use-local-tts";

export interface CompanionFocusStageProps {
	engine: CompanionRenderEngine;
	muted: boolean;
	cubismUrl: string;
	glassesOn: boolean;
	stats: CompanionStats;
	expression: CompanionExpression;
	speaking: boolean;
	speechPulse: number;
	bubble: string | null;
	effect: CompanionEffect;
	effectTick: number;
	tts?: LocalTtsController;
	onClose: () => void;
	onSetEngine: (engine: CompanionRenderEngine) => void;
	onToggleMuted: () => void;
	onToggleGlasses: () => void;
	onSetCubismUrl: (url: string) => void;
	onDismissBubble: () => void;
	onTapZone: (zone: CompanionHitZone) => void;
	onHeadPatComplete: () => void;
	onPreviewExpression: (expr: CompanionExpression) => void;
}

const ZONE_HINT: Record<CompanionHitZone, string> = {
	head: "头顶：按住左右轻搓触发「摸头杀」",
	cheek_l: "脸颊：拖拽轻捏体验软弹形变 · 连戳有彩蛋",
	cheek_r: "脸颊：拖拽轻捏体验软弹形变 · 连戳有彩蛋",
	glasses: "眼镜：轻点触发镜片闪光 · 右侧可一键摘戴",
	shoulder: "肩部：轻点获得温柔加油鼓励",
	hand: "手部：轻点与老师击掌打气",
	body: "互动提示：试试摸摸头、捏捏脸颊或轻点眼镜～",
};

export function CompanionFocusStage({
	engine,
	muted,
	cubismUrl,
	glassesOn,
	stats,
	expression,
	speaking,
	speechPulse,
	bubble,
	effect,
	effectTick,
	tts,
	onClose,
	onSetEngine,
	onToggleMuted,
	onToggleGlasses,
	onSetCubismUrl,
	onDismissBubble,
	onTapZone,
	onHeadPatComplete,
	onPreviewExpression,
}: CompanionFocusStageProps) {
	const [hoverZone, setHoverZone] = useState<CompanionHitZone | null>(null);

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") onClose();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [onClose]);

	const bond = companionBondProgress(stats.bondXp ?? 0);
	const levelInfo = companionLevelProgress(stats.xp);
	const exprMeta = EXPRESSION_BY_ID[expression];
	const isAudioSpeaking = Boolean(tts?.isSpeakingAudio);
	const effectiveSpeaking = speaking || isAudioSpeaking;

	return (
		<div
			data-testid="companion-focus-stage"
			role="dialog"
			aria-modal="true"
			aria-label="伴学老师近景特写互动舞台"
			onClick={(e) => {
				if (e.target === e.currentTarget) onClose();
			}}
			className="animate-in fade-in fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-md"
		>
			<div className="relative flex h-[min(86vh,760px)] w-full max-w-[min(920px,calc(100vw-24px))] flex-col overflow-hidden rounded-3xl border border-white/15 bg-gradient-to-br from-slate-900/95 via-slate-900/92 to-indigo-950/92 text-slate-100 shadow-2xl md:flex-row">
				{/* Left: High-Res 2.5D Live2D Showcase */}
				<div className="relative flex min-h-[380px] min-w-0 flex-1 flex-col overflow-hidden bg-[radial-gradient(circle_at_50%_28%,rgba(251,182,206,0.16),rgba(56,189,248,0.06)_48%,rgba(15,23,42,0.2)_100%)]">
					{/* Top floating status strip */}
					<div className="pointer-events-none absolute top-4 right-4 left-4 z-10 flex items-center justify-between gap-2">
						<div className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-slate-900/70 px-3 py-1 text-xs backdrop-blur-md">
							<HeartIcon className="size-3.5 fill-rose-400 text-rose-400" />
							<span className="font-medium text-rose-200">
								羁绊 Lv.{bond.level} · {bond.title}
							</span>
							<span className="rounded-full bg-white/10 px-1.5 py-0.5 text-[10px] text-slate-300">
								{isAudioSpeaking ? "朗读中" : effectiveSpeaking ? "讲解中" : exprMeta.label}
							</span>
						</div>

						<div className="pointer-events-auto flex items-center gap-1 md:hidden">
							<button
								type="button"
								onClick={onClose}
								aria-label="退出特写模式"
								className="flex size-8 items-center justify-center rounded-full border border-white/15 bg-slate-900/75 text-slate-200 hover:bg-white/15"
							>
								<XIcon className="size-4" />
							</button>
						</div>
					</div>

					{/* Speech bubble */}
					{bubble && (
						<button
							type="button"
							onClick={onDismissBubble}
							data-testid="companion-focus-bubble"
							className="animate-in fade-in slide-in-from-top-2 absolute top-14 right-6 left-6 z-20 mx-auto max-w-[380px] cursor-pointer rounded-2xl border border-rose-200/30 bg-slate-900/88 px-4 py-2.5 text-center text-sm leading-relaxed text-slate-50 shadow-lg backdrop-blur-md transition-opacity hover:opacity-90"
						>
							{bubble}
						</button>
					)}

					{/* Main Live2D Canvas */}
					<div className="min-h-0 flex-1 pt-6">
						{engine === "layered" ? (
							<LayeredCompanionCanvas
								expression={expression}
								speaking={effectiveSpeaking}
								speechPulse={speechPulse}
								effect={effect}
								effectTick={effectTick}
								glassesOn={glassesOn}
								focusMode
								audioLevelRef={tts?.audioLevelRef}
								onTapZone={onTapZone}
								onHeadPatComplete={onHeadPatComplete}
								onHoverZoneChange={setHoverZone}
								className="h-full w-full"
							/>
						) : (
							<CubismCompanionCanvas
								modelUrl={cubismUrl}
								expression={expression}
								speaking={effectiveSpeaking}
								audioLevelRef={tts?.audioLevelRef}
								onTapZone={onTapZone}
								onHeadPatComplete={onHeadPatComplete}
								onSwitchToLayered={() => onSetEngine("layered")}
								onChangeModelUrl={onSetCubismUrl}
								className="h-full w-full"
							/>
						)}
					</div>

					{/* Live interactive touch hint bar */}
					<div className="pointer-events-none absolute right-4 bottom-3 left-4 z-10 flex justify-center">
						<div className="rounded-full border border-white/10 bg-slate-950/65 px-3.5 py-1 text-[11px] text-slate-200 backdrop-blur-md">
							{hoverZone ? ZONE_HINT[hoverZone] : "头顶搓揉摸头杀 · 脸颊拖拽轻捏 · 轻点眼镜触发反光"}
						</div>
					</div>
				</div>

				{/* Right: Bond, Styling & Studio Control Panel */}
				<div className="flex w-full shrink-0 flex-col justify-between gap-4 border-t border-white/10 bg-slate-950/55 p-4 md:w-[304px] md:border-t-0 md:border-l">
					<div className="space-y-4 overflow-y-auto pr-0.5">
						{/* Header */}
						<div className="flex items-center justify-between">
							<div>
								<h2 className="text-sm font-semibold text-white">伴学互动特写</h2>
								<p className="text-[11px] text-slate-400">2.5D WebGL 柔体引擎 · 可换装分层</p>
							</div>
							<button
								type="button"
								onClick={onClose}
								data-testid="companion-focus-close"
								title="退出特写互动 (ESC)"
								className="hidden size-8 items-center justify-center rounded-full border border-white/10 bg-white/5 text-slate-300 transition-colors hover:bg-white/15 hover:text-white md:flex"
							>
								<XIcon className="size-4" />
							</button>
						</div>

						{/* Bond Progress Card */}
						<div className="rounded-2xl border border-rose-300/20 bg-gradient-to-br from-rose-500/12 via-pink-500/8 to-transparent p-3">
							<div className="flex items-center justify-between text-xs">
								<span className="inline-flex items-center gap-1.5 font-medium text-rose-200">
									<HeartIcon className="size-3.5 fill-rose-400 text-rose-400" />
									Lv.{bond.level} {bond.title}
								</span>
								<span className="font-mono text-[11px] text-rose-200/80">
									{bond.isMax ? "MAX" : `${bond.currentInLevel}/${bond.nextLevelCost}`}
								</span>
							</div>
							<div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-white/10">
								<div
									className="h-full rounded-full bg-gradient-to-r from-rose-400 via-pink-400 to-amber-300 transition-all duration-500"
									style={{ width: `${Math.max(6, bond.percent)}%` }}
								/>
							</div>
							<p className="mt-2 text-[11px] leading-relaxed text-slate-300">{bond.unlockSummary}</p>
							{bond.nextUnlockSummary && (
								<p className="mt-1 text-[10px] text-slate-400">下一级解锁：{bond.nextUnlockSummary}</p>
							)}
							<div className="mt-2.5 flex items-center justify-between border-t border-white/10 pt-2 text-[10px] text-slate-300">
								<span className="inline-flex items-center gap-1">
									<FlameIcon className="size-3 text-amber-400" />
									连胜 {stats.streak} · Lv.{levelInfo.level}
								</span>
								<span>摸头 {stats.headPats ?? 0} 次 · 捏脸 {stats.cheekPokes ?? 0} 次</span>
							</div>
						</div>

						{/* Styling & Quick Actions */}
						<div className="space-y-2">
							<div className="text-[11px] font-medium text-slate-300">装扮与引擎</div>
							<div className="grid grid-cols-2 gap-1.5">
								<button
									type="button"
									onClick={onToggleGlasses}
									data-testid="companion-focus-glasses-toggle"
									className={`inline-flex items-center justify-center gap-1.5 rounded-xl border px-2.5 py-2 text-xs font-medium transition-colors ${
										glassesOn
											? "border-amber-300/35 bg-amber-400/15 text-amber-100 hover:bg-amber-400/25"
											: "border-white/15 bg-white/5 text-slate-200 hover:bg-white/10"
									}`}
								>
									<GlassesIcon className="size-3.5" />
									{glassesOn ? "摘下眼镜" : "戴上眼镜"}
								</button>
								<button
									type="button"
									onClick={() => onSetEngine(engine === "layered" ? "cubism" : "layered")}
									data-testid="companion-focus-engine-toggle"
									className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-2.5 py-2 text-xs font-medium text-slate-200 transition-colors hover:bg-white/10"
								>
									<LayersIcon className="size-3.5" />
									{engine === "layered" ? "切 Cubism" : "切内置 2.5D"}
								</button>
							</div>
							<div className="flex items-center justify-between rounded-xl border border-white/10 bg-white/[0.03] px-2.5 py-1.5 text-[11px]">
								<span className="text-slate-400">当前套装</span>
								<span className="font-medium text-slate-200">学院蝴蝶结衬衫 · 黑丝</span>
							</div>
						</div>

						{/* Expression Showcase (all 10 expressions) */}
						<div className="space-y-2">
							<div className="flex items-center justify-between text-[11px]">
								<span className="font-medium text-slate-300">情绪与演出预览</span>
								<span className="text-[10px] text-slate-400">{COMPANION_EXPRESSIONS.length} 组微表情</span>
							</div>
							<div className="grid grid-cols-5 gap-1">
								{COMPANION_EXPRESSIONS.map((item) => {
									const active = expression === item.id;
									return (
										<button
											key={item.id}
											type="button"
											onClick={() => onPreviewExpression(item.id)}
											data-testid={`companion-focus-expr-${item.id}`}
											className={`rounded-lg px-1.5 py-1.5 text-[11px] font-medium transition-colors ${
												active
													? "bg-rose-500 text-white shadow-sm"
													: "bg-white/8 text-slate-300 hover:bg-white/15 hover:text-white"
											}`}
										>
											{item.shortLabel}
										</button>
									);
								})}
							</div>
						</div>
					</div>

					{/* Bottom audio / voice footer */}
					<div className="flex items-center justify-between gap-2 border-t border-white/10 pt-3">
						{tts ? (
							<button
								type="button"
								onClick={() => (tts.isSpeakingAudio ? tts.stopAll() : tts.testVoice())}
								className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-white/10 px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-white/18"
							>
								{tts.isSpeakingAudio ? (
									<>
										<SquareIcon className="size-3 fill-current" />
										停止朗读
									</>
								) : (
									<>
										<PlayIcon className="size-3 fill-current" />
										语音试听
									</>
								)}
							</button>
						) : (
							<div className="inline-flex items-center gap-1.5 text-xs text-slate-400">
								<SparklesIcon className="size-3.5 text-amber-300" />
								<span>实时 60fps 物理引擎</span>
							</div>
						)}

						<button
							type="button"
							onClick={onToggleMuted}
							title={muted ? "开启提示音效" : "静音提示音效"}
							className="flex size-9 items-center justify-center rounded-xl border border-white/15 bg-white/5 text-slate-200 transition-colors hover:bg-white/15"
						>
							{muted ? <VolumeXIcon className="size-4" /> : <Volume2Icon className="size-4" />}
						</button>

						{tts && (
							<button
								type="button"
								onClick={() => tts.updatePrefs({ enabled: !tts.prefs.enabled })}
								title={tts.prefs.enabled ? "已开启语音朗读" : "开启语音朗读"}
								className={`flex size-9 items-center justify-center rounded-xl border transition-colors ${
									tts.prefs.enabled
										? "border-emerald-400/40 bg-emerald-500/20 text-emerald-200"
										: "border-white/15 bg-white/5 text-slate-400 hover:bg-white/15"
								}`}
							>
								<AudioLinesIcon className="size-4" />
							</button>
						)}
					</div>
				</div>
			</div>
		</div>
	);
}
