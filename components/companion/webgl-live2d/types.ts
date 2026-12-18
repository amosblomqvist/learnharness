import type {
	CompanionEffect,
	CompanionExpression,
	CompanionHitZone,
	CompanionLiveTouchState,
	CompanionMotionSnapshot,
} from "@/src/core";

export type LayerPartRole =
	| "hair_back_center"
	| "hair_back_l"
	| "hair_back_r"
	| "hair_side_l"
	| "hair_side_r"
	| "hair_bangs"
	| "hair_bangs_l"
	| "hair_bangs_r"
	| "hairpin"
	| "neck"
	| "body_torso"
	| "body_skirt"
	| "body_cardigan"
	| "body_ribbon"
	| "arm_l"
	| "arm_r"
	| "gesture"
	| "ear_l"
	| "ear_r"
	| "face_base"
	| "blush"
	| "nose"
	| "mouth"
	| "eye_white_l"
	| "eye_white_r"
	| "eye_iris_l"
	| "eye_iris_r"
	| "eye_highlight_l"
	| "eye_highlight_r"
	| "eye_lash_l"
	| "eye_lash_r"
	| "eye_smile_l"
	| "eye_smile_r"
	| "eye_bliss_l"
	| "eye_bliss_r"
	| "brow_l"
	| "brow_r"
	| "glasses_lens"
	| "glasses_frame";

export interface ManifestLayer {
	id: string;
	group: string;
	src: string;
	x: number;
	y: number;
	w: number;
	h: number;
	defaultVisible: boolean;
	/** Optional v2 metadata (inferred automatically when reading v1 manifests). */
	role?: LayerPartRole;
	depth?: number;
	meshCols?: number;
	meshRows?: number;
	clipTo?: string;
	/** True when this layer belongs to the swappable outfit pack rather than the persistent head/character base. */
	outfitPart?: boolean;
}

export interface CompanionViewport {
	x: number;
	y: number;
	w: number;
	h: number;
}

export interface CompanionPivots {
	body: { x: number; y: number };
	neck: { x: number; y: number };
	head: { x: number; y: number };
	chest?: { x: number; y: number };
	ribbon?: { x: number; y: number };
	armR: { x: number; y: number };
	armL: { x: number; y: number };
	eyeR: { x: number; y: number };
	eyeL: { x: number; y: number };
	mouth?: { x: number; y: number };
}

export interface CompanionManifest {
	version: number;
	character: string;
	outfit?: {
		id: string;
		label: string;
		swappable: boolean;
	};
	canvas: { width: number; height: number };
	viewport?: CompanionViewport;
	pivots: CompanionPivots;
	layers: ManifestLayer[];
}

export interface ResolvedLayerSpec extends ManifestLayer {
	role: LayerPartRole;
	depth: number;
	meshCols: number;
	meshRows: number;
	isHead: boolean;
}

export interface Particle {
	x: number;
	y: number;
	vx: number;
	vy: number;
	size: number;
	alpha: number;
	life: number;
	maxLife: number;
	color: string;
	rot: number;
	vrot: number;
	kind: "star" | "dot" | "heart";
}

export interface Live2DFrameInputs {
	dt: number;
	time: number;
	expression: CompanionExpression;
	speaking: boolean;
	speechPulse: number;
	effect: CompanionEffect;
	effectTick: number;
	glassesOn: boolean;
	audioLevel: number;
	pointerX: number;
	pointerY: number;
	pointerInside: boolean;
	motion: CompanionMotionSnapshot | null;
	touch: CompanionLiveTouchState | null;
	focusMode: boolean;
}

export interface Chain3 {
	p1: number;
	v1: number;
	p2: number;
	v2: number;
	p3: number;
	v3: number;
}

export interface RigState {
	// 2.5D head & body Euler-like parameters in [-1, 1]
	headX: number;
	headY: number;
	headZ: number;
	bodyX: number;
	bodyY: number;
	bodyZ: number;

	// Eye gaze & jelly physics
	eyeX: number;
	eyeY: number;
	irisJiggleX: number;
	irisJiggleY: number;
	irisVelX: number;
	irisVelY: number;
	prevEyeX: number;
	prevEyeY: number;
	highlightShimmer: number;

	// Blink state machine
	blinkPhase: number;
	blinkTimer: number;
	blinkState: "idle" | "closing" | "opening";
	doubleBlinkQueued: boolean;

	// Multi-chain soft-body hair physics (3-segment damped pendulums)
	hairBangs: Chain3;
	hairSideL: Chain3;
	hairSideR: Chain3;
	hairBackL: Chain3;
	hairBackR: Chain3;
	hairBackC: Chain3;

	// Upper-body / bust / ribbon soft-body spring physics
	chestY: number;
	chestVelY: number;
	chestX: number;
	chestVelX: number;
	ribbonAngle: number;
	ribbonVel: number;

	// Walking & reaction bounce
	bounceY: number;
	bounceVel: number;
	prevTurnSign: number;
	prevGaitBob: number;

	// Speech & mouth openness
	mouthPhase: number;
	mouthEnergy: number;
	audioLipLevel: number;
	mouthOpen: number;
	mouthRound: number;
	lastSpeechPulse: number;
	lastEffectTick: number;

	// Interactive touch deformations
	headPatPress: number;
	headPatPressVel: number;
	headPatRubX: number;
	cheekPinchSide: "l" | "r" | null;
	cheekPinchX: number;
	cheekPinchY: number;
	cheekVelX: number;
	cheekVelY: number;

	// Glasses toggle + diagonal shine glint
	glassesOpacity: number;
	glassesGlint: number; // 0 = inactive, >0..1 sweeping across lens

	// Ambient effects & idle micro-motion script
	warmGlow: number;
	idleAction: "none" | "tilt_curious" | "nod_warm" | "glasses_adjust" | "breath_sigh";
	idleActionTimer: number;
	idleActionElapsed: number;
	idleActionDuration: number;

	// Smoothed per-layer opacities
	opacities: Map<string, number>;

	// Overlay particles (hearts, stars, dots)
	particles: Particle[];
}

export interface ZoneInteractionCallbacks {
	onTapZone?: (zone: CompanionHitZone) => void;
	onHeadPatComplete?: () => void;
	onLiveTouchChange?: (touch: CompanionLiveTouchState) => void;
}
