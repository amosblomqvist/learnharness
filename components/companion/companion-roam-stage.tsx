"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
	AudioLinesIcon,
	FlameIcon,
	FootprintsIcon,
	GlassesIcon,
	Maximize2Icon,
	PanelRightIcon,
	PauseIcon,
	SquareIcon,
	Volume2Icon,
	VolumeXIcon,
	XIcon,
} from "lucide-react";
import {
	EXPRESSION_BY_ID,
	createInitialRoamState,
	deriveRoamActivity,
	hitTestCompanionZone,
	isOverlappingAvoidZone,
	stepCompanionRoam,
	type CompanionAvoidZone,
	type CompanionEffect,
	type CompanionExpression,
	type CompanionHitZone,
	type CompanionLiveTouchState,
	type CompanionMotionSnapshot,
	type CompanionRenderEngine,
	type CompanionStats,
} from "@/src/core";
import {
	DEFAULT_COMPANION_VIEWPORT,
	LayeredCompanionCanvas,
	clientPointToVirtual,
} from "./layered-canvas";
import { CubismCompanionCanvas } from "./cubism-canvas";
import type { LocalTtsController } from "./use-local-tts";

export const ROAM_SIZE_PRESETS = [
	{ id: "sm", label: "小", w: 172, h: 240 },
	{ id: "md", label: "中", w: 220, h: 306 },
	{ id: "lg", label: "大", w: 274, h: 382 },
] as const;

export interface CompanionRoamStageProps {
	engine: CompanionRenderEngine;
	muted: boolean;
	cubismUrl: string;
	glassesOn: boolean;
	roamPaused: boolean;
	roamSizeIdx: number;
	stats: CompanionStats;
	expression: CompanionExpression;
	speaking: boolean;
	hasReactionOverride: boolean;
	speechPulse: number;
	bubble: string | null;
	effect: CompanionEffect;
	effectTick: number;
	tts?: LocalTtsController;
	onClose: () => void;
	onCycleDockMode: () => void;
	onToggleRoamPaused: () => void;
	onCycleRoamSize: () => void;
	onSetEngine: (engine: CompanionRenderEngine) => void;
	onToggleMuted: () => void;
	onToggleGlasses: () => void;
	onOpenFocus: () => void;
	onSetCubismUrl: (url: string) => void;
	onDismissBubble: () => void;
	onTap: () => void;
	onTapZone: (zone: CompanionHitZone) => void;
	onHeadPatComplete: () => void;
}

function isEditableElement(el: Element | null): el is HTMLElement {
	if (!(el instanceof HTMLElement)) return false;
	const tag = el.tagName;
	if (tag === "TEXTAREA" || tag === "INPUT") {
		const input = el as HTMLInputElement;
		if (tag === "INPUT" && (input.type === "checkbox" || input.type === "radio" || input.type === "button" || input.type === "submit")) {
			return false;
		}
		return true;
	}
	return el.isContentEditable;
}

function measureAvoidZone(el: HTMLElement | null, actorHeight: number): CompanionAvoidZone | null {
	if (!el || !el.isConnected) return null;
	const container =
		el.closest<HTMLElement>('[data-testid="composer"], [data-testid="question-dock"], [data-testid="practice-dock"]') ?? el;
	const rect = container.getBoundingClientRect();
	if (rect.width <= 0 || rect.height <= 0) return null;
	// Only dodge interactive docks/inputs located in the lower podium band where the teacher walks
	if (rect.bottom < window.innerHeight - actorHeight - 40) return null;
	return { left: rect.left, right: rect.right };
}

export function CompanionRoamStage({
	engine,
	muted,
	cubismUrl,
	glassesOn,
	roamPaused,
	roamSizeIdx,
	stats,
	expression,
	speaking,
	hasReactionOverride,
	speechPulse,
	bubble,
	effect,
	effectTick,
	tts,
	onClose,
	onCycleDockMode,
	onToggleRoamPaused,
	onCycleRoamSize,
	onSetEngine,
	onToggleMuted,
	onToggleGlasses,
	onOpenFocus,
	onSetCubismUrl,
	onDismissBubble,
	onTapZone,
	onHeadPatComplete,
}: CompanionRoamStageProps) {
	const safeSizeIdx = Math.max(0, Math.min(ROAM_SIZE_PRESETS.length - 1, roamSizeIdx));
	const preset = ROAM_SIZE_PRESETS[safeSizeIdx]!;
	const halfW = preset.w * 0.5;

	const actorRef = useRef<HTMLDivElement | null>(null);
	const bubbleRef = useRef<HTMLButtonElement | null>(null);
	const [hovered, setHovered] = useState(false);
	const [dragging, setDragging] = useState(false);
	const [dodgeFaded, setDodgeFaded] = useState(false);

	const hoveredRef = useRef(false);
	const hoverLeaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const draggingRef = useRef(false);
	const dragImpulseRef = useRef(0);
	const dodgeFadedRef = useRef(false);

	const activeInputRef = useRef<HTMLElement | null>(null);
	const lastTypeTsRef = useRef(0);

	// Pure mutable roaming state & 60fps motion snapshot (zero per-frame React state updates)
	const roamStateRef = useRef(createInitialRoamState(760));
	const initializedPosRef = useRef(false);
	const motionRef = useRef<CompanionMotionSnapshot>({
		walkVelNorm: 0,
		gaitPhase: 0,
		gaitStrength: 0,
		facing: -1,
		facingScale: -1,
		dragImpulse: 0,
	});
	const touchRef = useRef<CompanionLiveTouchState>({
		zone: null,
		headPatProgress: 0,
		headPatVelocity: 0,
		cheekPinchSide: null,
		cheekPinchDx: 0,
		cheekPinchDy: 0,
		pressStrength: 0,
	});

	const livePropsRef = useRef({
		speaking,
		expression,
		hasReactionOverride,
		roamPaused,
		halfW,
		actorHeight: preset.h,
	});
	livePropsRef.current = {
		speaking,
		expression,
		hasReactionOverride,
		roamPaused,
		halfW,
		actorHeight: preset.h,
	};

	// Track focused input/composer & typing activity so the teacher steps aside smoothly while you type
	useEffect(() => {
		const onFocusIn = (e: FocusEvent) => {
			if (isEditableElement(e.target as Element | null)) {
				activeInputRef.current = e.target as HTMLElement;
			}
		};
		const onFocusOut = (e: FocusEvent) => {
			if (e.target === activeInputRef.current) {
				activeInputRef.current = null;
			}
		};
		const onKeyDown = (e: KeyboardEvent) => {
			if (isEditableElement(document.activeElement)) {
				activeInputRef.current = document.activeElement;
				if (e.key.length === 1 || e.key === "Backspace" || e.key === "Enter") {
					lastTypeTsRef.current = performance.now();
				}
			}
		};
		if (isEditableElement(document.activeElement)) {
			activeInputRef.current = document.activeElement;
		}
		document.addEventListener("focusin", onFocusIn, true);
		document.addEventListener("focusout", onFocusOut, true);
		document.addEventListener("keydown", onKeyDown, true);
		return () => {
			document.removeEventListener("focusin", onFocusIn, true);
			document.removeEventListener("focusout", onFocusOut, true);
			document.removeEventListener("keydown", onKeyDown, true);
		};
	}, []);

	// Cleanup hover grace timer
	useEffect(() => {
		return () => {
			if (hoverLeaveTimerRef.current) clearTimeout(hoverLeaveTimerRef.current);
		};
	}, []);

	// Position synchronously before first paint to prevent any initial jump
	useLayoutEffect(() => {
		if (initializedPosRef.current) return;
		const vw = window.innerWidth;
		if (vw <= 0) return;
		const pad = 16;
		const minX = halfW + pad;
		const maxX = Math.max(minX, vw - halfW - pad);
		const spawnX = Math.max(minX, Math.min(maxX, vw - halfW - Math.min(84, vw * 0.08)));
		initializedPosRef.current = true;
		roamStateRef.current = createInitialRoamState(spawnX);
		if (actorRef.current) {
			actorRef.current.style.transform = `translate3d(${Math.round((spawnX - halfW) * 10) / 10}px, 0, 0)`;
		}
	}, [halfW]);

	// 60fps classroom podium locomotion & DOM transform loop
	useEffect(() => {
		let rafId = 0;
		let lastTime = performance.now();

		const tick = (now: number) => {
			const dt = Math.min((now - lastTime) / 1000, 0.05);
			lastTime = now;

			const {
				speaking: isSpeaking,
				expression: expr,
				hasReactionOverride: hasReaction,
				roamPaused: isPaused,
				halfW: currentHalfW,
				actorHeight,
			} = livePropsRef.current;

			const vw = window.innerWidth;
			const pad = 16;
			const minX = currentHalfW + pad;
			const maxX = Math.max(minX, vw - currentHalfW - pad);

			// First-frame spawn: place cleanly on the right podium margin (familiar & unobtrusive)
			if (!initializedPosRef.current && vw > 0) {
				initializedPosRef.current = true;
				const spawnX = Math.max(minX, Math.min(maxX, vw - currentHalfW - Math.min(84, vw * 0.08)));
				roamStateRef.current = createInitialRoamState(spawnX);
			}

			// Determine active typing avoid zone (active when an input is focused or typed in recently)
			const recentlyTyped = now - lastTypeTsRef.current < 2600;
			const typingEl = activeInputRef.current && activeInputRef.current.isConnected ? activeInputRef.current : null;
			const avoidZone = typingEl && (document.activeElement === typingEl || recentlyTyped)
				? measureAvoidZone(typingEl, actorHeight)
				: null;

			const activity = deriveRoamActivity({
				speaking: isSpeaking,
				expression: expr,
				hasReactionOverride: hasReaction,
			});

			const next = stepCompanionRoam(
				roamStateRef.current,
				{
					minX,
					maxX,
					activity,
					paused: isPaused,
					hovered: hoveredRef.current,
					dragging: draggingRef.current,
					avoidZone,
					halfWidth: currentHalfW,
				},
				dt,
			);
			roamStateRef.current = next;

			// Decay transient drag hair impulse smoothly
			dragImpulseRef.current *= Math.exp(-dt * 12);
			if (Math.abs(dragImpulseRef.current) < 0.01) dragImpulseRef.current = 0;

			// Publish 60fps locomotion snapshot to LayeredCompanionCanvas (zero React allocations)
			const snap = motionRef.current;
			snap.walkVelNorm = Math.max(-1, Math.min(1, next.vx / 72));
			snap.gaitPhase = next.gaitPhase;
			snap.gaitStrength = next.gaitStrength;
			snap.facing = next.facing;
			snap.facingScale = next.facingScale;
			snap.dragImpulse = dragImpulseRef.current;

			// Apply GPU-accelerated horizontal position directly to DOM
			const actor = actorRef.current;
			if (actor) {
				const leftPx = Math.round((next.x - currentHalfW) * 10) / 10;
				actor.style.transform = `translate3d(${leftPx}px, 0, 0)`;
			}

			// Keep speech bubble clamped inside viewport margins even when teacher reaches screen edges
			const bubbleEl = bubbleRef.current;
			if (bubbleEl) {
				const bw = bubbleEl.offsetWidth || 220;
				const idealLeft = next.x - bw * 0.5;
				const clampedLeft = Math.max(12, Math.min(vw - bw - 12, idealLeft));
				const shift = clampedLeft - idealLeft;
				bubbleEl.style.transform = `translate3d(calc(-50% + ${Math.round(shift)}px), 0, 0)`;
			}

			// Soft-fade & click-through while crossing over an actively typed input box
			const shouldFade = !draggingRef.current && Boolean(avoidZone) && isOverlappingAvoidZone(next.x, currentHalfW, avoidZone);
			if (shouldFade !== dodgeFadedRef.current) {
				dodgeFadedRef.current = shouldFade;
				setDodgeFaded(shouldFade);
			}

			rafId = requestAnimationFrame(tick);
		};

		rafId = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(rafId);
	}, []);

	// Smart gesture splitter: head/cheek touch = head-pat rubbing / cheek squish; body drag = move along podium
	const dragMetaRef = useRef<{
		pointerId: number;
		mode: "move" | "head_pat" | "cheek_pinch" | "glasses_tap";
		zone: CompanionHitZone;
		startClientX: number;
		startClientY: number;
		startActorX: number;
		lastClientX: number;
		lastTime: number;
		rubDistance: number;
		patCompleted: boolean;
		moved: boolean;
	} | null>(null);

	const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
		if (e.button !== 0) return;
		if ((e.target as HTMLElement).closest("button")) return;
		const actor = actorRef.current;
		const mirrorSign: 1 | -1 = motionRef.current.facingScale > 0 ? -1 : 1;
		const zone: CompanionHitZone =
			(actor
				? hitTestCompanionZone(
						clientPointToVirtual(actor, e.clientX, e.clientY, DEFAULT_COMPANION_VIEWPORT, mirrorSign).vx,
						clientPointToVirtual(actor, e.clientX, e.clientY, DEFAULT_COMPANION_VIEWPORT, mirrorSign).vy,
						glassesOn,
					)
				: null) ?? "body";

		const mode: "move" | "head_pat" | "cheek_pinch" | "glasses_tap" =
			zone === "head"
				? "head_pat"
				: zone === "cheek_l" || zone === "cheek_r"
					? "cheek_pinch"
					: zone === "glasses"
						? "glasses_tap"
						: "move";

		e.currentTarget.setPointerCapture(e.pointerId);
		dragMetaRef.current = {
			pointerId: e.pointerId,
			mode,
			zone,
			startClientX: e.clientX,
			startClientY: e.clientY,
			startActorX: roamStateRef.current.x,
			lastClientX: e.clientX,
			lastTime: performance.now(),
			rubDistance: 0,
			patCompleted: false,
			moved: false,
		};

		if (mode === "head_pat") {
			touchRef.current = {
				zone: "head",
				headPatProgress: 0.08,
				headPatVelocity: 0,
				cheekPinchSide: null,
				cheekPinchDx: 0,
				cheekPinchDy: 0,
				pressStrength: 0.85,
			};
		} else if (mode === "cheek_pinch") {
			touchRef.current = {
				zone,
				headPatProgress: 0,
				headPatVelocity: 0,
				cheekPinchSide: zone === "cheek_l" ? "l" : "r",
				cheekPinchDx: zone === "cheek_l" ? 8 : -8,
				cheekPinchDy: 4,
				pressStrength: 0.9,
			};
		}
	};

	const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
		const meta = dragMetaRef.current;
		if (!meta || meta.pointerId !== e.pointerId) return;

		const now = performance.now();
		const stepDt = Math.max(0.008, (now - meta.lastTime) / 1000);
		const stepDx = e.clientX - meta.lastClientX;
		const totalDx = e.clientX - meta.startClientX;
		const totalDy = e.clientY - meta.startClientY;
		meta.lastClientX = e.clientX;
		meta.lastTime = now;

		if (!meta.moved && Math.hypot(totalDx, totalDy) > 6) {
			meta.moved = true;
			if (meta.mode === "move") {
				draggingRef.current = true;
				setDragging(true);
			}
		}

		if (meta.mode === "head_pat") {
			meta.rubDistance += Math.abs(stepDx);
			const progress = Math.max(0, Math.min(1, meta.rubDistance / 185));
			touchRef.current = {
				zone: "head",
				headPatProgress: progress,
				headPatVelocity: Math.max(-1, Math.min(1, stepDx / (stepDt * 300))),
				cheekPinchSide: null,
				cheekPinchDx: 0,
				cheekPinchDy: 0,
				pressStrength: 1,
			};
			if (progress >= 1 && !meta.patCompleted) {
				meta.patCompleted = true;
				onHeadPatComplete();
			}
			return;
		}

		if (meta.mode === "cheek_pinch") {
			const rect = actorRef.current?.getBoundingClientRect();
			const scale = rect
				? Math.min(rect.width / DEFAULT_COMPANION_VIEWPORT.w, rect.height / DEFAULT_COMPANION_VIEWPORT.h)
				: 0.3;
			const vdx = totalDx / Math.max(scale, 0.15);
			const vdy = totalDy / Math.max(scale, 0.15);
			touchRef.current = {
				zone: meta.zone,
				headPatProgress: 0,
				headPatVelocity: 0,
				cheekPinchSide: meta.zone === "cheek_l" ? "l" : "r",
				cheekPinchDx: Math.max(-28, Math.min(28, vdx * 0.65)),
				cheekPinchDy: Math.max(-22, Math.min(22, vdy * 0.65)),
				pressStrength: 1,
			};
			return;
		}

		if (meta.mode !== "move" || !meta.moved) return;

		const vw = window.innerWidth;
		const pad = 16;
		const minX = halfW + pad;
		const maxX = Math.max(minX, vw - halfW - pad);
		const nextX = Math.max(minX, Math.min(maxX, meta.startActorX + totalDx));

		const state = roamStateRef.current;
		state.x = nextX;
		state.targetX = nextX;
		if (Math.abs(stepDx) > 1.5) {
			state.facing = stepDx > 0 ? 1 : -1;
		}
		const dragVx = stepDx / stepDt;
		dragImpulseRef.current = Math.max(-1.5, Math.min(1.5, dragVx / 340));
	};

	const finishDragOrTap = (e: React.PointerEvent<HTMLDivElement>, cancelled = false) => {
		const meta = dragMetaRef.current;
		if (!meta || meta.pointerId !== e.pointerId) return;
		dragMetaRef.current = null;
		if (e.currentTarget.hasPointerCapture(e.pointerId)) {
			e.currentTarget.releasePointerCapture(e.pointerId);
		}
		touchRef.current = {
			zone: null,
			headPatProgress: 0,
			headPatVelocity: 0,
			cheekPinchSide: null,
			cheekPinchDx: 0,
			cheekPinchDy: 0,
			pressStrength: 0,
		};

		if (meta.mode === "move" && meta.moved) {
			draggingRef.current = false;
			setDragging(false);
			roamStateRef.current.pauseRemaining = 6.0;
			roamStateRef.current.phase = "pausing";
		} else if (!cancelled) {
			if (meta.mode === "head_pat" && meta.patCompleted) {
				return;
			}
			onTapZone(meta.zone);
		}
	};

	const handleEnter = () => {
		if (hoverLeaveTimerRef.current) {
			clearTimeout(hoverLeaveTimerRef.current);
			hoverLeaveTimerRef.current = null;
		}
		hoveredRef.current = true;
		setHovered(true);
	};

	const handleLeave = () => {
		if (hoverLeaveTimerRef.current) clearTimeout(hoverLeaveTimerRef.current);
		hoverLeaveTimerRef.current = setTimeout(() => {
			hoveredRef.current = false;
			setHovered(false);
		}, 180);
	};

	const exprMeta = EXPRESSION_BY_ID[expression];
	const isAudioSpeaking = Boolean(tts?.isSpeakingAudio);
	const effectiveSpeaking = speaking || isAudioSpeaking;

	const handleQuickTtsButton = () => {
		if (!tts) return;
		if (tts.isSpeakingAudio || tts.queuedCount > 0) {
			tts.stopAll();
			return;
		}
		tts.updatePrefs({ enabled: !tts.prefs.enabled });
	};

	return (
		<div
			data-testid="companion-roam-stage"
			aria-label="AI 伴学老师讲台漫步层"
			className="pointer-events-none fixed inset-x-0 bottom-0 z-30 h-0 overflow-visible"
		>
			<div
				ref={actorRef}
				data-testid="companion-roam-actor"
				onPointerEnter={handleEnter}
				onPointerLeave={handleLeave}
				onPointerDown={handlePointerDown}
				onPointerMove={handlePointerMove}
				onPointerUp={(e) => finishDragOrTap(e, false)}
				onPointerCancel={(e) => finishDragOrTap(e, true)}
				style={{
					width: `${preset.w}px`,
					height: `${preset.h}px`,
					transform: "translate3d(0px, 0, 0)",
				}}
				className={`absolute bottom-0 left-0 select-none will-change-transform transition-opacity duration-200 ${
					dodgeFaded ? "pointer-events-none opacity-30" : "pointer-events-auto opacity-100"
				} ${dragging ? "cursor-grabbing" : "cursor-grab"}`}
			>
				{/* Encouraging speech bubble anchored cleanly above the teacher's head */}
				{bubble && (
					<button
						ref={bubbleRef}
						type="button"
						onClick={(e) => {
							e.stopPropagation();
							onDismissBubble();
						}}
						data-testid="companion-bubble"
						style={{ transform: "translate3d(-50%, 0, 0)" }}
						className="animate-in fade-in slide-in-from-bottom-1 pointer-events-auto absolute bottom-full left-1/2 z-20 mb-2 w-max max-w-[240px] cursor-pointer rounded-2xl border border-border/80 bg-card/95 px-3 py-2 text-left text-xs leading-relaxed text-foreground shadow-md backdrop-blur-md transition-opacity hover:opacity-90"
					>
						{bubble}
					</button>
				)}

				{/* Minimal hover-only toolbar (completely invisible during normal frameless walking) */}
				<div
					data-testid="companion-roam-toolbar"
					className={`absolute right-1/2 bottom-2 z-20 flex translate-x-1/2 items-center gap-0.5 whitespace-nowrap rounded-full border border-border/80 bg-card/90 px-1.5 py-1 shadow-lg backdrop-blur-md transition-all duration-150 ${
						hovered && !dragging && !dodgeFaded
							? "pointer-events-auto translate-y-0 opacity-100"
							: "pointer-events-none translate-y-1 opacity-0"
					}`}
				>
					<span className="flex items-center gap-1 px-1 text-[10px] font-medium text-muted-foreground">
						<span
							className={`size-1.5 rounded-full ${
								effectiveSpeaking
									? "animate-pulse bg-emerald-500"
									: expression === "thinking"
										? "animate-pulse bg-amber-500"
										: "bg-primary/70"
							}`}
						/>
						<span data-testid="companion-expression-badge">
							{isAudioSpeaking ? "朗读中" : speaking ? "讲解中" : exprMeta.shortLabel}
						</span>
						{stats.streak > 0 && (
							<span
								data-testid="companion-streak"
								className={`ml-0.5 inline-flex items-center gap-0.5 ${
									stats.streak >= 3 ? "text-amber-500" : "text-foreground"
								}`}
							>
								<FlameIcon className="size-2.5" />
								{stats.streak}
							</span>
						)}
					</span>

					<span className="mx-0.5 h-3 w-px bg-border/80" aria-hidden />

					<button
						type="button"
						onClick={onToggleRoamPaused}
						title={roamPaused ? "继续左右走动" : "定在当前位置"}
						data-testid="companion-roam-pause-toggle"
						className={`flex size-6 items-center justify-center rounded-full transition-colors hover:bg-accent ${
							roamPaused ? "bg-primary/15 text-primary" : "text-muted-foreground hover:text-foreground"
						}`}
					>
						{roamPaused ? <FootprintsIcon className="size-3.5" /> : <PauseIcon className="size-3.5" />}
					</button>

					<button
						type="button"
						onClick={onCycleRoamSize}
						title={`切换尺寸（当前：${preset.label}）`}
						data-testid="companion-roam-size-toggle"
						className="flex h-6 items-center justify-center rounded-full px-1.5 text-[10px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						{preset.label}
					</button>

					{tts && (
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
							className={`flex size-6 items-center justify-center rounded-full transition-colors hover:bg-accent ${
								isAudioSpeaking
									? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
									: tts.prefs.enabled
										? "text-primary hover:text-primary"
										: "text-muted-foreground/70 hover:text-foreground"
							}`}
						>
							{isAudioSpeaking ? (
								<SquareIcon className="size-3 fill-current" />
							) : (
								<AudioLinesIcon className={`size-3.5 ${tts.queuedCount > 0 ? "animate-pulse" : ""}`} />
							)}
						</button>
					)}

					<button
						type="button"
						onClick={onToggleMuted}
						title={muted ? "开启轻柔提示音效" : "静音提示音效"}
						data-testid="companion-mute-toggle"
						className="flex size-6 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						{muted ? <VolumeXIcon className="size-3.5" /> : <Volume2Icon className="size-3.5" />}
					</button>

					<button
						type="button"
						onClick={onOpenFocus}
						title="进入近景特写互动（摸头 / 捏脸 / 羁绊 / 装扮）"
						data-testid="companion-roam-focus-toggle"
						className="flex size-6 items-center justify-center rounded-full text-rose-500 transition-colors hover:bg-rose-500/15 hover:text-rose-400"
					>
						<Maximize2Icon className="size-3.5" />
					</button>

					<button
						type="button"
						onClick={onToggleGlasses}
						title={glassesOn ? "摘下眼镜" : "戴上眼镜"}
						data-testid="companion-roam-glasses-toggle"
						className={`flex size-6 items-center justify-center rounded-full transition-colors hover:bg-accent ${
							glassesOn ? "text-primary" : "text-muted-foreground hover:text-foreground"
						}`}
					>
						<GlassesIcon className="size-3.5" />
					</button>

					<button
						type="button"
						onClick={onCycleDockMode}
						title="切换到右侧伴学栏（漫步讲台 → 右侧栏 → 悬浮窗）"
						data-testid="companion-dock-toggle"
						className="flex size-6 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						<PanelRightIcon className="size-3.5" />
					</button>

					<button
						type="button"
						onClick={onClose}
						title="收起伴学老师"
						data-testid="companion-close"
						className="flex size-6 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						<XIcon className="size-3.5" />
					</button>
				</div>

				{/* Character renderer (transparent frameless WebGL 2.5D engine or real Cubism runtime) */}
				{engine === "layered" ? (
					<LayeredCompanionCanvas
						expression={expression}
						speaking={effectiveSpeaking}
						speechPulse={speechPulse}
						effect={effect}
						effectTick={effectTick}
						glassesOn={glassesOn}
						audioLevelRef={tts?.audioLevelRef}
						motionRef={motionRef}
						externalTouchRef={touchRef}
						interactiveZones={false}
						frameless
						className="h-full w-full"
					/>
				) : (
					<div className="h-full w-full overflow-hidden rounded-2xl border border-border/80 bg-card/90 shadow-lg backdrop-blur-md">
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
					</div>
				)}
			</div>
		</div>
	);
}
