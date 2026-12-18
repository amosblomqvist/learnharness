"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import {
	hitTestCompanionZone,
	isInteractiveTouchZone,
	type CompanionEffect,
	type CompanionExpression,
	type CompanionHitZone,
	type CompanionLiveTouchState,
	type CompanionMotionSnapshot,
} from "@/src/core";
import {
	clamp,
	createInitialRigState,
	resolveLayerSpec,
	stepRigPhysics,
} from "./webgl-live2d/physics";
import { WebGLLive2DRenderer } from "./webgl-live2d/renderer";
import type {
	CompanionManifest,
	CompanionViewport,
	Particle,
	ResolvedLayerSpec,
} from "./webgl-live2d/types";

export const DEFAULT_COMPANION_VIEWPORT: CompanionViewport = {
	x: 158,
	y: 36,
	w: 708,
	h: 948,
};

export interface LayeredCompanionCanvasProps {
	expression: CompanionExpression;
	speaking: boolean;
	/** Monotonically increasing tick whenever new streamed text arrives (drives natural syllable cadence). */
	speechPulse: number;
	effect: CompanionEffect;
	/** Monotonically increasing tick whenever a new reaction effect triggers. */
	effectTick: number;
	/** Whether the teacher is currently wearing glasses (smooth slide & fade). */
	glassesOn?: boolean;
	/** True inside the dedicated close-up Focus interaction stage. */
	focusMode?: boolean;
	/** Optional 60fps real audio RMS envelope (0..1) from Web Audio AnalyserNode for true lip-sync. */
	audioLevelRef?: RefObject<number>;
	/** Optional 60fps roaming locomotion ref (walk velocity, gait phase, turn scale). */
	motionRef?: RefObject<CompanionMotionSnapshot | null>;
	/** Frameless transparent podium mode (soft ground shadow, clean hover/drag cursor). */
	frameless?: boolean;
	/**
	 * When true, this canvas handles pointer-down/move/up directly for head-pat rubbing,
	 * cheek pinching, and zone tapping. When false (e.g. managed by CompanionRoamStage),
	 * pass `externalTouchRef` to drive live touch deformations.
	 */
	interactiveZones?: boolean;
	/** Optional externally driven 60fps touch state ref (used by CompanionRoamStage gesture splitter). */
	externalTouchRef?: RefObject<CompanionLiveTouchState | null>;
	onTap?: () => void;
	onTapZone?: (zone: CompanionHitZone) => void;
	onHeadPatComplete?: () => void;
	onHoverZoneChange?: (zone: CompanionHitZone | null) => void;
	className?: string;
}

/** Convert screen-space client coordinates to virtual 1024x1024 character coordinates. */
export function clientPointToVirtual(
	el: HTMLElement,
	clientX: number,
	clientY: number,
	viewport: CompanionViewport = DEFAULT_COMPANION_VIEWPORT,
	mirrorSign: 1 | -1 = 1,
): { vx: number; vy: number } {
	const rect = el.getBoundingClientRect();
	if (rect.width <= 0 || rect.height <= 0) return { vx: 512, vy: 512 };
	const lx = clientX - rect.left;
	const ly = clientY - rect.top;
	const scale = Math.min(rect.width / viewport.w, rect.height / viewport.h);
	const drawW = viewport.w * scale;
	const drawH = viewport.h * scale;
	const offsetX = (rect.width - drawW) * 0.5;
	const offsetY = rect.height - drawH;
	const rawVx = viewport.x + (lx - offsetX) / Math.max(scale, 0.001);
	const vy = viewport.y + (ly - offsetY) / Math.max(scale, 0.001);
	const vx = mirrorSign < 0 ? 1024 - rawVx : rawVx;
	return { vx, vy };
}

function drawStar(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, rot: number): void {
	ctx.save();
	ctx.translate(x, y);
	ctx.rotate(rot);
	ctx.beginPath();
	for (let i = 0; i < 8; i++) {
		const angle = (i * Math.PI) / 4;
		const rad = i % 2 === 0 ? r : r * 0.36;
		const px = Math.cos(angle) * rad;
		const py = Math.sin(angle) * rad;
		if (i === 0) ctx.moveTo(px, py);
		else ctx.lineTo(px, py);
	}
	ctx.closePath();
	ctx.fill();
	ctx.restore();
}

function drawHeart(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, rot: number): void {
	ctx.save();
	ctx.translate(x, y);
	ctx.rotate(rot);
	ctx.beginPath();
	ctx.moveTo(0, r * 0.35);
	ctx.bezierCurveTo(-r * 0.9, -r * 0.35, -r * 0.6, -r * 1.05, 0, -r * 0.42);
	ctx.bezierCurveTo(r * 0.6, -r * 1.05, r * 0.9, -r * 0.35, 0, r * 0.35);
	ctx.closePath();
	ctx.fill();
	ctx.restore();
}

function paintOverlay(
	ctx: CanvasRenderingContext2D,
	targetW: number,
	targetH: number,
	viewport: CompanionViewport,
	opts: {
		frameless: boolean;
		stepBobY: number;
		warmGlow: number;
		headPatProgress: number;
		particles: readonly Particle[];
	},
): void {
	ctx.setTransform(1, 0, 0, 1, 0, 0);
	ctx.clearRect(0, 0, targetW, targetH);

	const scale = Math.min(targetW / viewport.w, targetH / viewport.h);
	const drawW = viewport.w * scale;
	const drawH = viewport.h * scale;
	const offsetX = (targetW - drawW) * 0.5;
	const offsetY = targetH - drawH;

	ctx.save();
	ctx.translate(offsetX, offsetY);
	ctx.scale(scale, scale);
	ctx.translate(-viewport.x, -viewport.y);

	// Soft warm ambient halo on encouragement / head-pat bliss
	if (opts.warmGlow > 0.01 || opts.headPatProgress > 0.05) {
		const intensity = Math.max(opts.warmGlow, opts.headPatProgress * 0.72);
		const grad = ctx.createRadialGradient(512, 310, 40, 512, 310, 340);
		grad.addColorStop(0, `rgba(251, 182, 206, ${0.2 * intensity})`);
		grad.addColorStop(0.55, `rgba(253, 224, 71, ${0.1 * intensity})`);
		grad.addColorStop(1, "rgba(253, 164, 175, 0)");
		ctx.fillStyle = grad;
		ctx.fillRect(viewport.x, viewport.y, viewport.w, viewport.h);
	}

	// Soft podium floor shadow in frameless roaming mode
	if (opts.frameless) {
		const shadowW = 240 - Math.abs(opts.stepBobY) * 2.2;
		const sy = viewport.y + viewport.h - 6;
		const shadowGrad = ctx.createRadialGradient(512, sy, 12, 512, sy, shadowW);
		shadowGrad.addColorStop(0, "rgba(15, 23, 42, 0.24)");
		shadowGrad.addColorStop(0.55, "rgba(15, 23, 42, 0.08)");
		shadowGrad.addColorStop(1, "rgba(15, 23, 42, 0)");
		ctx.fillStyle = shadowGrad;
		ctx.fillRect(viewport.x, sy - 38, viewport.w, 44);
	}

	// Live head-pat progress arc above her crown while rubbing
	if (opts.headPatProgress > 0.03) {
		const p = clamp(opts.headPatProgress, 0, 1);
		const cx = 512;
		const cy = 58;
		const barW = 136;
		const barH = 11;
		ctx.save();
		ctx.fillStyle = "rgba(15, 23, 42, 0.45)";
		ctx.beginPath();
		ctx.roundRect(cx - barW * 0.5, cy - barH * 0.5, barW, barH, 6);
		ctx.fill();
		const fillGrad = ctx.createLinearGradient(cx - barW * 0.5, 0, cx + barW * 0.5, 0);
		fillGrad.addColorStop(0, "#fb7185");
		fillGrad.addColorStop(1, "#f472b6");
		ctx.fillStyle = fillGrad;
		ctx.beginPath();
		ctx.roundRect(cx - barW * 0.5 + 2, cy - barH * 0.5 + 2, Math.max(6, (barW - 4) * p), barH - 4, 4);
		ctx.fill();
		ctx.restore();
	}

	// Floating sparkles, dots, and affection hearts
	for (const p of opts.particles) {
		ctx.save();
		ctx.globalAlpha = clamp(p.alpha, 0, 1);
		ctx.fillStyle = p.color;
		if (p.kind === "heart") {
			drawHeart(ctx, p.x, p.y, p.size, p.rot);
		} else if (p.kind === "star") {
			drawStar(ctx, p.x, p.y, p.size, p.rot);
		} else {
			ctx.beginPath();
			ctx.arc(p.x, p.y, p.size * 0.52, 0, Math.PI * 2);
			ctx.fill();
		}
		ctx.restore();
	}

	ctx.restore();
}

export function LayeredCompanionCanvas({
	expression,
	speaking,
	speechPulse,
	effect,
	effectTick,
	glassesOn = true,
	focusMode = false,
	audioLevelRef,
	motionRef,
	frameless = false,
	interactiveZones = true,
	externalTouchRef,
	onTap,
	onTapZone,
	onHeadPatComplete,
	onHoverZoneChange,
	className = "",
}: LayeredCompanionCanvasProps) {
	const containerRef = useRef<HTMLDivElement | null>(null);
	const glCanvasRef = useRef<HTMLCanvasElement | null>(null);
	const fxCanvasRef = useRef<HTMLCanvasElement | null>(null);

	const [loadedCount, setLoadedCount] = useState(0);
	const [totalLayers, setTotalLayers] = useState(0);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [hoverZone, setHoverZone] = useState<CompanionHitZone | null>(null);

	const propsRef = useRef({
		expression,
		speaking,
		speechPulse,
		effect,
		effectTick,
		glassesOn,
		focusMode,
		audioLevelRef,
		motionRef,
		frameless,
		externalTouchRef,
		onTap,
		onTapZone,
		onHeadPatComplete,
		onHoverZoneChange,
	});
	propsRef.current = {
		expression,
		speaking,
		speechPulse,
		effect,
		effectTick,
		glassesOn,
		focusMode,
		audioLevelRef,
		motionRef,
		frameless,
		externalTouchRef,
		onTap,
		onTapZone,
		onHeadPatComplete,
		onHoverZoneChange,
	};

	const assetsRef = useRef<{
		manifest: CompanionManifest;
		viewport: CompanionViewport;
		layers: ResolvedLayerSpec[];
		renderer: WebGLLive2DRenderer | null;
	} | null>(null);

	const pointerRef = useRef({ tx: 0, ty: 0, inside: false });

	// Internal touch state (used when interactiveZones=true, e.g. panel/floating/focus)
	const internalTouchRef = useRef<CompanionLiveTouchState>({
		zone: null,
		headPatProgress: 0,
		headPatVelocity: 0,
		cheekPinchSide: null,
		cheekPinchDx: 0,
		cheekPinchDy: 0,
		pressStrength: 0,
	});

	const gestureRef = useRef<{
		pointerId: number;
		zone: CompanionHitZone;
		startX: number;
		startY: number;
		lastX: number;
		lastTime: number;
		rubDistance: number;
		patCompleted: boolean;
		moved: boolean;
	} | null>(null);

	// Load manifest + WebP sprites & upload to GPU WebGL ArtMesh renderer once
	useEffect(() => {
		let cancelled = false;
		let renderer: WebGLLive2DRenderer | null = null;

		async function load() {
			try {
				const ASSET_REV = "v5.7";
				const res = await fetch(`/companion/teacher/manifest.json?v=${ASSET_REV}`, { cache: "no-store" });
				if (!res.ok) throw new Error(`HTTP ${res.status}`);
				const manifest = (await res.json()) as CompanionManifest;
				if (cancelled) return;
				setTotalLayers(manifest.layers.length);

				let done = 0;
				const loaded = await Promise.all(
					manifest.layers.map(
						(spec) =>
							new Promise<{ spec: ResolvedLayerSpec; img: HTMLImageElement }>((resolve, reject) => {
								const img = new Image();
								img.decoding = "async";
								img.onload = () => {
									done += 1;
									if (!cancelled) setLoadedCount(done);
									resolve({ spec: resolveLayerSpec(spec), img });
								};
								img.onerror = () => reject(new Error(`Failed to load ${spec.src}`));
								img.src = `${spec.src}?v=${ASSET_REV}`;
							}),
					),
				);
				if (cancelled) return;

				const glCanvas = glCanvasRef.current;
				if (!glCanvas) return;
				renderer = new WebGLLive2DRenderer(glCanvas);
				renderer.uploadLayers(loaded);

				const viewport = manifest.viewport ?? DEFAULT_COMPANION_VIEWPORT;
				assetsRef.current = {
					manifest,
					viewport,
					layers: loaded.map((x) => x.spec),
					renderer,
				};
			} catch (err) {
				if (!cancelled) {
					setLoadError(err instanceof Error ? err.message : "Failed to load WebGL Live2D assets");
				}
			}
		}

		void load();
		return () => {
			cancelled = true;
			renderer?.dispose();
			assetsRef.current = null;
		};
	}, []);

	// Smooth window-wide gaze tracking
	useEffect(() => {
		const onMove = (e: PointerEvent) => {
			const container = containerRef.current;
			if (!container) return;
			const rect = container.getBoundingClientRect();
			if (rect.width <= 0 || rect.height <= 0) return;
			const cx = rect.left + rect.width * 0.5;
			const cy = rect.top + rect.height * 0.28;
			const dx = (e.clientX - cx) / Math.max(window.innerWidth * 0.42, 260);
			const dy = (e.clientY - cy) / Math.max(window.innerHeight * 0.42, 240);
			pointerRef.current.tx = clamp(dx, -1, 1);
			pointerRef.current.ty = clamp(dy, -1, 1);
			pointerRef.current.inside = true;
		};
		const onLeave = () => {
			pointerRef.current.tx = 0;
			pointerRef.current.ty = 0;
			pointerRef.current.inside = false;
		};
		window.addEventListener("pointermove", onMove, { passive: true });
		window.addEventListener("pointerleave", onLeave);
		return () => {
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerleave", onLeave);
		};
	}, []);

	// Main 60fps WebGL 2.5D mesh deformation & soft-body physics loop
	useEffect(() => {
		let rafId = 0;
		let lastTime = performance.now();
		const rig = createInitialRigState(
			propsRef.current.speechPulse,
			propsRef.current.effectTick,
			propsRef.current.glassesOn,
		);

		const frame = (now: number) => {
			const dt = Math.min((now - lastTime) / 1000, 0.05);
			lastTime = now;
			const t = now / 1000;

			const glCanvas = glCanvasRef.current;
			const fxCanvas = fxCanvasRef.current;
			const assets = assetsRef.current;
			if (!glCanvas || !fxCanvas || !assets || !assets.renderer) {
				rafId = requestAnimationFrame(frame);
				return;
			}

			const dpr = Math.min(window.devicePixelRatio || 1, 2);
			const cssW = glCanvas.clientWidth;
			const cssH = glCanvas.clientHeight;
			if (cssW <= 0 || cssH <= 0) {
				rafId = requestAnimationFrame(frame);
				return;
			}
			const targetW = Math.round(cssW * dpr);
			const targetH = Math.round(cssH * dpr);
			if (glCanvas.width !== targetW || glCanvas.height !== targetH) {
				glCanvas.width = targetW;
				glCanvas.height = targetH;
			}
			if (fxCanvas.width !== targetW || fxCanvas.height !== targetH) {
				fxCanvas.width = targetW;
				fxCanvas.height = targetH;
			}

			const p = propsRef.current;
			const activeTouch = p.externalTouchRef?.current ?? internalTouchRef.current;

			// Gently decay head-pat progress when user lifts finger
			if (!gestureRef.current && internalTouchRef.current.headPatProgress > 0) {
				internalTouchRef.current.headPatProgress = Math.max(
					0,
					internalTouchRef.current.headPatProgress - dt * 0.9,
				);
				internalTouchRef.current.headPatVelocity *= Math.exp(-dt * 12);
				internalTouchRef.current.pressStrength = Math.max(0, internalTouchRef.current.pressStrength - dt * 5);
			}

			const step = stepRigPhysics(rig, assets.layers, {
				dt,
				time: t,
				expression: p.expression,
				speaking: p.speaking,
				speechPulse: p.speechPulse,
				effect: p.effect,
				effectTick: p.effectTick,
				glassesOn: p.glassesOn,
				audioLevel: p.audioLevelRef?.current ?? 0,
				pointerX: pointerRef.current.tx,
				pointerY: pointerRef.current.ty,
				pointerInside: pointerRef.current.inside,
				motion: p.motionRef?.current ?? null,
				touch: activeTouch,
				focusMode: p.focusMode,
			});

			assets.renderer.render(
				targetW,
				targetH,
				assets.viewport,
				{
					pivots: assets.manifest.pivots,
					rig,
					time: t,
					breath: step.breath,
					stepBobY: step.stepBobY,
					stepSwayX: step.stepSwayX,
					stepRoll: step.stepRoll,
					walkForwardLean: step.walkForwardLean,
					strideSin: step.strideSin,
					gaitStrength: step.gaitStrength,
					mirrorScaleX: step.mirrorScaleX,
					eyeOpenScale: step.eyeOpenScale,
					speaking: p.speaking,
					expression: p.expression,
				},
				step.blinkSmileBoost,
			);

			const fxCtx = fxCanvas.getContext("2d");
			if (fxCtx) {
				paintOverlay(fxCtx, targetW, targetH, assets.viewport, {
					frameless: p.frameless,
					stepBobY: step.stepBobY,
					warmGlow: rig.warmGlow,
					headPatProgress: activeTouch?.headPatProgress ?? 0,
					particles: rig.particles,
				});
			}

			rafId = requestAnimationFrame(frame);
		};

		rafId = requestAnimationFrame(frame);
		return () => cancelAnimationFrame(rafId);
	}, []);

	// Interactive pointer handlers (when interactiveZones=true)
	const resolveZoneAt = (clientX: number, clientY: number): CompanionHitZone | null => {
		const el = containerRef.current;
		if (!el) return null;
		const viewport = assetsRef.current?.viewport ?? DEFAULT_COMPANION_VIEWPORT;
		const motion = propsRef.current.motionRef?.current;
		const mirrorSign: 1 | -1 = motion && motion.facingScale > 0 ? -1 : 1;
		const { vx, vy } = clientPointToVirtual(el, clientX, clientY, viewport, mirrorSign);
		return hitTestCompanionZone(vx, vy, propsRef.current.glassesOn);
	};

	const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
		if (!interactiveZones) return;
		const g = gestureRef.current;
		if (!g || g.pointerId !== e.pointerId) {
			const z = resolveZoneAt(e.clientX, e.clientY);
			if (z !== hoverZone) {
				setHoverZone(z);
				propsRef.current.onHoverZoneChange?.(z);
			}
			return;
		}

		const now = performance.now();
		const stepDt = Math.max(0.008, (now - g.lastTime) / 1000);
		const stepDx = e.clientX - g.lastX;
		const totalDx = e.clientX - g.startX;
		const totalDy = e.clientY - g.startY;
		g.lastX = e.clientX;
		g.lastTime = now;

		if (Math.hypot(totalDx, totalDy) > 6) {
			g.moved = true;
		}

		if (g.zone === "head") {
			g.rubDistance += Math.abs(stepDx);
			const progress = clamp(g.rubDistance / 210, 0, 1);
			internalTouchRef.current = {
				zone: "head",
				headPatProgress: progress,
				headPatVelocity: clamp(stepDx / (stepDt * 340), -1, 1),
				cheekPinchSide: null,
				cheekPinchDx: 0,
				cheekPinchDy: 0,
				pressStrength: 1,
			};
			if (progress >= 1 && !g.patCompleted) {
				g.patCompleted = true;
				propsRef.current.onHeadPatComplete?.();
			}
		} else if (g.zone === "cheek_l" || g.zone === "cheek_r") {
			const rect = containerRef.current?.getBoundingClientRect();
			const viewport = assetsRef.current?.viewport ?? DEFAULT_COMPANION_VIEWPORT;
			const scale = rect ? Math.min(rect.width / viewport.w, rect.height / viewport.h) : 0.4;
			const vdx = totalDx / Math.max(scale, 0.15);
			const vdy = totalDy / Math.max(scale, 0.15);
			internalTouchRef.current = {
				zone: g.zone,
				headPatProgress: 0,
				headPatVelocity: 0,
				cheekPinchSide: g.zone === "cheek_l" ? "l" : "r",
				cheekPinchDx: clamp(vdx * 0.65, -28, 28),
				cheekPinchDy: clamp(vdy * 0.65, -22, 22),
				pressStrength: 1,
			};
		}
	};

	const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
		if (!interactiveZones || e.button !== 0) return;
		const zone = resolveZoneAt(e.clientX, e.clientY) ?? "body";
		e.currentTarget.setPointerCapture(e.pointerId);
		gestureRef.current = {
			pointerId: e.pointerId,
			zone,
			startX: e.clientX,
			startY: e.clientY,
			lastX: e.clientX,
			lastTime: performance.now(),
			rubDistance: 0,
			patCompleted: false,
			moved: false,
		};
		if (zone === "head") {
			internalTouchRef.current = {
				zone: "head",
				headPatProgress: 0.08,
				headPatVelocity: 0,
				cheekPinchSide: null,
				cheekPinchDx: 0,
				cheekPinchDy: 0,
				pressStrength: 0.85,
			};
		} else if (zone === "cheek_l" || zone === "cheek_r") {
			internalTouchRef.current = {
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

	const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>, cancelled = false) => {
		if (!interactiveZones) return;
		const g = gestureRef.current;
		if (!g || g.pointerId !== e.pointerId) return;
		gestureRef.current = null;
		if (e.currentTarget.hasPointerCapture(e.pointerId)) {
			e.currentTarget.releasePointerCapture(e.pointerId);
		}
		internalTouchRef.current = {
			zone: null,
			headPatProgress: 0,
			headPatVelocity: 0,
			cheekPinchSide: null,
			cheekPinchDx: 0,
			cheekPinchDy: 0,
			pressStrength: 0,
		};

		if (cancelled) return;
		if (g.zone === "head" && g.patCompleted) {
			return; // Already fired onHeadPatComplete!
		}
		if (propsRef.current.onTapZone) {
			propsRef.current.onTapZone(g.zone);
		} else {
			propsRef.current.onTap?.();
		}
	};

	const isReady = totalLayers > 0 && loadedCount >= totalLayers;
	const interactiveCursor = interactiveZones
		? hoverZone === "head"
			? "cursor-grab"
			: isInteractiveTouchZone(hoverZone)
				? "cursor-pointer"
				: "cursor-pointer"
		: "";

	return (
		<div
			ref={containerRef}
			onPointerDown={interactiveZones ? handlePointerDown : undefined}
			onPointerMove={interactiveZones ? handlePointerMove : undefined}
			onPointerUp={interactiveZones ? (e) => handlePointerUp(e, false) : undefined}
			onPointerCancel={interactiveZones ? (e) => handlePointerUp(e, true) : undefined}
			onPointerLeave={() => {
				if (hoverZone !== null) {
					setHoverZone(null);
					propsRef.current.onHoverZoneChange?.(null);
				}
			}}
			className={`relative h-full w-full select-none overflow-hidden ${interactiveCursor} ${className}`}
			data-testid="companion-layered-canvas"
			data-renderer="webgl-2.5d"
		>
			<canvas
				ref={glCanvasRef}
				className="block h-full w-full"
				aria-label="AI 伴学老师 2.5D WebGL Live2D 动态立绘"
			/>
			<canvas
				ref={fxCanvasRef}
				className="pointer-events-none absolute inset-0 block h-full w-full"
				aria-hidden
			/>
			{!isReady && !loadError && !frameless && (
				<div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1.5 text-xs text-muted-foreground">
					<div className="h-5 w-5 animate-spin rounded-full border-2 border-primary/30 border-t-primary" />
					<span>加载 2.5D 立绘网格 ({loadedCount}/{totalLayers || "…"})</span>
				</div>
			)}
			{loadError && (
				<div className="absolute inset-0 flex items-center justify-center p-4 text-center text-xs text-destructive">
					Live2D 资源加载失败：{loadError}
				</div>
			)}
		</div>
	);
}
