import { createArtMeshGeometry, deformLayerMesh, type ArtMeshGeometry, type DeformContext } from "./mesh-deformer";
import type { CompanionViewport, ResolvedLayerSpec } from "./types";

const VERTEX_SHADER_SRC = `
attribute vec2 aPos;
attribute vec2 aUv;

uniform vec4 uViewport; // x, y, w, h in virtual 1024x1024 space
uniform vec4 uFit;      // offsetX, offsetY, scaleX, scaleY in NDC/pixel transform
uniform vec2 uResolution;

varying vec2 vUv;

void main() {
	vec2 px = vec2(
		uFit.x + (aPos.x - uViewport.x) * uFit.z,
		uFit.y + (aPos.y - uViewport.y) * uFit.w
	);
	vec2 clip = (px / uResolution) * 2.0 - 1.0;
	gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
	vUv = aUv;
}
`;

const FRAGMENT_SHADER_SRC = `
precision mediump float;

uniform sampler2D uTex;
uniform float uAlpha;
uniform float uGlintPos;      // >0..1 diagonal sweep for glasses lens shine
uniform float uGlintStrength; // 0..1
uniform float uShimmer;       // subtle highlight luminance boost for jewel eyes

varying vec2 vUv;

void main() {
	vec4 tex = texture2D(uTex, vUv);
	float a = tex.a * uAlpha;
	if (a < 0.004) discard;

	vec3 rgb = tex.rgb;

	// Jewel eye highlight subtle shimmer boost
	if (uShimmer > 0.001) {
		rgb = min(vec3(1.0), rgb * (1.0 + uShimmer * 0.25));
	}

	// Diagonal anime glasses glint sweep
	if (uGlintStrength > 0.001 && uGlintPos > 0.0 && uGlintPos < 1.15) {
		float diag = vUv.x * 0.72 + vUv.y * 0.55;
		float band = exp(-pow((diag - uGlintPos) * 9.5, 2.0));
		float band2 = exp(-pow((diag - (uGlintPos - 0.14)) * 18.0, 2.0)) * 0.55;
		float glint = (band + band2) * uGlintStrength;
		rgb = min(vec3(1.0), rgb + vec3(1.0, 0.99, 0.94) * glint * tex.a);
	}

	gl_FragColor = vec4(rgb * uAlpha, a);
}
`;

interface GpuLayerResource {
	spec: ResolvedLayerSpec;
	texture: WebGLTexture;
	geom: ArtMeshGeometry;
	posBuf: WebGLBuffer;
	uvBuf: WebGLBuffer;
	idxBuf: WebGLBuffer;
}

function compileShader(gl: WebGLRenderingContext, type: number, src: string): WebGLShader {
	const sh = gl.createShader(type);
	if (!sh) throw new Error("Failed to create WebGL shader");
	gl.shaderSource(sh, src);
	gl.compileShader(sh);
	if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
		const log = gl.getShaderInfoLog(sh) ?? "unknown";
		gl.deleteShader(sh);
		throw new Error(`Shader compile error: ${log}`);
	}
	return sh;
}

/**
 * Hardware-accelerated WebGL 2.5D ArtMesh Live2D Renderer with Stencil Clipping Masks
 * (Live2D Cubism Clipping ID equivalent), premultiplied alpha blending, and custom lens glint shaders.
 */
export class WebGLLive2DRenderer {
	private readonly gl: WebGLRenderingContext;
	private readonly program: WebGLProgram;
	private readonly aPos: number;
	private readonly aUv: number;
	private readonly uViewport: WebGLUniformLocation;
	private readonly uFit: WebGLUniformLocation;
	private readonly uResolution: WebGLUniformLocation;
	private readonly uTex: WebGLUniformLocation;
	private readonly uAlpha: WebGLUniformLocation;
	private readonly uGlintPos: WebGLUniformLocation;
	private readonly uGlintStrength: WebGLUniformLocation;
	private readonly uShimmer: WebGLUniformLocation;

	private layers: GpuLayerResource[] = [];
	private byId = new Map<string, GpuLayerResource>();
	private disposed = false;

	constructor(canvas: HTMLCanvasElement) {
		const gl = canvas.getContext("webgl", {
			alpha: true,
			antialias: true,
			premultipliedAlpha: true,
			stencil: true,
			preserveDrawingBuffer: false,
		});
		if (!gl) {
			throw new Error("WebGL context with stencil buffer unavailable");
		}
		this.gl = gl;

		const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
		const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SRC);
		const prog = gl.createProgram();
		if (!prog) throw new Error("Failed to create WebGL program");
		gl.attachShader(prog, vs);
		gl.attachShader(prog, fs);
		gl.linkProgram(prog);
		gl.deleteShader(vs);
		gl.deleteShader(fs);
		if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
			const log = gl.getProgramInfoLog(prog) ?? "unknown";
			gl.deleteProgram(prog);
			throw new Error(`Program link error: ${log}`);
		}
		this.program = prog;

		this.aPos = gl.getAttribLocation(prog, "aPos");
		this.aUv = gl.getAttribLocation(prog, "aUv");
		this.uViewport = gl.getUniformLocation(prog, "uViewport")!;
		this.uFit = gl.getUniformLocation(prog, "uFit")!;
		this.uResolution = gl.getUniformLocation(prog, "uResolution")!;
		this.uTex = gl.getUniformLocation(prog, "uTex")!;
		this.uAlpha = gl.getUniformLocation(prog, "uAlpha")!;
		this.uGlintPos = gl.getUniformLocation(prog, "uGlintPos")!;
		this.uGlintStrength = gl.getUniformLocation(prog, "uGlintStrength")!;
		this.uShimmer = gl.getUniformLocation(prog, "uShimmer")!;

		gl.enable(gl.BLEND);
		gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
	}

	uploadLayers(items: ReadonlyArray<{ spec: ResolvedLayerSpec; img: HTMLImageElement }>): void {
		this.clearLayers();
		const gl = this.gl;

		for (const { spec, img } of items) {
			const tex = gl.createTexture();
			if (!tex) continue;
			gl.bindTexture(gl.TEXTURE_2D, tex);
			gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 1);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
			gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);

			const geom = createArtMeshGeometry(spec.meshCols, spec.meshRows);
			const posBuf = gl.createBuffer()!;
			const uvBuf = gl.createBuffer()!;
			const idxBuf = gl.createBuffer()!;

			gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf);
			gl.bufferData(gl.ARRAY_BUFFER, geom.uvs, gl.STATIC_DRAW);

			gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
			gl.bufferData(gl.ARRAY_BUFFER, geom.positions, gl.DYNAMIC_DRAW);

			gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf);
			gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, geom.indices, gl.STATIC_DRAW);

			const res: GpuLayerResource = { spec, texture: tex, geom, posBuf, uvBuf, idxBuf };
			this.layers.push(res);
			this.byId.set(spec.id, res);
		}
	}

	private drawResource(
		res: GpuLayerResource,
		alpha: number,
		glintPos: number,
		glintStrength: number,
		shimmer: number,
		uploadPositions = true,
	): void {
		const gl = this.gl;
		gl.bindBuffer(gl.ARRAY_BUFFER, res.posBuf);
		if (uploadPositions) {
			gl.bufferSubData(gl.ARRAY_BUFFER, 0, res.geom.positions);
		}
		gl.enableVertexAttribArray(this.aPos);
		gl.vertexAttribPointer(this.aPos, 2, gl.FLOAT, false, 0, 0);

		gl.bindBuffer(gl.ARRAY_BUFFER, res.uvBuf);
		gl.enableVertexAttribArray(this.aUv);
		gl.vertexAttribPointer(this.aUv, 2, gl.FLOAT, false, 0, 0);

		gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, res.idxBuf);
		gl.activeTexture(gl.TEXTURE0);
		gl.bindTexture(gl.TEXTURE_2D, res.texture);
		gl.uniform1i(this.uTex, 0);
		gl.uniform1f(this.uAlpha, alpha);
		gl.uniform1f(this.uGlintPos, glintPos);
		gl.uniform1f(this.uGlintStrength, glintStrength);
		gl.uniform1f(this.uShimmer, shimmer);

		gl.drawElements(gl.TRIANGLES, res.geom.indexCount, gl.UNSIGNED_SHORT, 0);
	}

	render(
		width: number,
		height: number,
		viewport: CompanionViewport,
		ctx: DeformContext,
		blinkSmileBoost: number,
	): void {
		if (this.disposed || this.layers.length === 0) return;
		const gl = this.gl;

		gl.viewport(0, 0, width, height);
		gl.clearColor(0, 0, 0, 0);
		gl.clearStencil(0);
		gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);

		// Bottom-anchored aspect-preserving fit inside canvas
		const scale = Math.min(width / viewport.w, height / viewport.h);
		const drawW = viewport.w * scale;
		const drawH = viewport.h * scale;
		const offsetX = (width - drawW) * 0.5;
		const offsetY = height - drawH;

		gl.useProgram(this.program);
		gl.uniform4f(this.uViewport, viewport.x, viewport.y, viewport.w, viewport.h);
		gl.uniform4f(this.uFit, offsetX, offsetY, scale, scale);
		gl.uniform2f(this.uResolution, width, height);

		// Deform all active meshes first so clipping mask targets have fresh vertex positions
		const activeOpacities = new Map<string, number>();
		const smileLBase = ctx.rig.opacities.get("Eye_Smile_L") ?? 0;
		const blissLBase = ctx.rig.opacities.get("Eye_Bliss_L") ?? 0;

		for (const res of this.layers) {
			let op = ctx.rig.opacities.get(res.spec.id) ?? 0;
			if (res.spec.role === "eye_smile_l" || res.spec.role === "eye_smile_r") {
				// Use Eye_Smile as curved closed-eye eyelid during organic blinks (unless Eye_Bliss is already showing)
				op = Math.max(op, blinkSmileBoost * Math.max(0, 1 - smileLBase - blissLBase));
			}
			activeOpacities.set(res.spec.id, op);
			if (op > 0.005 || res.spec.id === "Face_Base" || res.spec.id === "Eye_White_L" || res.spec.id === "Eye_White_R") {
				deformLayerMesh(res.spec, res.geom, ctx);
			}
		}

		// Paint in strict Z-order with GPU stencil clipping for iris/highlight/blush
		for (const res of this.layers) {
			const op = activeOpacities.get(res.spec.id) ?? 0;
			if (op <= 0.005) continue;

			const clipTargetId =
				res.spec.clipTo ??
				(res.spec.role === "eye_iris_l" || res.spec.role === "eye_highlight_l"
					? "Eye_White_L"
					: res.spec.role === "eye_iris_r" || res.spec.role === "eye_highlight_r"
						? "Eye_White_R"
						: res.spec.role === "blush"
							? "Face_Base"
							: undefined);

			const clipRes = clipTargetId ? this.byId.get(clipTargetId) : undefined;
			const isGlintTarget = res.spec.role === "glasses_lens" && ctx.rig.glassesGlint > 0;
			const isHighlight = res.spec.role === "eye_highlight_l" || res.spec.role === "eye_highlight_r";
			const shimmer = isHighlight ? ctx.rig.highlightShimmer : 0;

			if (clipRes) {
				// Write mask into stencil buffer (alpha-tested via fragment discard)
				gl.enable(gl.STENCIL_TEST);
				gl.clearStencil(0);
				gl.clear(gl.STENCIL_BUFFER_BIT);
				gl.colorMask(false, false, false, false);
				gl.stencilFunc(gl.ALWAYS, 1, 0xff);
				gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
				this.drawResource(clipRes, 1.0, 0, 0, 0, true);

				// Render clipped child strictly where stencil == 1
				gl.colorMask(true, true, true, true);
				gl.stencilFunc(gl.EQUAL, 1, 0xff);
				gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
				this.drawResource(res, op, 0, 0, shimmer, true);
				gl.disable(gl.STENCIL_TEST);
			} else {
				this.drawResource(
					res,
					op,
					isGlintTarget ? ctx.rig.glassesGlint : 0,
					isGlintTarget ? 0.95 : 0,
					shimmer,
					true,
				);
			}
		}
	}

	clearLayers(): void {
		const gl = this.gl;
		for (const res of this.layers) {
			gl.deleteTexture(res.texture);
			gl.deleteBuffer(res.posBuf);
			gl.deleteBuffer(res.uvBuf);
			gl.deleteBuffer(res.idxBuf);
		}
		this.layers = [];
		this.byId.clear();
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.clearLayers();
		this.gl.deleteProgram(this.program);
	}
}
