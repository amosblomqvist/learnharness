import { EXPRESSION_BY_ID, type CompanionEffect } from "@/src/core";
import type {
	Chain3,
	LayerPartRole,
	Live2DFrameInputs,
	ManifestLayer,
	ResolvedLayerSpec,
	RigState,
} from "./types";

const HEAD_GROUPS = new Set([
	"02_Hair_Front",
	"03_Glasses",
	"04_Face_Expressions",
	"05_Head_Base",
]);

const MOUTH_IDS = new Set([
	"Mouth_Smile",
	"Mouth_Open_O",
	"Mouth_Open_Happy",
	"Mouth_Open_A",
	"Mouth_Open_I",
	"Mouth_Flat_Think",
	"Mouth_Pout",
]);

const GESTURE_IDS = new Set(["Hand_Point", "Hand_Glasses", "Hand_Chin", "Hand_Cheek"]);
const GLASSES_IDS = new Set(["Glasses_Frame", "Glasses_Lens"]);

export function clamp(v: number, lo: number, hi: number): number {
	return Math.max(lo, Math.min(hi, v));
}

export function lerp(a: number, b: number, t: number): number {
	return a + (b - a) * t;
}

export function createChain3(): Chain3 {
	return { p1: 0, v1: 0, p2: 0, v2: 0, p3: 0, v3: 0 };
}

/** Step a 3-segment damped harmonic chain (root -> mid -> tip) for realistic Girl Cafe Gun hair sway. */
function stepChain3(
	chain: Chain3,
	target: number,
	dt: number,
	stiff: number,
	damp: number,
	cascadeLag = 0.78,
): void {
	const a1 = (target - chain.p1) * stiff - chain.v1 * damp;
	chain.v1 += a1 * dt;
	chain.p1 += chain.v1 * dt;

	const s2 = stiff * cascadeLag;
	const d2 = damp * 0.9;
	const a2 = (chain.p1 - chain.p2) * s2 - chain.v2 * d2;
	chain.v2 += a2 * dt;
	chain.p2 += chain.v2 * dt;

	const s3 = s2 * cascadeLag;
	const d3 = d2 * 0.88;
	const a3 = (chain.p2 - chain.p3) * s3 - chain.v3 * d3;
	chain.v3 += a3 * dt;
	chain.p3 += chain.v3 * dt;
}

/** Infer semantic Live2D role, 2.5D depth parallax, and ArtMesh grid resolution for any v1 or v2 layer. */
export function resolveLayerSpec(lyr: ManifestLayer): ResolvedLayerSpec {
	const id = lyr.id;
	let role: LayerPartRole = lyr.role ?? "body_torso";
	let depth = lyr.depth ?? 0;
	let meshCols = lyr.meshCols ?? 6;
	let meshRows = lyr.meshRows ?? 6;

	if (!lyr.role) {
		switch (id) {
			case "Hair_Back":
			case "Hair_Back_Center":
				role = "hair_back_center";
				depth = -1.05;
				meshCols = 10;
				meshRows = 14;
				break;
			case "Hair_Back_L":
				role = "hair_back_l";
				depth = -0.95;
				meshCols = 8;
				meshRows = 16;
				break;
			case "Hair_Back_R":
				role = "hair_back_r";
				depth = -0.95;
				meshCols = 8;
				meshRows = 16;
				break;
			case "Hair_Side_L":
				role = "hair_side_l";
				depth = 0.36;
				meshCols = 8;
				meshRows = 16;
				break;
			case "Hair_Side_R":
				role = "hair_side_r";
				depth = 0.36;
				meshCols = 8;
				meshRows = 16;
				break;
			case "Hair_Bangs":
			case "Hair_Bangs_Center":
				role = "hair_bangs";
				depth = 0.34;
				meshCols = 10;
				meshRows = 10;
				break;
			case "Hair_Bangs_L":
				role = "hair_bangs_l";
				depth = 0.34;
				meshCols = 6;
				meshRows = 10;
				break;
			case "Hair_Bangs_R":
				role = "hair_bangs_r";
				depth = 0.34;
				meshCols = 6;
				meshRows = 10;
				break;
			case "Hairpin":
				role = "hairpin";
				depth = 0.38;
				meshCols = 4;
				meshRows = 4;
				break;
			case "Neck_Shadow":
				role = "neck";
				depth = -0.35;
				meshCols = 6;
				meshRows = 6;
				break;
			case "Shirt_Torso":
				role = "body_torso";
				depth = 0.1;
				meshCols = 14;
				meshRows = 14;
				break;
			case "Bow_Ribbon":
				role = "body_ribbon";
				depth = 0.42;
				meshCols = 8;
				meshRows = 8;
				break;
			case "Cardigan_Front":
			case "Cardigan_L":
			case "Cardigan_R":
				role = "body_cardigan";
				depth = 0.24;
				meshCols = 12;
				meshRows = 14;
				break;
			case "Skirt_Top":
				role = "body_skirt";
				depth = 0.05;
				meshCols = 10;
				meshRows = 10;
				break;
			case "Arm_L":
				role = "arm_l";
				depth = -0.15;
				meshCols = 6;
				meshRows = 12;
				break;
			case "Arm_R":
				role = "arm_r";
				depth = -0.15;
				meshCols = 6;
				meshRows = 12;
				break;
			case "Ear_L":
				role = "ear_l";
				depth = -0.32;
				meshCols = 4;
				meshRows = 4;
				break;
			case "Ear_R":
				role = "ear_r";
				depth = -0.32;
				meshCols = 4;
				meshRows = 4;
				break;
			case "Face_Base":
				role = "face_base";
				depth = 0.0;
				meshCols = 14;
				meshRows = 14;
				break;
			case "Blush":
			case "Blush_Deep":
				role = "blush";
				depth = 0.22;
				meshCols = 8;
				meshRows = 6;
				break;
			case "Nose":
				role = "nose";
				depth = 0.42;
				meshCols = 4;
				meshRows = 4;
				break;
			case "Eye_White_L":
				role = "eye_white_l";
				depth = 0.26;
				meshCols = 8;
				meshRows = 6;
				break;
			case "Eye_White_R":
				role = "eye_white_r";
				depth = 0.26;
				meshCols = 8;
				meshRows = 6;
				break;
			case "Eye_Iris_L":
				role = "eye_iris_l";
				depth = 0.27;
				meshCols = 6;
				meshRows = 6;
				break;
			case "Eye_Iris_R":
				role = "eye_iris_r";
				depth = 0.27;
				meshCols = 6;
				meshRows = 6;
				break;
			case "Eye_Highlight_L":
				role = "eye_highlight_l";
				depth = 0.30;
				meshCols = 4;
				meshRows = 4;
				break;
			case "Eye_Highlight_R":
				role = "eye_highlight_r";
				depth = 0.30;
				meshCols = 4;
				meshRows = 4;
				break;
			case "Eye_Lash_L":
				role = "eye_lash_l";
				depth = 0.28;
				meshCols = 8;
				meshRows = 6;
				break;
			case "Eye_Lash_R":
				role = "eye_lash_r";
				depth = 0.28;
				meshCols = 8;
				meshRows = 6;
				break;
			case "Eye_Smile_L":
				role = "eye_smile_l";
				depth = 0.28;
				meshCols = 8;
				meshRows = 4;
				break;
			case "Eye_Smile_R":
				role = "eye_smile_r";
				depth = 0.28;
				meshCols = 8;
				meshRows = 4;
				break;
			case "Eye_Bliss_L":
				role = "eye_bliss_l";
				depth = 0.28;
				meshCols = 8;
				meshRows = 4;
				break;
			case "Eye_Bliss_R":
				role = "eye_bliss_r";
				depth = 0.28;
				meshCols = 8;
				meshRows = 4;
				break;
			case "Brow_L":
				role = "brow_l";
				depth = 0.30;
				meshCols = 6;
				meshRows = 4;
				break;
			case "Brow_R":
				role = "brow_r";
				depth = 0.30;
				meshCols = 6;
				meshRows = 4;
				break;
			case "Glasses_Lens":
				role = "glasses_lens";
				depth = 0.34;
				meshCols = 8;
				meshRows = 6;
				break;
			case "Glasses_Frame":
				role = "glasses_frame";
				depth = 0.36;
				meshCols = 8;
				meshRows = 6;
				break;
			default:
				if (MOUTH_IDS.has(id)) {
					role = "mouth";
					depth = 0.24;
					meshCols = 8;
					meshRows = 6;
				} else if (GESTURE_IDS.has(id)) {
					role = "gesture";
					depth = 0.38;
					meshCols = 8;
					meshRows = 10;
				}
				break;
		}
	}

	const isHead = HEAD_GROUPS.has(lyr.group);
	return {
		...lyr,
		role,
		depth,
		meshCols,
		meshRows,
		isHead,
	};
}

export function createInitialRigState(
	initialSpeechPulse: number,
	initialEffectTick: number,
	glassesOn = true,
): RigState {
	return {
		headX: 0,
		headY: 0,
		headZ: 0,
		bodyX: 0,
		bodyY: 0,
		bodyZ: 0,
		eyeX: 0,
		eyeY: 0,
		irisJiggleX: 0,
		irisJiggleY: 0,
		irisVelX: 0,
		irisVelY: 0,
		prevEyeX: 0,
		prevEyeY: 0,
		highlightShimmer: 0,
		blinkPhase: 0,
		blinkTimer: 2.1,
		blinkState: "idle",
		doubleBlinkQueued: false,
		hairBangs: createChain3(),
		hairSideL: createChain3(),
		hairSideR: createChain3(),
		hairBackL: createChain3(),
		hairBackR: createChain3(),
		hairBackC: createChain3(),
		chestY: 0,
		chestVelY: 0,
		chestX: 0,
		chestVelX: 0,
		ribbonAngle: 0,
		ribbonVel: 0,
		bounceY: 0,
		bounceVel: 0,
		prevTurnSign: 1,
		prevGaitBob: 0,
		mouthPhase: 0,
		mouthEnergy: 0,
		audioLipLevel: 0,
		mouthOpen: 0,
		mouthRound: 0,
		lastSpeechPulse: initialSpeechPulse,
		lastEffectTick: initialEffectTick,
		headPatPress: 0,
		headPatPressVel: 0,
		headPatRubX: 0,
		cheekPinchSide: null,
		cheekPinchX: 0,
		cheekPinchY: 0,
		cheekVelX: 0,
		cheekVelY: 0,
		glassesOpacity: glassesOn ? 1 : 0,
		glassesGlint: 0,
		warmGlow: 0,
		idleAction: "none",
		idleActionTimer: 5.5,
		idleActionElapsed: 0,
		idleActionDuration: 0,
		opacities: new Map(),
		particles: [],
	};
}

export function spawnRigEffect(rig: RigState, kind: CompanionEffect): void {
	if (kind === "heart_burst") {
		rig.bounceVel = -82;
		rig.chestVelY += -95;
		rig.warmGlow = Math.max(rig.warmGlow, 0.95);
		const palette = ["#fb7185", "#f472b6", "#fda4af", "#fbcfe8", "#fde68a"];
		for (let i = 0; i < 14; i++) {
			const angle = -Math.PI * 0.88 + Math.random() * Math.PI * 0.76;
			const speed = 42 + Math.random() * 110;
			rig.particles.push({
				x: 512 + (Math.random() - 0.5) * 230,
				y: 195 + (Math.random() - 0.5) * 90,
				vx: Math.cos(angle) * speed,
				vy: Math.sin(angle) * speed - 35,
				size: 10 + Math.random() * 10,
				alpha: 1,
				life: 0,
				maxLife: 1.05 + Math.random() * 0.65,
				color: palette[i % palette.length]!,
				rot: (Math.random() - 0.5) * 0.4,
				vrot: (Math.random() - 0.5) * 1.4,
				kind: i % 4 === 0 ? "star" : "heart",
			});
		}
	} else if (kind === "glasses_glint") {
		rig.glassesGlint = 0.001;
		rig.bounceVel = -36;
		for (let i = 0; i < 6; i++) {
			rig.particles.push({
				x: 455 + (i % 2) * 114 + (Math.random() - 0.5) * 44,
				y: 222 + (Math.random() - 0.5) * 24,
				vx: (Math.random() - 0.5) * 55,
				vy: -30 - Math.random() * 45,
				size: 7 + Math.random() * 8,
				alpha: 1,
				life: 0,
				maxLife: 0.65 + Math.random() * 0.3,
				color: i % 2 === 0 ? "#ffffff" : "#fef08a",
				rot: 0,
				vrot: 2.2,
				kind: "star",
			});
		}
	} else if (kind === "sparkle" || kind === "streak_burst") {
		rig.bounceVel = kind === "streak_burst" ? -155 : -105;
		rig.chestVelY += kind === "streak_burst" ? -140 : -95;
		const count = kind === "streak_burst" ? 24 : 12;
		const palette =
			kind === "streak_burst"
				? ["#f59e0b", "#fbbf24", "#fde68a", "#fb7185", "#38bdf8"]
				: ["#f59e0b", "#fbbf24", "#fde68a", "#ffffff"];
		for (let i = 0; i < count; i++) {
			const angle = -Math.PI * 0.85 + Math.random() * Math.PI * 0.7;
			const speed = 55 + Math.random() * 145;
			rig.particles.push({
				x: 512 + (Math.random() - 0.5) * 260,
				y: 235 + (Math.random() - 0.5) * 130,
				vx: Math.cos(angle) * speed,
				vy: Math.sin(angle) * speed - 40,
				size: 8 + Math.random() * 12,
				alpha: 1,
				life: 0,
				maxLife: 0.9 + Math.random() * 0.75,
				color: palette[i % palette.length]!,
				rot: 0,
				vrot: (Math.random() - 0.5) * 2.5,
				kind: i % 3 === 0 ? "dot" : "star",
			});
		}
	} else if (kind === "warm_glow") {
		rig.warmGlow = 1.0;
		rig.chestVelY += -45;
		for (let i = 0; i < 7; i++) {
			rig.particles.push({
				x: 512 + (Math.random() - 0.5) * 240,
				y: 310 + (Math.random() - 0.5) * 90,
				vx: (Math.random() - 0.5) * 24,
				vy: -32 - Math.random() * 35,
				size: 7 + Math.random() * 7,
				alpha: 0.88,
				life: 0,
				maxLife: 1.2 + Math.random() * 0.5,
				color: "#fda4af",
				rot: 0,
				vrot: 0,
				kind: i % 2 === 0 ? "heart" : "dot",
			});
		}
	} else if (kind === "idea_ping") {
		rig.bounceVel = -62;
		rig.chestVelY += -55;
		for (let i = 0; i < 6; i++) {
			rig.particles.push({
				x: 560 + (Math.random() - 0.5) * 90,
				y: 155 + (Math.random() - 0.5) * 50,
				vx: (Math.random() - 0.5) * 45,
				vy: -45 - Math.random() * 45,
				size: 7 + Math.random() * 7,
				alpha: 0.95,
				life: 0,
				maxLife: 0.75 + Math.random() * 0.35,
				color: "#60a5fa",
				rot: 0,
				vrot: 1.8,
				kind: "star",
			});
		}
	}
}

/** Advance all 60fps Live2D 2.5D pose, spring chains, soft-body physics, lip-sync, and particles. */
export function stepRigPhysics(
	rig: RigState,
	layers: readonly ResolvedLayerSpec[],
	inp: Live2DFrameInputs,
): {
	turnSign: number;
	mirrorScaleX: number;
	turnLiftY: number;
	breath: number;
	stepBobY: number;
	stepSwayX: number;
	stepRoll: number;
	walkForwardLean: number;
	strideSin: number;
	gaitStrength: number;
	eyeOpenScale: number;
	blinkSmileBoost: number;
} {
	const dt = clamp(inp.dt, 0.001, 0.05);
	const t = inp.time;
	const expr = inp.expression;
	const motion = inp.motion;
	const touch = inp.touch;

	const walkVelNorm = motion?.walkVelNorm ?? 0;
	const gaitPhase = motion?.gaitPhase ?? 0;
	const gaitStrength = motion?.gaitStrength ?? 0;
	const dragImpulse = motion?.dragImpulse ?? 0;

	const rawMirror = motion ? -motion.facingScale : 1;
	const turnSign = rawMirror >= 0 ? 1 : -1;
	const mirrorScaleX = turnSign * Math.max(0.18, Math.abs(rawMirror));
	const turnLiftY = (1 - Math.min(1, Math.abs(rawMirror))) * -8.5;

	// Turn-around whip impulse into hair chains & soft-body chest/ribbon
	if (turnSign !== rig.prevTurnSign) {
		rig.prevTurnSign = turnSign;
		rig.hairBackL.v1 += 8.2;
		rig.hairBackR.v1 += 8.2;
		rig.hairBackC.v1 += 7.5;
		rig.hairSideL.v1 += 6.2;
		rig.hairSideR.v1 += 6.2;
		rig.chestVelX += 90;
		rig.ribbonVel += 4.5;
	}

	const localPtrX = inp.pointerX * turnSign;
	const localWalkVel = walkVelNorm * turnSign;
	const localDragImpulse = dragImpulse * turnSign;

	// Trigger reaction effects
	if (inp.effectTick !== rig.lastEffectTick) {
		rig.lastEffectTick = inp.effectTick;
		spawnRigEffect(rig, inp.effect);
	}

	// Periodic idle micro-motion script (makes her feel alive even when learner is reading quietly)
	if (inp.speaking || gaitStrength > 0.1 || (touch && touch.pressStrength > 0.05)) {
		rig.idleAction = "none";
		rig.idleActionElapsed = 0;
		rig.idleActionTimer = Math.max(rig.idleActionTimer, 3.8);
	} else if (rig.idleAction === "none") {
		rig.idleActionTimer -= dt;
		if (rig.idleActionTimer <= 0) {
			const pool: Array<RigState["idleAction"]> = inp.glassesOn
				? ["tilt_curious", "nod_warm", "glasses_adjust", "breath_sigh"]
				: ["tilt_curious", "nod_warm", "breath_sigh"];
			rig.idleAction = pool[Math.floor(Math.abs(Math.sin(t * 17.3)) * pool.length) % pool.length]!;
			rig.idleActionElapsed = 0;
			rig.idleActionDuration = rig.idleAction === "glasses_adjust" ? 1.8 : 2.6;
			if (rig.idleAction === "glasses_adjust" && inp.glassesOn) {
				rig.glassesGlint = 0.001;
			}
		}
	} else {
		rig.idleActionElapsed += dt;
		if (rig.idleActionElapsed >= rig.idleActionDuration) {
			rig.idleAction = "none";
			rig.idleActionTimer = 5.5 + (Math.sin(t * 9.7) * 0.5 + 0.5) * 5.0;
		}
	}

	let idleHeadX = 0;
	let idleHeadY = 0;
	let idleHeadZ = 0;
	let idleBreathBoost = 0;
	if (rig.idleAction !== "none" && rig.idleActionDuration > 0) {
		const p = clamp(rig.idleActionElapsed / rig.idleActionDuration, 0, 1);
		const env = Math.sin(p * Math.PI);
		if (rig.idleAction === "tilt_curious") {
			idleHeadZ = env * 0.13;
			idleHeadX = env * 0.18;
			idleHeadY = env * -0.08;
		} else if (rig.idleAction === "nod_warm") {
			idleHeadY = Math.sin(p * Math.PI * 2) * 0.16 * env;
		} else if (rig.idleAction === "breath_sigh") {
			idleBreathBoost = env * 0.65;
			idleHeadY = env * 0.08;
		} else if (rig.idleAction === "glasses_adjust") {
			idleHeadY = -env * 0.1;
			idleHeadZ = -env * 0.05;
		}
	}

	// Head-pat & cheek-pinch interactive springs
	const isPatting = Boolean(touch && touch.zone === "head" && touch.pressStrength > 0.05);
	const patTarget = isPatting ? clamp(0.35 + (touch?.headPatProgress ?? 0) * 0.65, 0, 1) : 0;
	rig.headPatPressVel += ((patTarget - rig.headPatPress) * 92 - rig.headPatPressVel * 11.5) * dt;
	rig.headPatPress += rig.headPatPressVel * dt;
	rig.headPatRubX = lerp(rig.headPatRubX, isPatting ? (touch?.headPatVelocity ?? 0) : 0, 1 - Math.exp(-dt * 16));

	// Emit occasional gentle floating hearts while actively rubbing her head!
	if (isPatting && (touch?.headPatProgress ?? 0) > 0.15 && Math.random() < dt * 4.5) {
		rig.particles.push({
			x: 512 + (Math.random() - 0.5) * 160,
			y: 120 + (Math.random() - 0.5) * 40,
			vx: (touch?.headPatVelocity ?? 0) * 45 + (Math.random() - 0.5) * 22,
			vy: -42 - Math.random() * 38,
			size: 9 + Math.random() * 7,
			alpha: 0.92,
			life: 0,
			maxLife: 0.9 + Math.random() * 0.45,
			color: Math.random() < 0.5 ? "#fb7185" : "#f472b6",
			rot: (Math.random() - 0.5) * 0.3,
			vrot: (Math.random() - 0.5) * 1.2,
			kind: "heart",
		});
	}

	// Cheek squish spring (pinch pulls soft face mesh, snaps back with Q-elastic rebound)
	const targetCheekX = touch?.cheekPinchSide ? clamp(touch.cheekPinchDx, -28, 28) : 0;
	const targetCheekY = touch?.cheekPinchSide ? clamp(touch.cheekPinchDy, -22, 22) : 0;
	if (touch?.cheekPinchSide) {
		rig.cheekPinchSide = touch.cheekPinchSide;
	}
	rig.cheekVelX += ((targetCheekX - rig.cheekPinchX) * 165 - rig.cheekVelX * 13.5) * dt;
	rig.cheekPinchX += rig.cheekVelX * dt;
	rig.cheekVelY += ((targetCheekY - rig.cheekPinchY) * 165 - rig.cheekVelY * 13.5) * dt;
	rig.cheekPinchY += rig.cheekVelY * dt;
	if (!touch?.cheekPinchSide && Math.abs(rig.cheekPinchX) < 0.2 && Math.abs(rig.cheekPinchY) < 0.2) {
		rig.cheekPinchSide = null;
	}

	// Audio RMS lip-sync envelope (fast attack, silky release)
	const rawAudio = clamp(inp.audioLevel, 0, 1);
	const audioRate = rawAudio > rig.audioLipLevel ? 1 - Math.exp(-dt * 30.0) : 1 - Math.exp(-dt * 15.0);
	rig.audioLipLevel = lerp(rig.audioLipLevel, rawAudio, audioRate);
	if (rig.audioLipLevel < 0.005) rig.audioLipLevel = 0;

	if (inp.speechPulse !== rig.lastSpeechPulse) {
		rig.lastSpeechPulse = inp.speechPulse;
		rig.mouthEnergy = 1.0;
	}
	if (inp.speaking && rig.audioLipLevel <= 0.02) {
		rig.mouthEnergy = Math.max(rig.mouthEnergy, 0.72);
		rig.mouthPhase += dt * 15.5;
	} else {
		rig.mouthEnergy = Math.max(0, rig.mouthEnergy - dt * 4.5);
	}

	const usingRealAudio = rig.audioLipLevel > 0.02;
	const targetLipOpen = usingRealAudio
		? clamp(rig.audioLipLevel * 1.15, 0, 1)
		: rig.mouthEnergy > 0.05
			? clamp(
					(0.5 + 0.5 * Math.sin(rig.mouthPhase) * 0.72 + 0.28 * Math.sin(rig.mouthPhase * 1.73)) *
						rig.mouthEnergy,
					0,
					1,
				)
			: 0;
	rig.mouthOpen = lerp(rig.mouthOpen, targetLipOpen, 1 - Math.exp(-dt * 22));
	rig.mouthRound = lerp(
		rig.mouthRound,
		targetLipOpen > 0.12 ? 0.5 + 0.5 * Math.sin(t * 7.8 + rig.mouthPhase * 0.4) : 0,
		1 - Math.exp(-dt * 12),
	);

	// 2.5D Head & Body Pose targets (Girl Cafe Gun range — expressive, fluid, affectionate!)
	const exprBiasX =
		expr === "thinking"
			? 0.28
			: expr === "explain"
				? -0.18
				: expr === "shy"
					? 0.22
					: expr === "pout"
						? -0.26
						: 0;
	const exprBiasY =
		expr === "thinking"
			? -0.22
			: expr === "encourage" || expr === "bliss"
				? 0.18
				: expr === "shy"
					? 0.14
					: 0;
	const exprTilt =
		expr === "thinking"
			? 0.085
			: expr === "encourage"
				? -0.075
				: expr === "shy"
					? 0.09
					: expr === "bliss"
						? Math.sin(t * 2.4) * 0.065 + rig.headPatRubX * 0.11
						: expr === "pout"
							? -0.08
							: expr === "happy"
								? Math.sin(t * 4.6) * 0.038
								: expr === "confident"
									? -0.035
									: 0;

	const idleSwayX = Math.sin(t * 0.72) * 0.16 + Math.sin(t * 0.31) * 0.06;
	const idleSwayY = Math.cos(t * 0.55) * 0.1;

	const gazeScale = inp.focusMode ? 0.82 : 0.76;
	// Smooth tanh saturation so dragging cursor far to screen edges eases gracefully instead of distorting the face
	const softPtrX = Math.tanh(localPtrX * 1.15) * 0.74;
	const softPtrY = Math.tanh(inp.pointerY * 1.15) * 0.68;
	const gazeX = lerp(softPtrX * gazeScale, localWalkVel * 0.52, gaitStrength * 0.55);
	const patTiltX = rig.headPatRubX * 0.24;
	const patNodY = rig.headPatPress * 0.22;
	const cheekPullX = rig.cheekPinchX * 0.009;

	const targetHeadX = clamp(gazeX + idleSwayX * 0.7 + exprBiasX * 0.72 + idleHeadX + patTiltX + cheekPullX, -0.78, 0.78);
	const targetHeadY = clamp(
		softPtrY * 0.75 + idleSwayY * 0.7 + exprBiasY * 0.72 + idleHeadY + patNodY - gaitStrength * 0.05,
		-0.68,
		0.68,
	);
	const targetHeadZ = clamp(
		targetHeadX * 0.085 + exprTilt * 0.85 + idleHeadZ + rig.headPatRubX * 0.075 + Math.cos(gaitPhase) * 0.018 * gaitStrength,
		-0.16,
		0.16,
	);

	const headFollow = 1 - Math.exp(-dt * 7.2);
	const prevHeadX = rig.headX;
	const prevHeadZ = rig.headZ;
	rig.headX = lerp(rig.headX, targetHeadX, headFollow);
	rig.headY = lerp(rig.headY, targetHeadY, headFollow);
	rig.headZ = lerp(rig.headZ, targetHeadZ, headFollow);

	// Body follows head with smooth secondary lag (creates rich 2.5D S-curve posture!)
	const bodyFollow = 1 - Math.exp(-dt * 4.2);
	rig.bodyX = lerp(rig.bodyX, rig.headX * 0.55 + Math.sin(t * 0.48) * 0.06, bodyFollow);
	rig.bodyY = lerp(rig.bodyY, rig.headY * 0.32 + rig.headPatPress * 0.16, bodyFollow);
	rig.bodyZ = lerp(rig.bodyZ, rig.headX * 0.028 + rig.headZ * 0.2, bodyFollow);

	// Fast eye saccade + jewel iris/highlight jelly micro-physics (softly saturated so eyes never look distorted)
	const eyeRate = 1 - Math.exp(-dt * 15.5);
	const eyeTargetX = lerp(Math.tanh(localPtrX * 1.25) * 0.85, localWalkVel * 0.55, gaitStrength * 0.5);
	const eyeTargetY = Math.tanh(inp.pointerY * 1.25) * 0.8;
	const nextEyeX = lerp(rig.eyeX, clamp(eyeTargetX + exprBiasX * 0.35, -0.88, 0.88), eyeRate);
	const nextEyeY = lerp(rig.eyeY, clamp(eyeTargetY + exprBiasY * 0.35, -0.82, 0.82), eyeRate);
	const eyeImpulseX = (nextEyeX - rig.prevEyeX) / dt;
	const eyeImpulseY = (nextEyeY - rig.prevEyeY) / dt;
	rig.prevEyeX = rig.eyeX;
	rig.prevEyeY = rig.eyeY;
	rig.eyeX = nextEyeX;
	rig.eyeY = nextEyeY;

	// Jelly highlight oscillation excited by gaze velocity & bounce
	rig.irisVelX += (-rig.irisJiggleX * 220 - rig.irisVelX * 14 + clamp(eyeImpulseX, -8, 8) * 12) * dt;
	rig.irisJiggleX += rig.irisVelX * dt;
	rig.irisVelY += (-rig.irisJiggleY * 220 - rig.irisVelY * 14 + clamp(eyeImpulseY, -8, 8) * 12 + rig.bounceVel * 0.14) * dt;
	rig.irisJiggleY += rig.irisVelY * dt;
	rig.highlightShimmer = 0.85 + 0.15 * Math.sin(t * 4.2) + clamp(Math.abs(rig.irisJiggleX) * 0.15, 0, 0.25);

	// Breathing + walking gait
	const breath = Math.sin(t * 1.75) * (1 + idleBreathBoost);
	const strideSin = Math.sin(gaitPhase);
	const strideCos = Math.cos(gaitPhase);
	const stepBobY = -Math.abs(strideSin) * 12.0 * gaitStrength + turnLiftY;
	const stepSwayX = strideCos * 5.5 * gaitStrength;
	const stepRoll = strideCos * 0.018 * gaitStrength;
	const walkForwardLean = localWalkVel * 0.04 * (0.4 + 0.6 * gaitStrength);

	// Damped vertical bounce spring
	rig.bounceVel += (-rig.bounceY * 145 - rig.bounceVel * 11.5) * dt;
	rig.bounceY += rig.bounceVel * dt;
	if (Math.abs(rig.bounceY) < 0.04 && Math.abs(rig.bounceVel) < 0.4) {
		rig.bounceY = 0;
		rig.bounceVel = 0;
	}

	// Upper-body / bust soft-body spring physics (signature Girl Cafe Gun responsiveness!)
	const gaitBobAccel = (stepBobY - rig.prevGaitBob) / dt;
	rig.prevGaitBob = stepBobY;
	const chestTargetY = breath * 4.2 + rig.headPatPress * 4.5;
	const chestImpulseY = clamp(-rig.bounceVel * 0.42 - gaitBobAccel * 0.28, -260, 260);
	rig.chestVelY += ((chestTargetY - rig.chestY) * 125 - rig.chestVelY * 7.4 + chestImpulseY) * dt;
	rig.chestY = clamp(rig.chestY + rig.chestVelY * dt, -14, 14);

	const headVelX = (rig.headX - prevHeadX) / dt;
	const headVelZ = (rig.headZ - prevHeadZ) / dt;
	const chestTargetX = rig.bodyX * 5.5 - localWalkVel * 4.0;
	rig.chestVelX += ((chestTargetX - rig.chestX) * 95 - rig.chestVelX * 6.8 + clamp(-headVelX * 18, -140, 140)) * dt;
	rig.chestX = clamp(rig.chestX + rig.chestVelX * dt, -14, 14);

	// Bow-tie ribbon secondary pendulum
	const ribbonTarget = -rig.bodyZ * 1.4 - localWalkVel * 0.14 + Math.sin(t * 2.1) * 0.018;
	rig.ribbonVel += ((ribbonTarget - rig.ribbonAngle) * 82 - rig.ribbonVel * 5.8 - headVelZ * 0.5) * dt;
	rig.ribbonAngle = clamp(rig.ribbonAngle + rig.ribbonVel * dt, -0.35, 0.35);

	// Multi-chain hair physics (ambient breeze + head motion + walk trail + head-pat sway)
	const breeze = Math.sin(t * 1.35) * 0.16 + Math.sin(t * 2.6 + 1.1) * 0.07;
	const walkTrail = clamp(-(localWalkVel * 1.3 + localDragImpulse * 0.95), -1.8, 1.8);
	const commonDriver = -rig.headZ * 2.6 - headVelX * 0.22 + walkTrail + rig.headPatRubX * 0.85;

	stepChain3(rig.hairBangs, commonDriver * 0.52 + breeze * 0.45, dt, 68, 7.6, 0.82);
	stepChain3(rig.hairSideL, commonDriver * 0.95 + breeze * 0.85 + rig.headPatPress * 0.38, dt, 52, 6.4, 0.78);
	stepChain3(rig.hairSideR, commonDriver * 0.95 + breeze * 0.75 - rig.headPatPress * 0.38, dt, 50, 6.2, 0.78);
	stepChain3(rig.hairBackL, commonDriver * 1.25 + breeze * 1.15 + rig.headPatPress * 0.28, dt, 38, 5.2, 0.74);
	stepChain3(rig.hairBackR, commonDriver * 1.25 + breeze * 1.05 - rig.headPatPress * 0.28, dt, 36, 5.0, 0.74);
	stepChain3(rig.hairBackC, commonDriver * 1.1 + breeze * 0.95, dt, 34, 4.9, 0.75);

	// Glasses opacity & diagonal glint sweep
	const targetGlasses = inp.glassesOn ? 1 : 0;
	rig.glassesOpacity = lerp(rig.glassesOpacity, targetGlasses, 1 - Math.exp(-dt * 12));
	if (rig.glassesOpacity < 0.005) rig.glassesOpacity = 0;
	if (rig.glassesOpacity > 0.995) rig.glassesOpacity = 1;

	if (rig.glassesGlint > 0) {
		rig.glassesGlint += dt * 1.65;
		if (rig.glassesGlint >= 1.15) rig.glassesGlint = 0;
	} else if (expr === "confident" && inp.glassesOn && Math.sin(t * 1.3) > 0.992) {
		rig.glassesGlint = 0.001;
	}

	rig.warmGlow = Math.max(0, rig.warmGlow - dt * 0.48);

	// Natural organic blink state machine (suppressed on happy/bliss closed-eye expressions)
	const patSquint = clamp(rig.headPatPress * 0.92, 0, 0.92);
	if (expr === "happy" || expr === "bliss") {
		rig.blinkPhase = 0;
		rig.blinkState = "idle";
	} else if (rig.blinkState === "idle") {
		rig.blinkTimer -= dt;
		if (rig.blinkTimer <= 0) {
			rig.blinkState = "closing";
			rig.doubleBlinkQueued = Math.random() < 0.2;
		}
	} else if (rig.blinkState === "closing") {
		rig.blinkPhase = Math.min(1, rig.blinkPhase + dt * 15.0);
		if (rig.blinkPhase >= 1) rig.blinkState = "opening";
	} else {
		rig.blinkPhase = Math.max(0, rig.blinkPhase - dt * 11.2);
		if (rig.blinkPhase <= 0) {
			// Subtle highlight jelly on eye reopen!
			rig.irisVelY += -22;
			if (rig.doubleBlinkQueued) {
				rig.doubleBlinkQueued = false;
				rig.blinkState = "closing";
			} else {
				rig.blinkState = "idle";
				rig.blinkTimer = 2.5 + Math.random() * 3.5;
			}
		}
	}

	const effectiveBlink = Math.max(rig.blinkPhase, patSquint);
	const eyeOpenScale = 1 - effectiveBlink * 0.93;
	const blinkSmileBoost = effectiveBlink > 0.66 ? (effectiveBlink - 0.66) / 0.34 : 0;

	// Compute smooth per-layer opacities
	const overrides = EXPRESSION_BY_ID[expr].layerOverrides;
	const lipActive = usingRealAudio || rig.mouthOpen > 0.08;
	const blendRate = 1 - Math.exp(-dt * 14.5);

	for (const lyr of layers) {
		let target = overrides[lyr.id] !== undefined ? overrides[lyr.id]! : lyr.defaultVisible ? 1 : 0;

		// Glasses toggle smoothly overrides Glasses_Frame & Glasses_Lens
		if (GLASSES_IDS.has(lyr.id)) {
			target *= rig.glassesOpacity;
		}

		// Live blushing boost during active head-pat or cheek pinch!
		if (lyr.id === "Blush") {
			const touchBlush = clamp(rig.headPatPress * 0.95 + (rig.cheekPinchSide ? 0.68 : 0), 0, 1);
			target = Math.max(target, touchBlush);
		} else if (lyr.id === "Blush_Deep") {
			const deepBlush = clamp((rig.headPatPress - 0.25) * 1.1, 0, 0.92);
			target = Math.max(target, deepBlush);
		}

		// Dynamic mouth cross-fading for lip-sync
		if (lipActive && MOUTH_IDS.has(lyr.id)) {
			const open = rig.mouthOpen;
			if (lyr.id === "Mouth_Smile") {
				target = open < 0.2 ? 1 - open / 0.2 : 0;
			} else if (lyr.id === "Mouth_Open_O") {
				target = open >= 0.14 && open < 0.62 ? 1 : 0;
			} else if (lyr.id === "Mouth_Open_Happy" || lyr.id === "Mouth_Open_A") {
				target = open >= 0.52 ? 1 : 0;
			} else {
				target = 0;
			}
		}

		const prevOp = rig.opacities.get(lyr.id) ?? (lyr.defaultVisible ? 1 : 0);
		const isArmPose = lyr.id === "Arm_R" || GESTURE_IDS.has(lyr.id);
		const rate =
			MOUTH_IDS.has(lyr.id) && lipActive
				? usingRealAudio
					? 0.72
					: 0.56
				: isArmPose
					? 1 - Math.exp(-dt * 28.0)
					: blendRate;
		const nextOp = lerp(prevOp, target, rate);
		rig.opacities.set(lyr.id, nextOp < 0.004 ? 0 : nextOp > 0.996 ? 1 : nextOp);
	}

	// Update particles
	for (let i = rig.particles.length - 1; i >= 0; i--) {
		const p = rig.particles[i]!;
		p.life += dt;
		if (p.life >= p.maxLife) {
			rig.particles.splice(i, 1);
			continue;
		}
		p.x += p.vx * dt;
		p.y += p.vy * dt;
		p.vy += (p.kind === "heart" ? 24 : 58) * dt;
		p.rot += p.vrot * dt;
		p.alpha = 1 - p.life / p.maxLife;
	}

	return {
		turnSign,
		mirrorScaleX,
		turnLiftY,
		breath,
		stepBobY,
		stepSwayX,
		stepRoll,
		walkForwardLean,
		strideSin,
		gaitStrength,
		eyeOpenScale,
		blinkSmileBoost,
	};
}
