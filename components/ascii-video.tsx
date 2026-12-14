"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
	ASCII_CELL, ASCII_RAMP, ASCII_RIPPLE_LIFE, ASCII_RIPPLES, ASCII_TRAIL_LIFE, ASCII_TRAIL_POINTS,
	asciiEnergy, asciiFrameDue, bayer4Glsl, bumpEnergy, createAsciiInput, packMarks, pushRipple, pushTrail,
} from "@/src/core";

const MAX_DPR = 2;
const STATIC_TIME = 7;
/** Share of --foreground mixed into --background at the brightest glyph. */
const GLYPH_STRENGTH = 0.13;
/** Extra strength the pointer and clicks can add on top, as a multiple of GLYPH_STRENGTH. */
const TOUCH_BOOST = 1.1;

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
uniform float u_boost;
uniform float u_energy;
uniform vec4 u_trail[${ASCII_TRAIL_POINTS}];
uniform vec4 u_ripple[${ASCII_RIPPLES}];
uniform vec3 u_fg;
uniform vec3 u_bg;
uniform sampler2D u_atlas;
out vec4 outColor;

const float LEN = ${ASCII_RAMP.length}.0;
const float BAYER[16] = ${bayer4Glsl()};
const float TRAIL_LIFE = ${(ASCII_TRAIL_LIFE / 1000).toFixed(3)};
const float RIPPLE_LIFE = ${(ASCII_RIPPLE_LIFE / 1000).toFixed(3)};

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
	// Typing energy: short, frequent bands whose odds and height grow with it.
	float slice = floor(t * 8.0);
	float typed = step(hash(vec2(slice, 4.0)), u_energy * 0.85) * step(abs(uv.y - hash(vec2(slice, 5.0))), 0.02 + 0.06 * u_energy);
	inBand = max(inBand, typed);
	float tear = (hash(vec2(cell.y, epoch + slice * typed)) - 0.5) * (0.35 + 0.3 * u_energy) * inBand;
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

// Pointer trail glow and click rings, 0..1, around a cell center in device px.
float touch(vec2 p) {
	float b = 0.0;
	float r = u_cell.y * 2.5;
	for (int i = 0; i < ${ASCII_TRAIL_POINTS}; i++) {
		vec4 m = u_trail[i];
		if (m.w < 0.5) continue;
		float fade = 1.0 - m.z / TRAIL_LIFE;
		vec2 d = p - m.xy;
		b = max(b, fade * fade * exp(-dot(d, d) / (r * r)));
	}
	for (int i = 0; i < ${ASCII_RIPPLES}; i++) {
		vec4 m = u_ripple[i];
		if (m.w < 0.5) continue;
		float ring = (length(p - m.xy) - m.z * u_cell.y * 40.0) / (u_cell.y * 1.2);
		b = max(b, (1.0 - m.z / RIPPLE_LIFE) * exp(-ring * ring));
	}
	return b;
}

void main() {
	vec2 frag = vec2(gl_FragCoord.x, u_res.y - gl_FragCoord.y);
	vec2 cell = floor(frag / u_cell);
	vec2 local = frag / u_cell - cell;
	vec2 uv = (cell + 0.5) / u_grid;
	float lit = touch((cell + 0.5) * u_cell);
	float scaled = clamp(feed(cell, uv) + lit * 0.7, 0.0, 1.0) * (LEN - 1.0);
	float base = floor(scaled);
	int bi = int(mod(cell.y, 4.0)) * 4 + int(mod(cell.x, 4.0));
	float thr = (BAYER[bi] + 0.5) / 16.0;
	float idx = clamp(base + (scaled - base > thr ? 1.0 : 0.0), 0.0, LEN - 1.0);
	float ax = (idx + clamp(local.x, 0.02, 0.98)) / LEN;
	float cover = texture(u_atlas, vec2(ax, local.y)).a;
	outColor = vec4(mix(u_bg, u_fg, cover * u_strength * (1.0 + lit * u_boost)), 1.0);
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
function resolveColor(probe: CanvasRenderingContext2D, css: string): Rgb {
	probe.clearRect(0, 0, 1, 1);
	probe.fillStyle = "#000";
	probe.fillStyle = css || "#000";
	probe.fillRect(0, 0, 1, 1);
	const d = probe.getImageData(0, 0, 1, 1).data;
	return [(d[0] ?? 0) / 255, (d[1] ?? 0) / 255, (d[2] ?? 0) / 255];
}

const atlasFont = (cellH: number) => `${Math.round(cellH * 0.93)}px ${getComputedStyle(document.body).fontFamily}`;

function drawAtlas(cellW: number, cellH: number, font: string): HTMLCanvasElement {
	const atlas = document.createElement("canvas");
	atlas.width = cellW * ASCII_RAMP.length;
	atlas.height = cellH;
	const ctx = atlas.getContext("2d");
	if (ctx) {
		ctx.fillStyle = "#fff";
		ctx.font = font;
		ctx.textAlign = "center";
		ctx.textBaseline = "middle";
		[...ASCII_RAMP].forEach((ch, i) => {
			if (ch !== " ") ctx.fillText(ch, i * cellW + cellW / 2, cellH / 2 + cellH * 0.04);
		});
	}
	return atlas;
}

function AsciiCanvas({ onUnsupported, onRestored }: { onUnsupported: () => void; onRestored: () => void }) {
	const ref = useRef<HTMLCanvasElement>(null);

	useEffect(() => {
		const canvas = ref.current;
		if (!canvas) return;
		const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, powerPreference: "low-power" });
		if (!gl) {
			onUnsupported();
			return;
		}
		const vs = compile(gl, gl.VERTEX_SHADER, VERT);
		const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
		const program = vs && fs ? gl.createProgram() : null;
		const buffer = gl.createBuffer();
		const atlasTex = gl.createTexture();
		const release = () => {
			gl.deleteTexture(atlasTex);
			gl.deleteBuffer(buffer);
			gl.deleteProgram(program);
			gl.deleteShader(vs);
			gl.deleteShader(fs);
		};
		if (program && vs && fs) {
			gl.attachShader(program, vs);
			gl.attachShader(program, fs);
			gl.linkProgram(program);
		}
		if (!program || !gl.getProgramParameter(program, gl.LINK_STATUS)) {
			release();
			onUnsupported();
			return;
		}
		gl.useProgram(program);
		gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
		gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
		const pos = gl.getAttribLocation(program, "a_pos");
		gl.enableVertexAttribArray(pos);
		gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);
		const u = (name: string) => gl.getUniformLocation(program, name);
		const probe = document.createElement("canvas");
		probe.width = probe.height = 1;
		const probeCtx = probe.getContext("2d", { willReadFrequently: true });
		gl.bindTexture(gl.TEXTURE_2D, atlasTex);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
		gl.uniform1i(u("u_atlas"), 0);
		gl.uniform1f(u("u_strength"), GLYPH_STRENGTH);
		gl.uniform1f(u("u_boost"), TOUCH_BOOST);
		const uTrail = u("u_trail[0]");
		const uRipple = u("u_ripple[0]");
		const uEnergy = u("u_energy");
		const trailBuf = new Float32Array(ASCII_TRAIL_POINTS * 4);
		const rippleBuf = new Float32Array(ASCII_RIPPLES * 4);
		const input = createAsciiInput();

		const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
		const root = document.documentElement;
		const start = performance.now();
		let last = -Infinity;
		let raf = 0;
		let disposed = false;
		let lost = false;
		let ready = false;
		let themeKey = "";
		let dprQuery: MediaQueryList | undefined;

		const cellPx = () => {
			const dpr = Math.min(MAX_DPR, window.devicePixelRatio || 1);
			return { dpr, w: Math.round(ASCII_CELL.w * dpr), h: Math.round(ASCII_CELL.h * dpr) };
		};

		const draw = (now: number) => {
			if (!ready || lost) return;
			gl.uniform1f(u("u_time"), reduced.matches ? STATIC_TIME : (now - start) / 1000);
			const live = !reduced.matches;
			const { dpr } = cellPx();
			gl.uniform4fv(uTrail, live ? packMarks(input.trail, ASCII_TRAIL_POINTS, ASCII_TRAIL_LIFE, now, dpr, trailBuf) : trailBuf.fill(0));
			gl.uniform4fv(uRipple, live ? packMarks(input.ripples, ASCII_RIPPLES, ASCII_RIPPLE_LIFE, now, dpr, rippleBuf) : rippleBuf.fill(0));
			gl.uniform1f(uEnergy, live ? asciiEnergy(input, now) : 0);
			gl.drawArrays(gl.TRIANGLES, 0, 3);
			canvas.style.visibility = "visible";
		};

		/** Rebuilds the atlas and colors only when fg, bg, font or dpr changed; returns whether it did. */
		const applyTheme = () => {
			if (!probeCtx || lost || !ready) return false;
			const style = getComputedStyle(root);
			const fg = style.getPropertyValue("--foreground").trim();
			const bg = style.getPropertyValue("--background").trim();
			const { dpr, w, h } = cellPx();
			const font = atlasFont(h);
			const key = [fg, bg, font, dpr].join("|");
			if (key === themeKey) return false;
			themeKey = key;
			gl.activeTexture(gl.TEXTURE0);
			gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, drawAtlas(w, h, font));
			gl.uniform3fv(u("u_fg"), resolveColor(probeCtx, fg));
			gl.uniform3fv(u("u_bg"), resolveColor(probeCtx, bg));
			return true;
		};

		const resize = () => {
			if (lost) return;
			const { dpr, w, h } = cellPx();
			const width = Math.max(1, Math.round(window.innerWidth * dpr));
			const height = Math.max(1, Math.round(window.innerHeight * dpr));
			const changed = canvas.width !== width || canvas.height !== height;
			if (changed) {
				canvas.width = width;
				canvas.height = height;
			}
			gl.viewport(0, 0, width, height);
			gl.uniform2f(u("u_res"), width, height);
			gl.uniform2f(u("u_cell"), w, h);
			gl.uniform2f(u("u_grid"), width / w, height / h);
			if (changed) {
				last = performance.now();
				draw(last);
			}
		};

		const tick = (now: number) => {
			if (disposed || lost || document.hidden || reduced.matches) return;
			raf = requestAnimationFrame(tick);
			if (!asciiFrameDue(now, last)) return;
			last = now;
			draw(now);
		};

		const restart = () => {
			cancelAnimationFrame(raf);
			if (lost) return;
			if (reduced.matches) draw(performance.now());
			else if (!document.hidden) raf = requestAnimationFrame(tick);
		};

		const refresh = () => {
			applyTheme();
			resize();
			restart();
		};

		const watchDpr = () => {
			dprQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
			dprQuery.addEventListener("change", onDprChange, { once: true });
		};
		const onDprChange = () => {
			watchDpr();
			refresh();
		};

		const onLost = (event: Event) => {
			event.preventDefault();
			lost = true;
			cancelAnimationFrame(raf);
		};

		const onPointerMove = (event: PointerEvent) => pushTrail(input, event.clientX, event.clientY, performance.now());
		const onPointerDown = (event: PointerEvent) => pushRipple(input, event.clientX, event.clientY, performance.now());
		const onKeyDown = (event: KeyboardEvent) => {
			const target = event.target;
			if (target instanceof HTMLElement && (target.isContentEditable || target.matches("input, textarea"))) bumpEnergy(input, performance.now());
		};

		const resizeObserver = new ResizeObserver(() => {
			resize();
			if (reduced.matches) draw(performance.now());
		});
		const themeObserver = new MutationObserver(() => {
			if (applyTheme() && reduced.matches) draw(performance.now());
		});

		const font = atlasFont(cellPx().h);
		Promise.resolve()
			.then(() => document.fonts.load(font))
			.catch(() => undefined)
			.then(() => {
				if (disposed) return;
				ready = true;
				refresh();
			});

		resizeObserver.observe(canvas);
		themeObserver.observe(root, { attributes: true, attributeFilter: ["style", "class", "data-style"] });
		document.addEventListener("visibilitychange", restart);
		window.addEventListener("pointermove", onPointerMove, { passive: true });
		window.addEventListener("pointerdown", onPointerDown, { passive: true });
		window.addEventListener("keydown", onKeyDown, { passive: true });
		reduced.addEventListener("change", refresh);
		canvas.addEventListener("webglcontextlost", onLost);
		canvas.addEventListener("webglcontextrestored", onRestored);
		watchDpr();

		return () => {
			disposed = true;
			cancelAnimationFrame(raf);
			resizeObserver.disconnect();
			themeObserver.disconnect();
			document.removeEventListener("visibilitychange", restart);
			window.removeEventListener("pointermove", onPointerMove);
			window.removeEventListener("pointerdown", onPointerDown);
			window.removeEventListener("keydown", onKeyDown);
			reduced.removeEventListener("change", refresh);
			canvas.removeEventListener("webglcontextlost", onLost);
			canvas.removeEventListener("webglcontextrestored", onRestored);
			dprQuery?.removeEventListener("change", onDprChange);
			release();
		};
	}, [onUnsupported, onRestored]);

	return <canvas ref={ref} aria-hidden="true" data-testid="ascii-video" className="pointer-events-none invisible fixed inset-0 -z-10 size-full" />;
}

/** Mounts only while the brutalist style is active; the canvas paints --background itself. */
export default function AsciiVideo() {
	const [brutalist, setBrutalist] = useState(false);
	const [unsupported, setUnsupported] = useState(false);
	const [generation, setGeneration] = useState(0);

	useEffect(() => {
		const root = document.documentElement;
		const sync = () => setBrutalist(root.dataset.style === "brutalist");
		sync();
		const observer = new MutationObserver(sync);
		observer.observe(root, { attributes: true, attributeFilter: ["data-style"] });
		return () => observer.disconnect();
	}, []);

	const giveUp = useCallback(() => setUnsupported(true), []);
	const rebuild = useCallback(() => setGeneration((g) => g + 1), []);
	if (!brutalist || unsupported) return null;
	return <AsciiCanvas key={generation} onUnsupported={giveUp} onRestored={rebuild} />;
}
