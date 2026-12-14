"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ASCII_CELL, ASCII_RAMP, asciiFrameDue, asciiGrid, bayer4Glsl } from "@/src/core";

const MAX_DPR = 2;
const STATIC_TIME = 7;
/** Share of --foreground mixed into --background at the brightest glyph. */
const GLYPH_STRENGTH = 0.13;

const VERT = `#version 300 es
in vec2 a_pos;
void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }`;

const FRAG = `#version 300 es
precision highp float;
uniform vec2 u_res;
uniform vec2 u_cell;
uniform vec2 u_grid;
uniform float u_time;
uniform float u_strength;
uniform float u_useVideo;
uniform vec3 u_fg;
uniform vec3 u_bg;
uniform sampler2D u_atlas;
uniform sampler2D u_src;
out vec4 outColor;

const float LEN = ${ASCII_RAMP.length}.0;
const float BAYER[16] = ${bayer4Glsl()};

float hash(vec2 p) {
	p = fract(p * vec2(123.34, 456.21));
	p += dot(p, p + 45.32);
	return fract(p.x * p.y);
}

float vnoise(vec2 p) {
	vec2 i = floor(p);
	vec2 f = fract(p);
	f = f * f * (3.0 - 2.0 * f);
	return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}

float fbm(vec2 p) {
	float v = 0.0;
	float a = 0.5;
	for (int i = 0; i < 4; i++) {
		v += a * vnoise(p);
		p = p * 2.03 + 11.7;
		a *= 0.5;
	}
	return v;
}

// Slow flowing field, a rare horizontal glitch with row tears, one drifting
// scanline and sparse packets travelling along their rows.
float feed(vec2 cell, vec2 uv) {
	float t = u_time;
	float aspect = u_grid.x * u_cell.x / (u_grid.y * u_cell.y);
	float epoch = floor(t / 6.0);
	float phase = fract(t / 6.0);
	float glitch = step(phase, 0.05) * step(0.35, hash(vec2(epoch, 1.0)));
	float bandY = hash(vec2(epoch, 2.0));
	float inBand = glitch * step(abs(uv.y - bandY), 0.08);
	float tear = (hash(vec2(cell.y, epoch)) - 0.5) * 0.35 * inBand;
	vec2 q = vec2((uv.x + tear) * aspect, uv.y) * 2.6;
	vec2 warp = vec2(fbm(q + vec2(t * 0.03, 0.0)), fbm(q + vec2(5.2, t * 0.025)));
	float l = fbm(q + warp * 1.6 + vec2(t * 0.02, -t * 0.015));
	l = smoothstep(0.25, 0.8, l) * 0.55;
	l += 0.18 * exp(-pow((uv.y - fract(t * 0.045)) * 22.0, 2.0));
	l += inBand * 0.25;
	float rowSeed = hash(vec2(cell.y, 9.0));
	if (rowSeed > 0.93) {
		float speed = 0.04 + 0.08 * hash(vec2(cell.y, 3.0));
		float head = fract(t * speed + rowSeed * 7.0) * (u_grid.x + 12.0) - 6.0;
		float d = head - cell.x;
		l += step(0.0, d) * exp(-d * 0.45) * 0.6 * step(d, 10.0);
	}
	return clamp(l, 0.0, 1.0);
}

void main() {
	vec2 frag = vec2(gl_FragCoord.x, u_res.y - gl_FragCoord.y);
	vec2 cell = floor(frag / u_cell);
	vec2 local = frag / u_cell - cell;
	vec2 uv = (cell + 0.5) / u_grid;
	float l;
	if (u_useVideo > 0.5) {
		vec3 c = texture(u_src, uv).rgb;
		l = dot(c, vec3(0.2126, 0.7152, 0.0722));
	} else {
		l = feed(cell, uv);
	}
	float scaled = clamp(l, 0.0, 1.0) * (LEN - 1.0);
	float base = floor(scaled);
	int bi = int(mod(cell.y, 4.0)) * 4 + int(mod(cell.x, 4.0));
	float thr = (BAYER[bi] + 0.5) / 16.0;
	float idx = clamp(base + (scaled - base > thr ? 1.0 : 0.0), 0.0, LEN - 1.0);
	float ax = (idx + clamp(local.x, 0.02, 0.98)) / LEN;
	float cover = texture(u_atlas, vec2(ax, local.y)).a;
	outColor = vec4(mix(u_bg, u_fg, cover * u_strength), 1.0);
}`;

type Rgb = readonly [number, number, number];

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
	const shader = gl.createShader(type);
	if (!shader) return null;
	gl.shaderSource(shader, src);
	gl.compileShader(shader);
	if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader;
	gl.deleteShader(shader);
	return null;
}

/** Resolve any CSS color (rgb, hex, color-mix, oklch) to 0..1 channels through a 1px canvas. */
function resolveColor(probe: CanvasRenderingContext2D, varName: string): Rgb {
	const el = document.documentElement;
	probe.clearRect(0, 0, 1, 1);
	probe.fillStyle = "#000";
	probe.fillStyle = getComputedStyle(el).getPropertyValue(varName).trim() || "#000";
	probe.fillRect(0, 0, 1, 1);
	const d = probe.getImageData(0, 0, 1, 1).data;
	return [(d[0] ?? 0) / 255, (d[1] ?? 0) / 255, (d[2] ?? 0) / 255];
}

function drawAtlas(cellW: number, cellH: number): HTMLCanvasElement {
	const atlas = document.createElement("canvas");
	atlas.width = cellW * ASCII_RAMP.length;
	atlas.height = cellH;
	const ctx = atlas.getContext("2d");
	if (ctx) {
		ctx.fillStyle = "#fff";
		ctx.font = `${Math.round(cellH * 0.93)}px ${getComputedStyle(document.body).fontFamily}`;
		ctx.textAlign = "center";
		ctx.textBaseline = "middle";
		[...ASCII_RAMP].forEach((ch, i) => {
			if (ch !== " ") ctx.fillText(ch, i * cellW + cellW / 2, cellH / 2 + cellH * 0.04);
		});
	}
	return atlas;
}

/**
 * A moving source drawn as ASCII glyphs, glimpsed under the interface. One
 * WebGL2 quad: each cell samples the source's luminance, picks a ramp glyph
 * with the same 4x4 Bayer dithering as src/core/ascii.ts and draws it from a
 * runtime atlas of the app mono font, in --foreground mixed toward --background.
 * Without a `source` video, a procedural feed is computed in the shader.
 */
function AsciiCanvas({ source, onUnsupported }: { source?: HTMLVideoElement; onUnsupported: () => void }) {
	const ref = useRef<HTMLCanvasElement>(null);

	useEffect(() => {
		const canvas = ref.current;
		if (!canvas) return;
		const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, powerPreference: "low-power" });
		const vs = gl && compile(gl, gl.VERTEX_SHADER, VERT);
		const fs = gl && compile(gl, gl.FRAGMENT_SHADER, FRAG);
		const program = gl && vs && fs ? gl.createProgram() : null;
		if (!gl || !vs || !fs || !program) {
			onUnsupported();
			return;
		}
		gl.attachShader(program, vs);
		gl.attachShader(program, fs);
		gl.linkProgram(program);
		if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
			onUnsupported();
			return;
		}
		gl.useProgram(program);
		const buffer = gl.createBuffer();
		gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
		gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
		const pos = gl.getAttribLocation(program, "a_pos");
		gl.enableVertexAttribArray(pos);
		gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);
		const u = (name: string) => gl.getUniformLocation(program, name);
		const probe = document.createElement("canvas");
		probe.width = probe.height = 1;
		const probeCtx = probe.getContext("2d", { willReadFrequently: true });
		const atlasTex = gl.createTexture();
		const srcTex = gl.createTexture();
		for (const [unit, tex] of [[0, atlasTex], [1, srcTex]] as const) {
			gl.activeTexture(gl.TEXTURE0 + unit);
			gl.bindTexture(gl.TEXTURE_2D, tex);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
		}
		gl.uniform1i(u("u_atlas"), 0);
		gl.uniform1i(u("u_src"), 1);
		gl.uniform1f(u("u_strength"), GLYPH_STRENGTH);
		gl.uniform1f(u("u_useVideo"), source ? 1 : 0);

		const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
		const root = document.documentElement;
		const start = performance.now();
		let last = -Infinity;
		let raf = 0;
		let vfc = 0;
		let disposed = false;

		const cellPx = () => {
			const dpr = Math.min(MAX_DPR, window.devicePixelRatio || 1);
			return { dpr, w: Math.round(ASCII_CELL.w * dpr), h: Math.round(ASCII_CELL.h * dpr) };
		};

		const applyTheme = () => {
			if (!probeCtx) return;
			const { w, h } = cellPx();
			gl.activeTexture(gl.TEXTURE0);
			gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, drawAtlas(w, h));
			gl.uniform3fv(u("u_fg"), resolveColor(probeCtx, "--foreground"));
			gl.uniform3fv(u("u_bg"), resolveColor(probeCtx, "--background"));
		};

		const resize = () => {
			const { dpr, w, h } = cellPx();
			const width = Math.max(1, Math.round(window.innerWidth * dpr));
			const height = Math.max(1, Math.round(window.innerHeight * dpr));
			if (canvas.width !== width || canvas.height !== height) {
				canvas.width = width;
				canvas.height = height;
			}
			gl.viewport(0, 0, width, height);
			const grid = asciiGrid(width, height, w, h);
			gl.uniform2f(u("u_res"), width, height);
			gl.uniform2f(u("u_cell"), w, h);
			gl.uniform2f(u("u_grid"), width / w, grid.rows + (height % h) / h);
		};

		const draw = (now: number) => {
			gl.uniform1f(u("u_time"), reduced.matches ? STATIC_TIME : (now - start) / 1000);
			if (source && source.readyState >= 2) {
				gl.activeTexture(gl.TEXTURE1);
				gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
			}
			gl.drawArrays(gl.TRIANGLES, 0, 3);
		};

		const cancel = () => {
			cancelAnimationFrame(raf);
			source?.cancelVideoFrameCallback?.(vfc);
		};

		const tick = (now: number) => {
			if (disposed || document.hidden || reduced.matches) return;
			schedule();
			if (!asciiFrameDue(now, last)) return;
			last = now;
			draw(now);
		};

		const schedule = () => {
			if (source?.requestVideoFrameCallback) vfc = source.requestVideoFrameCallback(() => tick(performance.now()));
			else raf = requestAnimationFrame(tick);
		};

		const restart = () => {
			cancel();
			if (reduced.matches) draw(performance.now());
			else if (!document.hidden) schedule();
		};

		const refresh = () => {
			applyTheme();
			resize();
			restart();
		};

		applyTheme();
		resize();
		restart();

		const resizeObserver = new ResizeObserver(() => {
			resize();
			if (reduced.matches) draw(performance.now());
		});
		resizeObserver.observe(canvas);
		const themeObserver = new MutationObserver(() => {
			applyTheme();
			if (reduced.matches) draw(performance.now());
		});
		themeObserver.observe(root, { attributes: true, attributeFilter: ["style", "class", "data-style"] });
		document.addEventListener("visibilitychange", restart);
		reduced.addEventListener("change", refresh);
		document.fonts?.ready.then(() => {
			if (!disposed) applyTheme();
		});

		return () => {
			disposed = true;
			cancel();
			resizeObserver.disconnect();
			themeObserver.disconnect();
			document.removeEventListener("visibilitychange", restart);
			reduced.removeEventListener("change", refresh);
			gl.deleteTexture(atlasTex);
			gl.deleteTexture(srcTex);
			gl.deleteBuffer(buffer);
			gl.deleteProgram(program);
			gl.deleteShader(vs);
			gl.deleteShader(fs);
		};
	}, [source, onUnsupported]);

	return <canvas ref={ref} aria-hidden="true" data-testid="ascii-video" className="pointer-events-none fixed inset-0 -z-10 size-full" />;
}

/** Mounts only while the brutalist style is active; the canvas paints --background itself. */
export default function AsciiVideo({ source }: { source?: HTMLVideoElement }) {
	const [brutalist, setBrutalist] = useState(false);
	const [unsupported, setUnsupported] = useState(false);

	useEffect(() => {
		const root = document.documentElement;
		const sync = () => setBrutalist(root.dataset.style === "brutalist");
		sync();
		const observer = new MutationObserver(sync);
		observer.observe(root, { attributes: true, attributeFilter: ["data-style"] });
		return () => observer.disconnect();
	}, []);

	const giveUp = useCallback(() => setUnsupported(true), []);
	if (!brutalist || unsupported) return null;
	return <AsciiCanvas source={source} onUnsupported={giveUp} />;
}
