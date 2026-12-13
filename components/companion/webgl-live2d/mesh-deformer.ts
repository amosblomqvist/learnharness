import type { CompanionPivots, ResolvedLayerSpec, RigState } from "./types";

export interface DeformContext {
	pivots: CompanionPivots;
	rig: RigState;
	time: number;
	breath: number;
	stepBobY: number;
	stepSwayX: number;
	stepRoll: number;
	walkForwardLean: number;
	strideSin: number;
	gaitStrength: number;
	mirrorScaleX: number;
	eyeOpenScale: number;
	speaking: boolean;
	expression: string;
}

export interface ArtMeshGeometry {
	cols: number;
	rows: number;
	vertexCount: number;
	indexCount: number;
	/** Base UV coordinates [u, v] in [0, 1], static across frames. */
	uvs: Float32Array;
	/** Dynamic vertex positions [x, y] in 1024x1024 virtual space, updated every frame. */
	positions: Float32Array;
	/** Triangle index list (Uint16Array). */
	indices: Uint16Array;
}

/** Allocate a regular subdivided triangle ArtMesh for a sprite layer. */
export function createArtMeshGeometry(cols: number, rows: number): ArtMeshGeometry {
	const vCols = cols + 1;
	const vRows = rows + 1;
	const vertexCount = vCols * vRows;
	const uvs = new Float32Array(vertexCount * 2);
	const positions = new Float32Array(vertexCount * 2);

	let vi = 0;
	for (let r = 0; r <= rows; r++) {
		const v = r / rows;
		for (let c = 0; c <= cols; c++) {
			const u = c / cols;
			uvs[vi] = u;
			uvs[vi + 1] = v;
			vi += 2;
		}
	}

	const indices = new Uint16Array(cols * rows * 6);
	let ii = 0;
	for (let r = 0; r < rows; r++) {
		for (let c = 0; c < cols; c++) {
			const i00 = r * vCols + c;
			const i10 = i00 + 1;
			const i01 = i00 + vCols;
			const i11 = i01 + 1;
			indices[ii++] = i00;
			indices[ii++] = i10;
			indices[ii++] = i01;
			indices[ii++] = i10;
			indices[ii++] = i11;
			indices[ii++] = i01;
		}
	}

	return {
		cols,
		rows,
		vertexCount,
		indexCount: indices.length,
		uvs,
		positions,
		indices,
	};
}

function rotateAround(x: number, y: number, px: number, py: number, angle: number): [number, number] {
	if (Math.abs(angle) < 1e-5) return [x, y];
	const c = Math.cos(angle);
	const s = Math.sin(angle);
	const dx = x - px;
	const dy = y - py;
	return [px + dx * c - dy * s, py + dx * s + dy * c];
}

/** Smooth 2D capsule distance (returns penetration ratio in [0, 1] and outward normal). */
function capsulePenetration(
	px: number,
	py: number,
	ax: number,
	ay: number,
	bx: number,
	by: number,
	radius: number,
): { pen: number; nx: number; ny: number } {
	const abx = bx - ax;
	const aby = by - ay;
	const abLenSq = abx * abx + aby * aby;
	const t = abLenSq > 1e-5 ? Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / abLenSq)) : 0;
	const cx = ax + abx * t;
	const cy = ay + aby * t;
	const dx = px - cx;
	const dy = py - cy;
	const dist = Math.hypot(dx, dy);
	if (dist >= radius) return { pen: 0, nx: 0, ny: 0 };
	const raw = (radius - dist) / radius;
	const pen = raw * raw * (3 - 2 * raw); // smoothstep falloff
	if (dist < 1e-4) return { pen, nx: -1, ny: 0 };
	return { pen, nx: dx / dist, ny: dy / dist };
}

/**
 * Compute 2.5D perspective, curved eyelid blink, 3-chain hair wave bending,
 * upper-torso/bust soft-body bounce, ribbon pendulum, and interactive cheek-pinch/head-pat
 * vertex displacements for a single ArtMesh in virtual 1024x1024 coordinates.
 */
export function deformLayerMesh(
	layer: ResolvedLayerSpec,
	geom: ArtMeshGeometry,
	ctx: DeformContext,
): void {
	const { pivots, rig, time, breath, stepBobY, stepSwayX, stepRoll, walkForwardLean, strideSin, gaitStrength } = ctx;
	const role = layer.role;
	const cols = geom.cols;
	const rows = geom.rows;
	const out = geom.positions;

	const headPx = pivots.head.x;
	const headPy = pivots.head.y;
	const bodyPx = pivots.body.x;
	const bodyPy = pivots.body.y;
	const chestPx = pivots.chest?.x ?? 512;
	const chestPy = pivots.chest?.y ?? 478;
	const ribbonPx = pivots.ribbon?.x ?? 512;
	const ribbonPy = pivots.ribbon?.y ?? 392;

	// Root body motion
	const bodySwayX = rig.bodyX * 7.5 + stepSwayX;
	const bodyTilt = rig.bodyZ + walkForwardLean + stepRoll;
	const breathScaleY = 1 + breath * 0.0085;
	const bodyOffsetY = rig.bounceY * 0.36 + stepBobY;

	// 2.5D head translation & rotation (graceful bounds so chin never detaches from neck!)
	const headTx = rig.headX * 9.5;
	const headTy = rig.headY * 5.8 + breath * 2.2 + rig.headPatPress * 5.5 + stepBobY * 0.14;
	const headRot = rig.headZ;

	// Cohesive 2.5D multi-plane parallax (keeps glasses, eyes, and bangs tightly locked to skull!)
	const parallaxX = rig.headX * layer.depth * 10.0;
	const parallaxY = rig.headY * layer.depth * 6.5;

	// Eye gaze & jelly offset (expressive, never wall-eyed or overflowing sclera)
	const eyeOffX = rig.eyeX * 4.4 + rig.irisJiggleX * 0.38;
	const eyeOffY = rig.eyeY * 2.6 + rig.irisJiggleY * 0.32;
	const hlOffX = rig.eyeX * 5.1 + rig.irisJiggleX * 0.72;
	const hlOffY = rig.eyeY * 3.1 + rig.irisJiggleY * 0.62;

	// Cheek pinch anchor in virtual coordinates
	const pinchCenterX = rig.cheekPinchSide === "r" ? 452 : 572;
	const pinchCenterY = 264;
	const pinchActive = rig.cheekPinchSide !== null && (Math.abs(rig.cheekPinchX) > 0.15 || Math.abs(rig.cheekPinchY) > 0.15);

	// 2D Soft-Body Collision Drivers (active gesture opacities drive elastic bust compression & hair-arm repulsion!)
	const cheekPress = rig.opacities.get("Hand_Cheek") ?? 0;
	const glassesPress = rig.opacities.get("Hand_Glasses") ?? 0;
	const chinPress = rig.opacities.get("Hand_Chin") ?? 0;
	const pointPress = rig.opacities.get("Hand_Point") ?? 0;
	const armChestPress = Math.min(1, Math.max(cheekPress, glassesPress, chinPress));
	const armRaise = Math.min(1, Math.max(armChestPress, pointPress * 0.7));

	let vi = 0;
	for (let r = 0; r <= rows; r++) {
		const v = r / rows;
		for (let c = 0; c <= cols; c++) {
			const u = c / cols;
			let x = layer.x + u * layer.w;
			let y = layer.y + v * layer.h;

			// ── 1. Part-local organic mesh deformations ──────────────────

			// A) Multi-segment 3-chain hair wave bending (root locked, mid bends, tips whip!)
			if (
				role === "hair_back_center" ||
				role === "hair_back_l" ||
				role === "hair_back_r" ||
				role === "hair_side_l" ||
				role === "hair_side_r" ||
				role === "hair_bangs" ||
				role === "hair_bangs_l" ||
				role === "hair_bangs_r"
			) {
				const chain =
					role === "hair_bangs" || role === "hair_bangs_l" || role === "hair_bangs_r"
						? rig.hairBangs
						: role === "hair_side_l"
							? rig.hairSideL
							: role === "hair_side_r"
								? rig.hairSideR
								: role === "hair_back_l"
									? rig.hairBackL
									: role === "hair_back_r"
										? rig.hairBackR
										: rig.hairBackC;

				const amp =
					role === "hair_bangs" || role === "hair_bangs_l" || role === "hair_bangs_r"
						? 11.5
						: role === "hair_side_l" || role === "hair_side_r"
							? 21.0
							: 29.0;

				// Smooth cubic blend along vertical hair length v in [0, 1]
				const w1 = v * (1 - v) * 2.2;
				const w2 = v * v * (1 - v * 0.35);
				const w3 = v * v * v;
				const waveFlutter = Math.sin(time * 2.4 + v * 4.2 + u * 2.1) * 2.2 * v * v;
				const bendX = (chain.p1 * w1 * 0.45 + chain.p2 * w2 * 0.72 + chain.p3 * w3 * 1.0) * amp + waveFlutter;
				const liftY = Math.abs(bendX) * 0.14 * v;

				// Head-pat gentle top hair compression & outward splay
				const crownWeight = Math.max(0, 1 - v * 2.1);
				const patSquishY = rig.headPatPress * 7.5 * crownWeight;
				const patSpreadX = (x - headPx) * rig.headPatPress * 0.035 * crownWeight;

				x += bendX + patSpreadX;
				y += patSquishY - liftY;

				// 2D Soft-Body Collision Detection: Hair vs. Raised Arm Capsule & Shoulder/Arm Anti-Clipping
				const strandFlex = Math.max(0, Math.min(1, (v - 0.26) / 0.45));
				if (strandFlex > 0.001) {
					if (role === "hair_side_r") {
						if (armChestPress > 0.005) {
							// Push lower front side-lock smoothly outward (-X) around the raised wrist/cuff capsule
							const capTopY = chinPress > cheekPress ? 345 : 315;
							const { pen } = capsulePenetration(x, y, 408, 496, 418, capTopY, 56);
							if (pen > 0) {
								x -= pen * 20.0 * armChestPress * strandFlex;
								y += pen * 3.0 * armChestPress * strandFlex;
							}
						} else if (y > 358) {
							// Rest-pose shoulder/upper-arm capsule prevents hair from clipping sharply across outer sleeve
							const { pen, nx } = capsulePenetration(x, y, 368, 386, 344, 520, 32);
							if (pen > 0 && nx > -0.2) {
								x += pen * 9.5 * strandFlex;
							}
						}
					} else if (role === "hair_side_l" && y > 358) {
						// Symmetric shoulder/upper-arm anti-clipping on viewer-right sleeve
						const { pen, nx } = capsulePenetration(x, y, 656, 386, 680, 520, 32);
						if (pen > 0 && nx < 0.2) {
							x -= pen * 9.5 * strandFlex;
						}
					} else if (role === "hair_back_r") {
						if (armRaise > 0.005) {
							// Part outer back hair gracefully outward around raised forearm/elbow
							const { pen } = capsulePenetration(x, y, 362, 540, 396, 370, 62);
							if (pen > 0) {
								x -= pen * 12.0 * armRaise * strandFlex;
							}
						}
						// Prevent back hair from swinging inward into torso/armpit cavity
						if (y > 420 && x > 392) {
							const inward = Math.min(1, (x - 392) / 36);
							x -= inward * 10.0 * strandFlex;
						}
					} else if (role === "hair_back_l") {
						// Symmetric torso/armpit repulsion on viewer-right back hair
						if (y > 420 && x < 632) {
							const inward = Math.min(1, (632 - x) / 36);
							x += inward * 10.0 * strandFlex;
						}
					}
				}
			}

			// B) Unified 2.5D Face-Plane Perspective Warp (shared across face, eyes, brows, glasses, nose & mouth
			//    so facial features NEVER detach or poke outside the cheek contour at extreme gaze angles!)
			const isFacePlane =
				role === "face_base" ||
				role === "blush" ||
				role === "nose" ||
				role === "mouth" ||
				role === "brow_l" ||
				role === "brow_r" ||
				role === "glasses_frame" ||
				role === "glasses_lens" ||
				role === "eye_white_l" ||
				role === "eye_white_r" ||
				role === "eye_iris_l" ||
				role === "eye_iris_r" ||
				role === "eye_highlight_l" ||
				role === "eye_highlight_r" ||
				role === "eye_lash_l" ||
				role === "eye_lash_r" ||
				role === "eye_smile_l" ||
				role === "eye_smile_r" ||
				role === "eye_bliss_l" ||
				role === "eye_bliss_r";

			if (isFacePlane) {
				const nx = (x - headPx) / 115;
				const ny = (y - headPy) / 115;
				const sideCompress = 1 - Math.abs(rig.headX) * 0.036 + nx * rig.headX * 0.038;
				x = headPx + (x - headPx) * sideCompress;
				const pitchSkew = ny * rig.headY * 3.2 + (1 - nx * nx * 0.35) * rig.headY * 1.5;
				y += pitchSkew;
			}

			if (role === "face_base" || role === "blush") {
				const nx = (x - headPx) / 115;
				const ny = (y - headPy) / 115;
				// Subtle cheek lift when smiling/happy/bliss
				if (ctx.expression === "happy" || ctx.expression === "bliss") {
					const cheekZone = Math.exp(-((Math.abs(nx) - 0.55) ** 2) * 5.0 - ((ny - 0.32) ** 2) * 5.0);
					y -= cheekZone * 3.2;
				}
				// Interactive Gaussian cheek squish/pinch deformation!
				if (pinchActive) {
					const dx = x - pinchCenterX;
					const dy = y - pinchCenterY;
					const dist2 = dx * dx + dy * dy;
					const g = Math.exp(-dist2 / (46 * 46));
					x += rig.cheekPinchX * g * 0.92;
					y += rig.cheekPinchY * g * 0.85;
				}
			}

			// C) Curved eyelid blink + 2.5D far-eye perspective narrowing
			if (
				role === "eye_white_l" ||
				role === "eye_white_r" ||
				role === "eye_iris_l" ||
				role === "eye_iris_r" ||
				role === "eye_highlight_l" ||
				role === "eye_highlight_r" ||
				role === "eye_lash_l" ||
				role === "eye_lash_r"
			) {
				const isLeft = role.endsWith("_l");
				const eyePivot = isLeft ? pivots.eyeL : pivots.eyeR;
				// Subtle far-eye foreshortening (layered cleanly on top of unified face-plane perspective)
				const eyeScaleX = 1 - (isLeft ? Math.max(0, -rig.headX) : Math.max(0, rig.headX)) * 0.055;
				x = eyePivot.x + (x - eyePivot.x) * eyeScaleX;

				// Iris / highlight gaze shift + jelly oscillation
				if (role === "eye_iris_l" || role === "eye_iris_r") {
					x += eyeOffX;
					y += eyeOffY;
				} else if (role === "eye_highlight_l" || role === "eye_highlight_r") {
					x += hlOffX;
					y += hlOffY;
				}

				// Curved upper-lid compression on blink (upper vertices drop further in center, natural eyelid arch!)
				const closeAmt = 1 - ctx.eyeOpenScale;
				if (closeAmt > 0.005) {
					const arch = 1 - Math.pow((u - 0.5) * 1.7, 2) * 0.28;
					const dy = y - eyePivot.y;
					if (dy < 0) {
						y = eyePivot.y + dy * (1 - closeAmt * 0.94 * arch);
					} else {
						y = eyePivot.y + dy * (1 - closeAmt * 0.72);
					}
				}
			}

			// D) Expressive Eyebrows (arched, raised, or gently furrowed per emotion)
			if (role === "brow_l" || role === "brow_r") {
				const isLeft = role === "brow_l";
				const innerU = isLeft ? 1 - u : u; // 1 = near nose bridge, 0 = outer tail
				let browLift = 0;
				let browTilt = 0;
				if (ctx.expression === "surprised") {
					browLift = -6.2;
				} else if (ctx.expression === "happy" || ctx.expression === "bliss") {
					browLift = -3.0;
					browTilt = (innerU - 0.5) * 3.5;
				} else if (ctx.expression === "shy" || ctx.expression === "encourage") {
					browLift = -1.2;
					browTilt = (innerU - 0.5) * -5.2; // sweet gentle worried/shy arch
				} else if (ctx.expression === "pout") {
					browLift = 2.0;
					browTilt = (innerU - 0.5) * 5.8; // playful cute pout furrow
				} else if (ctx.expression === "thinking" && !isLeft) {
					browLift = -3.4;
				}
				y += browLift + browTilt - rig.headY * 2.2;
			}

			// E) Continuous Mouth Mesh Deformation (organic jaw drop + vowel rounding + cheek-pinch pull)
			if (role === "mouth") {
				const mx = layer.x + layer.w * 0.5;
				const my = layer.y + layer.h * 0.5;
				const openBoost = 1 + rig.mouthOpen * 0.28;
				const roundNarrow = 1 - rig.mouthRound * rig.mouthOpen * 0.14;
				x = mx + (x - mx) * roundNarrow;
				y = my + (y - my) * openBoost;
				if (pinchActive) {
					const pull = Math.exp(-(((x - pinchCenterX) ** 2 + (y - pinchCenterY) ** 2) / (95 * 95)));
					x += rig.cheekPinchX * pull * 0.35;
					y += rig.cheekPinchY * pull * 0.25;
				}
			}

			// F) Glasses forward parallax + confident lift + slight slide on toggle
			if (role === "glasses_frame" || role === "glasses_lens") {
				const liftY = ctx.expression === "confident" ? -2.6 + Math.sin(time * 2.4) * 1.1 : 0;
				const toggleSlideY = (1 - rig.glassesOpacity) * -14;
				y += liftY + toggleSlideY;
			}

			// G) Upper-Body / Fitted Blouse Soft-Body Bust Breathing & Inertia Warp
			//    Strictly interior-masked so shoulders, collar, waist & arm seams stay 100% locked (ZERO clipping!)
			if (role === "body_torso" || role === "body_cardigan") {
				// 2.5D body turn perspective around spine centerline (shared identically with Skirt_Top waistband!)
				const dxSpine = x - bodyPx;
				const torsoTurnScale = 1 - Math.abs(rig.bodyX) * 0.036 + (dxSpine / 230) * rig.bodyX * 0.048;
				x = bodyPx + dxSpine * torsoTurnScale;

				// Boundary fade mask: 1.0 inside bust, smoothly 0.0 at shoulders (x<410/x>614), collar (y<370) & waist (y>562)
				const edgeX = Math.max(0, Math.min(1, (Math.min(x - 404, 620 - x)) / 36));
				const edgeY = Math.max(0, Math.min(1, (Math.min(y - 368, 574 - y)) / 42));
				const interiorGate = edgeX * edgeY;

				const chestL = Math.exp(-(((x - (chestPx + 48)) ** 2) / (54 * 54) + ((y - chestPy) ** 2) / (48 * 48)));
				const chestR = Math.exp(-(((x - (chestPx - 48)) ** 2) / (54 * 54) + ((y - chestPy) ** 2) / (48 * 48)));
				const chestWeight = Math.min(1, chestL + chestR) * interiorGate;

				// Natural elastic vertical bounce + subtle horizontal inertia + gentle breathing swell (zero seam shear!)
				y += rig.chestY * chestWeight * 0.72;
				x += rig.chestX * chestWeight * 0.36;
				const swell = 1 + breath * 0.012 * chestWeight;
				x = chestPx + (x - chestPx) * swell;

				// 2D Soft-Body Elastic Arm-vs-Bust Collision:
				// When the right forearm raises across the chest (shy / pout / thinking / confident), the soft right
				// breast elastically compresses inward (+X toward sternum) and gently lifts (-Y) to yield to the arm!
				if (armChestPress > 0.005 && interiorGate > 0.001) {
					const contactDist2 = ((x - 434) / 48) ** 2 + ((y - 492) / 58) ** 2;
					const contactW = Math.exp(-contactDist2) * interiorGate;
					const cleavageDist2 = ((x - 476) / 42) ** 2 + ((y - 486) / 52) ** 2;
					const cleavageW = Math.exp(-cleavageDist2) * interiorGate;
					// Compress outer right bust inward (+X) and slightly upward (-Y) like soft elastic tissue
					x += (contactW * 11.5 + cleavageW * 3.8) * armChestPress;
					y -= (contactW * 3.6 + cleavageW * 1.2) * armChestPress;
				}
			}

			// H) Bow-tie Ribbon Independent Soft Pendulum
			if (role === "body_ribbon") {
				const dxSpine = x - bodyPx;
				const torsoTurnScale = 1 - Math.abs(rig.bodyX) * 0.036 + (dxSpine / 230) * rig.bodyX * 0.048;
				const bx0 = bodyPx + dxSpine * torsoTurnScale;
				const [rx, ry] = rotateAround(bx0, y, ribbonPx, ribbonPy, rig.ribbonAngle);
				x = rx + rig.chestX * 0.28;
				y = ry + rig.chestY * 0.42;
			}

			// I) Skirt: top waistband (v=0) shares 100% EXACT torsoTurnScale with Shirt_Torso -> ZERO waist gap!
			if (role === "body_skirt") {
				const dxSpine = x - bodyPx;
				const waistGlue = 1 - Math.min(1, v * 1.6);
				const torsoTurnScale =
					1 - Math.abs(rig.bodyX) * 0.036 * waistGlue + (dxSpine / 230) * rig.bodyX * 0.048 * waistGlue;
				x = bodyPx + dxSpine * torsoTurnScale;
				const hemWeight = v * v;
				x += -strideSin * 5.5 * gaitStrength * hemWeight;
				y += Math.abs(strideSin) * 2.2 * gaitStrength * hemWeight;
			}

			// J) Arms counter-swinging during walk + relaxed breathing sway (shoulder root locked to torso!)
			if (role === "arm_l" || role === "arm_r") {
				const armPivot = role === "arm_r" ? pivots.armR : pivots.armL;
				const armSign = role === "arm_r" ? 1 : -1;
				// Keep upper shoulder cap rigidly glued; swing grows smoothly below shoulder (v > 0.12)
				const swingWeight = Math.max(0, Math.min(1, (v - 0.08) / 0.35));
				const armSwing =
					armSign * (breath * 0.012 + rig.bodyX * 0.012 + strideSin * 0.095 * gaitStrength) * swingWeight;
				const [rx, ry] = rotateAround(x, y, armPivot.x, armPivot.y, armSwing);
				const dxSpine = rx - bodyPx;
				const rootGlue = 1 - Math.min(1, v * 1.3);
				const shoulderTurn =
					1 - Math.abs(rig.bodyX) * 0.036 * rootGlue + (dxSpine / 230) * rig.bodyX * 0.048 * rootGlue;
				x = bodyPx + dxSpine * shoulderTurn;
				y = ry;
			}

			// K) Raised Gesture Overlays (shoulder & inner bust edge rigidly locked to Shirt_Torso -> ZERO clipping!)
			if (role === "gesture") {
				const voiceAccent = rig.audioLipLevel > 0.02 ? rig.audioLipLevel * 2.8 : 0;
				const gestureBob =
					layer.id === "Hand_Point"
						? Math.sin(time * 3.6) * (ctx.speaking ? 3.0 : 1.1) - voiceAccent + stepBobY * 0.16
						: Math.sin(time * 2.0) * 0.9 + stepBobY * 0.12;
				// Only the outer/upper hand & forearm animate; inner shoulder seam (u -> 1, v > 0.45) stays 100% locked!
				const outerFactor = Math.max(0, Math.min(1, (0.86 - u) / 0.45));
				const upperFactor = Math.max(0, Math.min(1, (0.68 - v) / 0.45));
				const handMobility = outerFactor * (0.35 + 0.65 * upperFactor);
				const gRot = (rig.headZ * 0.12 + (layer.id === "Hand_Point" ? Math.sin(time * 3.6) * 0.014 : 0)) * handMobility;
				const [rx, ry] = rotateAround(x, y, pivots.armR.x, pivots.armR.y, gRot);
				const dxSpine = rx - bodyPx;
				const torsoTurnScale = 1 - Math.abs(rig.bodyX) * 0.036 + (dxSpine / 230) * rig.bodyX * 0.048;
				x = bodyPx + dxSpine * torsoTurnScale;
				y = ry + gestureBob * handMobility;

				// Subtle tactile counter-yield on forearm cushion contacting elastic right breast
				if (layer.id !== "Hand_Point" && armChestPress > 0.005) {
					const cuffContact = Math.exp(-(((x - 422) / 36) ** 2 + ((y - 486) / 62) ** 2));
					x -= cuffContact * 2.0 * armChestPress;
				}
			}

			// ── 2. Hierarchical Head Transform (Head_Base, Face, Glasses, Front Hair) ──
			if (layer.isHead) {
				// Side hair smoothly transitions parallax from scalp root (locked to head) to flowing tips
				const depthRamp =
					role === "hair_side_l" || role === "hair_side_r"
						? 0.45 + 0.55 * v
						: 1.0;
				x += parallaxX * depthRamp;
				y += parallaxY * depthRamp;
				const [hx, hy] = rotateAround(x, y, headPx, headPy, headRot);
				x = hx + headTx;
				y = hy + headTy;
			} else if (role === "hair_back_center" || role === "hair_back_l" || role === "hair_back_r") {
				// Root (v=0) stays locked cohesively to head crown so hair NEVER tears apart;
				// inverse 2.5D depth parallax ramps smoothly down toward the flowing lower waves (v=1)!
				const tipFactor = v * v;
				x += parallaxX * 0.58 * tipFactor;
				y += parallaxY * 0.45 * tipFactor;
				const rotWeight = 1.0 - 0.35 * v;
				const txWeight = 1.0 - 0.32 * v;
				const [hx, hy] = rotateAround(x, y, headPx, headPy, headRot * rotWeight);
				x = hx + headTx * txWeight;
				y = hy + headTy * txWeight;
			}

			// ── 3. Hierarchical Root Body Transform (Breathing + Tilt + Bounce + Walk) ──
			y = bodyPy + (y - bodyPy) * breathScaleY;
			const [bx, by] = rotateAround(x, y, bodyPx, bodyPy, bodyTilt);
			x = bx + bodySwayX;
			y = by + bodyOffsetY;

			// ── 4. Horizontal Mirror (smooth walk turn around x = 512) ──
			x = 512 + (x - 512) * ctx.mirrorScaleX;

			out[vi] = x;
			out[vi + 1] = y;
			vi += 2;
		}
	}
}
