"use client";

import { useEffect, useRef, useState } from "react";
import {
	EXPRESSION_BY_ID,
	type CompanionEffect,
	type CompanionExpression,
} from "@/src/core";

interface ManifestLayer {
	id: string;
	group: string;
	src: string;
	x: number;
	y: number;
	w: number;
	h: number;
	defaultVisible: boolean;
}

interface CompanionManifest {
	version: number;
	character: string;
	canvas: { width: number; height: number };
	pivots: {
		body: { x: number; y: number };
		neck: { x: number; y: number };
		head: { x: number; y: number };
		armR: { x: number; y: number };
		armL: { x: number; y: number };
		eyeR: { x: number; y: number };
		eyeL: { x: number; y: number };
	};
	layers: ManifestLayer[];
}

interface LoadedLayer extends ManifestLayer {
	img: HTMLImageElement;
}

interface Particle {
	x: number;
	y: number;
	vx: number;
	vy: number;
	size: number;
	alpha: number;
	life: number;
	maxLife: number;
	color: string;
	kind: "star" | "dot" | "heart";
}

export interface LayeredCompanionCanvasProps {
	expression: CompanionExpression;
	speaking: boolean;
	/** Monotonically increasing tick whenever new streamed text arrives (drives natural syllable cadence). */
	speechPulse: number;
	effect: CompanionEffect;
	/** Monotonically increasing tick whenever a new reaction effect triggers. */
	effectTick: number;
	onTap?: () => void;
	className?: string;
}

const HEAD_GROUPS = new Set([
	"02_Hair_Front",
	"03_Glasses",
	"04_Face_Expressions",
	"05_Head_Base",
]);

const FRONT_HAIR_IDS = new Set(["Hair_Bangs", "Hairpin"]);
const SIDE_HAIR_IDS = new Set(["Hair_Side_L", "Hair_Side_R"]);
const GLASSES_IDS = new Set(["Glasses_Frame", "Glasses_Lens"]);
const EYE_L_IDS = new Set(["Eye_White_L", "Eye_Iris_L", "Eye_Lash_L"]);
const EYE_R_IDS = new Set(["Eye_White_R", "Eye_Iris_R", "Eye_Lash_R"]);
const MOUTH_IDS = new Set(["Mouth_Smile", "Mouth_Open_O", "Mouth_Open_Happy", "Mouth_Flat_Think"]);
const GESTURE_IDS = new Set(["Hand_Point", "Hand_Glasses", "Hand_Chin", "Hand_Cheek"]);

// Viewport crop inside 1024x1024 virtual space (focuses crisply on head + bust + gestures)
const VIEW_X = 165;
const VIEW_Y = 26;
const VIEW_W = 694;
const VIEW_H = 850;

function lerp(a: number, b: number, t: number): number {
	return a + (b - a) * t;
}

function clamp(v: number, lo: number, hi: number): number {
	return Math.max(lo, Math.min(hi, v));
}

function drawStar(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
	ctx.beginPath();
	for (let i = 0; i < 8; i++) {
		const angle = (i * Math.PI) / 4;
		const rad = i % 2 === 0 ? r : r * 0.38;
		const px = x + Math.cos(angle) * rad;
		const py = y + Math.sin(angle) * rad;
		if (i === 0) ctx.moveTo(px, py);
		else ctx.lineTo(px, py);
	}
	ctx.closePath();
	ctx.fill();
}

export function LayeredCompanionCanvas({
	expression,
	speaking,
	speechPulse,
	effect,
	effectTick,
	onTap,
	className = "",
}: LayeredCompanionCanvasProps) {
	const canvasRef = useRef<HTMLCanvasElement | null>(null);
	const [loadedCount, setLoadedCount] = useState(0);
	const [loadError, setLoadError] = useState<string | null>(null);

	// Live reactive props kept in refs so the 60fps RAF loop never restarts on state updates
	const propsRef = useRef({ expression, speaking, speechPulse, effect, effectTick });
	propsRef.current = { expression, speaking, speechPulse, effect, effectTick };

	const assetsRef = useRef<{
		manifest: CompanionManifest;
		layers: LoadedLayer[];
		byId: Map<string, LoadedLayer>;
		eyeMaskCanvas: HTMLCanvasElement;
	} | null>(null);

	// Pointer target in normalized [-1, 1] relative to the canvas center
	const pointerRef = useRef({ tx: 0, ty: 0, inside: false });

	// Load manifest & 36 tight-cropped WebP sprites once
	useEffect(() => {
		let cancelled = false;
		async function load() {
			try {
				const res = await fetch("/companion/teacher/manifest.json");
				if (!res.ok) throw new Error(`HTTP ${res.status}`);
				const manifest = (await res.json()) as CompanionManifest;

				let done = 0;
				const loaded: LoadedLayer[] = await Promise.all(
					manifest.layers.map(
						(spec) =>
							new Promise<LoadedLayer>((resolve, reject) => {
								const img = new Image();
								img.decoding = "async";
								img.onload = () => {
									done += 1;
									if (!cancelled) setLoadedCount(done);
									resolve({ ...spec, img });
								};
								img.onerror = () => reject(new Error(`Failed to load ${spec.src}`));
								img.src = spec.src;
							}),
					),
				);
				if (cancelled) return;
				const byId = new Map(loaded.map((l) => [l.id, l]));
				const eyeMaskCanvas = document.createElement("canvas");
				eyeMaskCanvas.width = 160;
				eyeMaskCanvas.height = 160;
				assetsRef.current = { manifest, layers: loaded, byId, eyeMaskCanvas };
			} catch (err) {
				if (!cancelled) {
					setLoadError(err instanceof Error ? err.message : "Failed to load companion assets");
				}
			}
		}
		void load();
		return () => {
			cancelled = true;
		};
	}, []);

	// Track window pointer smoothly for natural eye & head gaze following
	useEffect(() => {
		const onMove = (e: PointerEvent) => {
			const canvas = canvasRef.current;
			if (!canvas) return;
			const rect = canvas.getBoundingClientRect();
			if (rect.width <= 0 || rect.height <= 0) return;
			const cx = rect.left + rect.width * 0.5;
			const cy = rect.top + rect.height * 0.32; // Eye level
			const dx = (e.clientX - cx) / Math.max(window.innerWidth * 0.45, 280);
			const dy = (e.clientY - cy) / Math.max(window.innerHeight * 0.45, 260);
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

	// Main 60fps spring-physics & compositing loop
	useEffect(() => {
		let rafId = 0;
		let lastTime = performance.now();

		// Physics & animation state (pure mutable loop state — zero React allocations)
		const anim = {
			headX: 0,
			headY: 0,
			headZ: 0,
			eyeX: 0,
			eyeY: 0,
			hairLagX: 0,
			hairLagZ: 0,
			hairVelX: 0,
			hairVelZ: 0,
			bounceY: 0,
			bounceVel: 0,
			blinkPhase: 0, // 0 = open, 1 = fully closed
			blinkTimer: 2.2,
			blinkState: "idle" as "idle" | "closing" | "opening",
			doubleBlinkQueued: false,
			mouthPhase: 0,
			mouthEnergy: 0,
			lastSpeechPulse: propsRef.current.speechPulse,
			lastEffectTick: propsRef.current.effectTick,
			warmGlow: 0,
			opacities: new Map<string, number>(),
			particles: [] as Particle[],
		};

		const spawnEffect = (kind: CompanionEffect) => {
			if (kind === "sparkle" || kind === "streak_burst") {
				anim.bounceVel = kind === "streak_burst" ? -145 : -95;
				const count = kind === "streak_burst" ? 22 : 11;
				const palette = kind === "streak_burst"
					? ["#f59e0b", "#fbbf24", "#fde68a", "#fb7185", "#38bdf8"]
					: ["#f59e0b", "#fbbf24", "#fde68a", "#ffffff"];
				for (let i = 0; i < count; i++) {
					const angle = -Math.PI * 0.85 + Math.random() * Math.PI * 0.7;
					const speed = 55 + Math.random() * 145;
					anim.particles.push({
						x: 512 + (Math.random() - 0.5) * 260,
						y: 250 + (Math.random() - 0.5) * 140,
						vx: Math.cos(angle) * speed,
						vy: Math.sin(angle) * speed - 40,
						size: 8 + Math.random() * 12,
						alpha: 1,
						life: 0,
						maxLife: 0.9 + Math.random() * 0.75,
						color: palette[i % palette.length]!,
						kind: i % 3 === 0 ? "dot" : "star",
					});
				}
			} else if (kind === "warm_glow") {
				anim.warmGlow = 1.0;
				for (let i = 0; i < 6; i++) {
					anim.particles.push({
						x: 512 + (Math.random() - 0.5) * 240,
						y: 340 + (Math.random() - 0.5) * 100,
						vx: (Math.random() - 0.5) * 24,
						vy: -32 - Math.random() * 35,
						size: 7 + Math.random() * 7,
						alpha: 0.85,
						life: 0,
						maxLife: 1.2 + Math.random() * 0.5,
						color: "#fda4af",
						kind: "dot",
					});
				}
			} else if (kind === "idea_ping") {
				anim.bounceVel = -60;
				for (let i = 0; i < 5; i++) {
					anim.particles.push({
						x: 560 + (Math.random() - 0.5) * 90,
						y: 165 + (Math.random() - 0.5) * 50,
						vx: (Math.random() - 0.5) * 45,
						vy: -45 - Math.random() * 45,
						size: 7 + Math.random() * 7,
						alpha: 0.95,
						life: 0,
						maxLife: 0.75 + Math.random() * 0.35,
						color: "#60a5fa",
						kind: "star",
					});
				}
			}
		};

		const drawEyeWithClippedIris = (
			ctx: CanvasRenderingContext2D,
			eyeMaskCanvas: HTMLCanvasElement,
			whiteLyr: LoadedLayer,
			irisLyr: LoadedLayer,
			lashLyr: LoadedLayer,
			eyeOffsetX: number,
			eyeOffsetY: number,
			openScaleY: number,
			pivot: { x: number; y: number },
			opacity: number,
		) => {
			if (opacity <= 0.01) return;
			const mctx = eyeMaskCanvas.getContext("2d");
			if (!mctx) return;

			// Clip iris strictly inside Eye_White using an offscreen buffer (real Live2D Clipping ID!)
			const pad = 24;
			const ox = whiteLyr.x - pad;
			const oy = whiteLyr.y - pad;
			const bw = whiteLyr.w + pad * 2;
			const bh = whiteLyr.h + pad * 2;
			if (eyeMaskCanvas.width < bw || eyeMaskCanvas.height < bh) {
				eyeMaskCanvas.width = Math.max(eyeMaskCanvas.width, bw);
				eyeMaskCanvas.height = Math.max(eyeMaskCanvas.height, bh);
			}
			mctx.clearRect(0, 0, bw, bh);
			mctx.globalCompositeOperation = "source-over";
			mctx.drawImage(whiteLyr.img, whiteLyr.x - ox, whiteLyr.y - oy, whiteLyr.w, whiteLyr.h);
			mctx.globalCompositeOperation = "source-atop";
			mctx.drawImage(
				irisLyr.img,
				irisLyr.x - ox + eyeOffsetX,
				irisLyr.y - oy + eyeOffsetY,
				irisLyr.w,
				irisLyr.h,
			);
			mctx.globalCompositeOperation = "source-over";

			ctx.save();
			ctx.globalAlpha *= opacity;
			ctx.translate(pivot.x, pivot.y);
			ctx.scale(1, Math.max(0.06, openScaleY));
			ctx.translate(-pivot.x, -pivot.y);
			ctx.drawImage(eyeMaskCanvas, 0, 0, bw, bh, ox, oy, bw, bh);
			ctx.drawImage(lashLyr.img, lashLyr.x, lashLyr.y, lashLyr.w, lashLyr.h);
			ctx.restore();
		};

		const frame = (now: number) => {
			const dt = Math.min((now - lastTime) / 1000, 0.05);
			lastTime = now;
			const t = now / 1000;

			const canvas = canvasRef.current;
			const assets = assetsRef.current;
			if (!canvas || !assets) {
				rafId = requestAnimationFrame(frame);
				return;
			}

			// Keep backing canvas matched to CSS size * DPR
			const dpr = Math.min(window.devicePixelRatio || 1, 2);
			const cssW = canvas.clientWidth;
			const cssH = canvas.clientHeight;
			if (cssW <= 0 || cssH <= 0) {
				rafId = requestAnimationFrame(frame);
				return;
			}
			const targetW = Math.round(cssW * dpr);
			const targetH = Math.round(cssH * dpr);
			if (canvas.width !== targetW || canvas.height !== targetH) {
				canvas.width = targetW;
				canvas.height = targetH;
			}

			const ctx = canvas.getContext("2d");
			if (!ctx) {
				rafId = requestAnimationFrame(frame);
				return;
			}

			const { expression: expr, speaking: isSpeaking, speechPulse: pulse, effect: eff, effectTick: eTick } = propsRef.current;

			// Trigger particles & hop on new effect tick
			if (eTick !== anim.lastEffectTick) {
				anim.lastEffectTick = eTick;
				spawnEffect(eff);
			}

			// Feed lip-sync energy when new streamed text arrives
			if (pulse !== anim.lastSpeechPulse) {
				anim.lastSpeechPulse = pulse;
				anim.mouthEnergy = 1.0;
			}
			if (isSpeaking) {
				anim.mouthEnergy = Math.max(anim.mouthEnergy, 0.65);
				anim.mouthPhase += dt * 15.5;
			} else {
				anim.mouthEnergy = Math.max(0, anim.mouthEnergy - dt * 4.5);
			}

			// Expression-aware head pose bias
			const exprBiasX = expr === "thinking" ? 0.25 : expr === "explain" ? -0.15 : 0;
			const exprBiasY = expr === "thinking" ? -0.2 : expr === "encourage" ? 0.12 : 0;
			const exprTilt =
				expr === "thinking"
					? 0.055
					: expr === "encourage"
						? -0.055
						: expr === "happy"
							? Math.sin(t * 5.0) * 0.025
							: expr === "confident"
								? -0.02
								: 0;

			const idleSwayX = Math.sin(t * 0.72) * 0.14;
			const idleSwayY = Math.cos(t * 0.55) * 0.08;
			const targetHeadX = clamp(pointerRef.current.tx * 0.85 + idleSwayX + exprBiasX, -1, 1);
			const targetHeadY = clamp(pointerRef.current.ty * 0.75 + idleSwayY + exprBiasY, -1, 1);
			const targetHeadZ = targetHeadX * 0.045 + exprTilt;

			const followRate = 1 - Math.exp(-dt * 6.5);
			anim.headX = lerp(anim.headX, targetHeadX, followRate);
			anim.headY = lerp(anim.headY, targetHeadY, followRate);
			anim.headZ = lerp(anim.headZ, targetHeadZ, followRate);

			const eyeRate = 1 - Math.exp(-dt * 12.0);
			anim.eyeX = lerp(anim.eyeX, clamp(pointerRef.current.tx + exprBiasX * 0.6, -1, 1), eyeRate);
			anim.eyeY = lerp(anim.eyeY, clamp(pointerRef.current.ty + exprBiasY * 0.6, -1, 1), eyeRate);

			// Damped harmonic spring for secondary hair sway
			const hairStiff = 48;
			const hairDamp = 7.2;
			anim.hairVelX += ((anim.headX - anim.hairLagX) * hairStiff - anim.hairVelX * hairDamp) * dt;
			anim.hairLagX += anim.hairVelX * dt;
			anim.hairVelZ += ((anim.headZ - anim.hairLagZ) * hairStiff - anim.hairVelZ * hairDamp) * dt;
			anim.hairLagZ += anim.hairVelZ * dt;

			// Damped vertical bounce spring
			anim.bounceVel += (-anim.bounceY * 140 - anim.bounceVel * 12) * dt;
			anim.bounceY += anim.bounceVel * dt;
			if (Math.abs(anim.bounceY) < 0.05 && Math.abs(anim.bounceVel) < 0.5) {
				anim.bounceY = 0;
				anim.bounceVel = 0;
			}
			anim.warmGlow = Math.max(0, anim.warmGlow - dt * 0.55);

			// Natural organic blinking state machine
			if (expr === "happy") {
				anim.blinkPhase = 0;
				anim.blinkState = "idle";
			} else if (anim.blinkState === "idle") {
				anim.blinkTimer -= dt;
				if (anim.blinkTimer <= 0) {
					anim.blinkState = "closing";
					anim.doubleBlinkQueued = Math.random() < 0.18;
				}
			} else if (anim.blinkState === "closing") {
				anim.blinkPhase = Math.min(1, anim.blinkPhase + dt * 14.0);
				if (anim.blinkPhase >= 1) anim.blinkState = "opening";
			} else {
				anim.blinkPhase = Math.max(0, anim.blinkPhase - dt * 10.5);
				if (anim.blinkPhase <= 0) {
					if (anim.doubleBlinkQueued) {
						anim.doubleBlinkQueued = false;
						anim.blinkState = "closing";
					} else {
						anim.blinkState = "idle";
						anim.blinkTimer = 2.6 + Math.random() * 3.4;
					}
				}
			}

			// Compute target layer opacities for active expression + live lip-sync + blink
			const overrides = EXPRESSION_BY_ID[expr].layerOverrides;
			const lipOpen = anim.mouthEnergy > 0.05
				? clamp(
					(0.5 + 0.5 * Math.sin(anim.mouthPhase) * 0.7 + 0.3 * Math.sin(anim.mouthPhase * 1.73)) * anim.mouthEnergy,
					0,
					1,
				)
				: 0;

			const blendRate = 1 - Math.exp(-dt * 14.0);
			for (const lyr of assets.layers) {
				let target = overrides[lyr.id] !== undefined ? overrides[lyr.id]! : lyr.defaultVisible ? 1 : 0;

				// Override mouth layers dynamically while AI is actively streaming speech
				if (lipOpen > 0.08 && MOUTH_IDS.has(lyr.id)) {
					if (lyr.id === "Mouth_Smile") {
						target = lipOpen < 0.25 ? 1 - lipOpen * 4 : 0;
					} else if (lyr.id === "Mouth_Open_O") {
						target = lipOpen >= 0.18 && lipOpen < 0.72 ? 1 : 0;
					} else if (lyr.id === "Mouth_Open_Happy") {
						target = lipOpen >= 0.62 ? 1 : 0;
					} else {
						target = 0;
					}
				}

				const prevOp = anim.opacities.get(lyr.id) ?? (lyr.defaultVisible ? 1 : 0);
				const isArmPose = lyr.id === "Arm_R" || GESTURE_IDS.has(lyr.id);
				const rate = MOUTH_IDS.has(lyr.id) && lipOpen > 0.08
					? 0.55
					: isArmPose
						? 1 - Math.exp(-dt * 32.0)
						: blendRate;
				const nextOp = lerp(prevOp, target, rate);
				anim.opacities.set(lyr.id, nextOp < 0.004 ? 0 : nextOp > 0.996 ? 1 : nextOp);
			}

			// ── Render to Canvas ─────────────────────────────────────────────
			ctx.setTransform(1, 0, 0, 1, 0, 0);
			ctx.clearRect(0, 0, targetW, targetH);

			// Fit VIEW_W x VIEW_H cleanly inside canvas, bottom-anchored so character never floats awkwardly
			const scale = Math.min(targetW / VIEW_W, targetH / VIEW_H);
			const drawW = VIEW_W * scale;
			const drawH = VIEW_H * scale;
			const offsetX = (targetW - drawW) * 0.5;
			const offsetY = targetH - drawH;

			ctx.save();
			ctx.translate(offsetX, offsetY);
			ctx.scale(scale, scale);
			ctx.translate(-VIEW_X, -VIEW_Y);

			// Subtle warm radial glow behind teacher on encouragement reactions
			if (anim.warmGlow > 0.01) {
				const grad = ctx.createRadialGradient(512, 340, 40, 512, 340, 340);
				grad.addColorStop(0, `rgba(251, 191, 36, ${0.18 * anim.warmGlow})`);
				grad.addColorStop(0.55, `rgba(253, 164, 175, ${0.12 * anim.warmGlow})`);
				grad.addColorStop(1, "rgba(253, 164, 175, 0)");
				ctx.fillStyle = grad;
				ctx.fillRect(VIEW_X, VIEW_Y, VIEW_W, VIEW_H);
			}

			const { pivots } = assets.manifest;
			const breath = Math.sin(t * 1.85);
			const breathY = breath * 2.8;
			const breathScaleY = 1 + breath * 0.0055;
			const bodySwayX = anim.headX * 3.8;
			const bodyTilt = anim.headX * 0.012;

			// Root body transform (breathing + subtle follow + reaction bounce)
			ctx.save();
			ctx.translate(pivots.body.x + bodySwayX, pivots.body.y + anim.bounceY * 0.35);
			ctx.rotate(bodyTilt);
			ctx.scale(1, breathScaleY);
			ctx.translate(-pivots.body.x, -pivots.body.y);

			const headTx = anim.headX * 9.5;
			const headTy = anim.headY * 6.5 + breathY * 0.65;
			const headRot = anim.headZ;
			const hairLagTx = (anim.hairLagX - anim.headX) * 7.5;
			const hairLagRot = (anim.hairLagZ - anim.headZ) * 0.75;

			const eyeOpenScale = 1 - anim.blinkPhase * 0.92;
			const blinkSmileBoost = anim.blinkPhase > 0.68 ? (anim.blinkPhase - 0.68) / 0.32 : 0;
			const eyeOffX = anim.eyeX * 5.2;
			const eyeOffY = anim.eyeY * 3.2;

			const drawSimple = (lyr: LoadedLayer, alpha: number) => {
				if (alpha <= 0.01) return;
				ctx.save();
				ctx.globalAlpha *= alpha;
				ctx.drawImage(lyr.img, lyr.x, lyr.y, lyr.w, lyr.h);
				ctx.restore();
			};

			// Paint all 36 layers in exact bottom-to-top Z order with hierarchical Live2D-style transforms!
			for (const lyr of assets.layers) {
				// Eye white/iris/lash are composited together as a clipped group when we reach Eye_Lash_R / Eye_Lash_L
				if (lyr.id === "Eye_White_R" || lyr.id === "Eye_Iris_R" || lyr.id === "Eye_White_L" || lyr.id === "Eye_Iris_L") {
					continue;
				}

				const op = anim.opacities.get(lyr.id) ?? 0;

				// 1. Back hair (behind body, follows head with secondary pendulum lag!)
				if (lyr.id === "Hair_Back") {
					ctx.save();
					ctx.translate(pivots.head.x + headTx * 0.55 - hairLagTx * 0.9, pivots.head.y + headTy * 0.55);
					ctx.rotate(headRot * 0.65 - hairLagRot * 1.15);
					ctx.translate(-pivots.head.x, -pivots.head.y);
					drawSimple(lyr, op);
					ctx.restore();
					continue;
				}

				// 2. Body group (torso, cardigan, shirt, skirt, neck, hanging arms)
				if (lyr.group === "06_Body") {
					if (lyr.id === "Arm_R" || lyr.id === "Arm_L") {
						const armPivot = lyr.id === "Arm_R" ? pivots.armR : pivots.armL;
						const armSwing = (lyr.id === "Arm_R" ? 1 : -1) * (breath * 0.012 + anim.headX * 0.01);
						ctx.save();
						ctx.translate(armPivot.x, armPivot.y);
						ctx.rotate(armSwing);
						ctx.translate(-armPivot.x, -armPivot.y);
						drawSimple(lyr, op);
						ctx.restore();
					} else {
						drawSimple(lyr, op);
					}
					continue;
				}

				// 3. Head hierarchy (Head_Base, Face_Expressions, Glasses, Hair_Front)
				if (HEAD_GROUPS.has(lyr.group)) {
					ctx.save();
					ctx.translate(pivots.head.x + headTx, pivots.head.y + headTy);
					ctx.rotate(headRot);
					ctx.translate(-pivots.head.x, -pivots.head.y);

					if (lyr.id === "Eye_Lash_R") {
						const w = assets.byId.get("Eye_White_R");
						const ir = assets.byId.get("Eye_Iris_R");
						if (w && ir) {
							drawEyeWithClippedIris(
								ctx,
								assets.eyeMaskCanvas,
								w,
								ir,
								lyr,
								eyeOffX,
								eyeOffY,
								eyeOpenScale,
								pivots.eyeR,
								op,
							);
						}
					} else if (lyr.id === "Eye_Lash_L") {
						const w = assets.byId.get("Eye_White_L");
						const ir = assets.byId.get("Eye_Iris_L");
						if (w && ir) {
							drawEyeWithClippedIris(
								ctx,
								assets.eyeMaskCanvas,
								w,
								ir,
								lyr,
								eyeOffX,
								eyeOffY,
								eyeOpenScale,
								pivots.eyeL,
								op,
							);
						}
					} else if (lyr.id === "Eye_Smile_R" || lyr.id === "Eye_Smile_L") {
						const blinkAlpha = Math.max(op, blinkSmileBoost * (1 - (anim.opacities.get("Eye_Smile_L") ?? 0)));
						drawSimple(lyr, blinkAlpha);
					} else if (GLASSES_IDS.has(lyr.id)) {
						// Subtle forward parallax for glasses + slight lift during confident glasses-adjust
						const liftY = expr === "confident" ? -2.0 + Math.sin(t * 2.2) * 1.2 : 0;
						ctx.translate(anim.headX * 2.4, anim.headY * 1.6 + liftY);
						drawSimple(lyr, op);
					} else if (FRONT_HAIR_IDS.has(lyr.id)) {
						ctx.translate(pivots.head.x - hairLagTx * 0.45, pivots.head.y - 110);
						ctx.rotate(-hairLagRot * 0.65);
						ctx.translate(-pivots.head.x, -(pivots.head.y - 110));
						drawSimple(lyr, op);
					} else if (SIDE_HAIR_IDS.has(lyr.id)) {
						ctx.translate(pivots.head.x - hairLagTx * 0.65, pivots.head.y - 80);
						ctx.rotate(-hairLagRot * 0.9);
						ctx.translate(-pivots.head.x, -(pivots.head.y - 80));
						drawSimple(lyr, op);
					} else if (lyr.id === "Brow_L" || lyr.id === "Brow_R") {
						const browLift =
							expr === "surprised"
								? -4.5
								: expr === "happy"
									? -2.2
									: expr === "thinking" && lyr.id === "Brow_R"
										? -2.5
										: 0;
						ctx.translate(0, browLift);
						drawSimple(lyr, op);
					} else {
						drawSimple(lyr, op);
					}
					ctx.restore();
					continue;
				}

				// 4. Raised Gesture Overlays (01_Gesture_Overlays — gently follows shoulder + hand gesture accent!)
				if (GESTURE_IDS.has(lyr.id)) {
					if (op > 0.01) {
						const gestureBob =
							lyr.id === "Hand_Point"
								? Math.sin(t * 3.6) * (isSpeaking ? 3.5 : 1.4)
								: Math.sin(t * 2.0) * 1.2;
						ctx.save();
						ctx.translate(pivots.armR.x + headTx * 0.35, pivots.armR.y + gestureBob);
						ctx.rotate(headRot * 0.25);
						ctx.translate(-pivots.armR.x, -pivots.armR.y);
						drawSimple(lyr, op);
						ctx.restore();
					}
					continue;
				}

				drawSimple(lyr, op);
			}

			ctx.restore(); // End root body transform

			// 5. Render celebration / encouragement particles cleanly in virtual space
			for (let i = anim.particles.length - 1; i >= 0; i--) {
				const p = anim.particles[i]!;
				p.life += dt;
				if (p.life >= p.maxLife) {
					anim.particles.splice(i, 1);
					continue;
				}
				p.x += p.vx * dt;
				p.y += p.vy * dt;
				p.vy += 90 * dt; // gentle gravity
				const fade = 1 - p.life / p.maxLife;
				ctx.save();
				ctx.globalAlpha = clamp(fade * 1.15, 0, 1) * p.alpha;
				ctx.fillStyle = p.color;
				if (p.kind === "star") {
					drawStar(ctx, p.x, p.y, p.size * (0.65 + 0.35 * fade));
				} else {
					ctx.beginPath();
					ctx.arc(p.x, p.y, p.size * 0.45, 0, Math.PI * 2);
					ctx.fill();
				}
				ctx.restore();
			}

			ctx.restore(); // End virtual viewport transform

			rafId = requestAnimationFrame(frame);
		};

		rafId = requestAnimationFrame(frame);
		return () => cancelAnimationFrame(rafId);
	}, []);

	const ready = loadedCount >= 36 && !loadError;

	return (
		<div className={`relative select-none ${className}`}>
			<canvas
				ref={canvasRef}
				onClick={onTap}
				role="img"
				aria-label="LearnHarness AI 伴学老师"
				className="h-full w-full cursor-pointer"
			/>
			{!ready && !loadError && (
				<div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1.5 text-xs text-muted-foreground">
					<span className="inline-block size-4 animate-spin rounded-full border-2 border-primary/30 border-t-primary" />
					<span>加载伴学立绘 ({loadedCount}/36)</span>
				</div>
			)}
			{loadError && (
				<div className="absolute inset-0 flex items-center justify-center p-4 text-center text-xs text-destructive">
					伴学素材加载失败：{loadError}
				</div>
			)}
		</div>
	);
}
