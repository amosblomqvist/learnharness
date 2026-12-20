import { useEffect, useReducer, useRef, useState, type RefObject } from "react";
import { createStage, storyPaletteVars, type RGB, type StoryPalette, type StoryStage } from "@/lib/story-stage";
import type { StoryFeed } from "@/lib/story-feed";

export const SPEEDS = [1, 1.25, 1.5, 2];

/** The picture's colours, read from the app's theme. The accent is the story's own yellow, the same in both themes. */
const THEME = {
	paper: "--background",
	ink: "--foreground",
	muted: "--muted-foreground",
	accent: "--lh-story-accent",
	error: "--lh-error",
} as const;

function toRgb(from: Element, name: string): RGB {
	const probe = document.createElement("span");
	probe.style.color = `var(${name})`;
	from.append(probe);
	const colour = getComputedStyle(probe).color;
	probe.remove();
	// Any notation the theme uses ends up as pixels.
	const canvas = document.createElement("canvas");
	canvas.width = canvas.height = 1;
	const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
	ctx.fillStyle = colour;
	ctx.fillRect(0, 0, 1, 1);
	const [r = 0, g = 0, b = 0] = ctx.getImageData(0, 0, 1, 1).data;
	return [r, g, b];
}
export const readPalette = (from: Element): StoryPalette =>
	Object.fromEntries(Object.entries(THEME).map(([k, v]) => [k, toRgb(from, v)])) as unknown as StoryPalette;

export type PlayStatus = "waiting" | "playing" | "paused" | "over";
export interface PlayApi {
	toggle(): void;
	pause(): void;
	go(i: number): void;
	next(): void;
	prev(): void;
	setSpeed(v: number): void;
}
interface Live {
	stage?: StoryStage;
	audio?: HTMLAudioElement;
	api?: PlayApi;
	/** Takes in the scenes that arrived. */
	take?: () => void;
	lengths: number[];
	added: number;
	now: number;
	local: number;
	speed: number;
	status: PlayStatus;
	done: boolean;
	auto: boolean;
	dirty: boolean;
	shown: string;
}
const audioUrl = (id: string, i: number) => `/api/stories/${encodeURIComponent(id)}/audio/${i}`;

/** Plays a story as its scenes arrive. The picture and the time bar are drawn straight to the page every frame;
 *  React only hears about what the learner sees change: the scene, the caption, play or pause. */
export function useStoryPlayback(
	id: string,
	feed: StoryFeed,
	opts: {
		host: RefObject<SVGGElement | null>;
		/** Start by itself when the first scene is there. */
		auto: boolean;
		onScene(i: number): void;
		onOver(): void;
		/** Called once, with the means to pause from outside. */
		control: RefObject<{ pause(): void } | undefined>;
	},
) {
	const [, bump] = useReducer((n: number) => n + 1, 0);
	const [status, setStatus] = useState<PlayStatus>("waiting");
	const [speed, setSpeedState] = useState(1);
	const [scene, setScene] = useState(0);
	const [refused, setRefused] = useState(false);
	const [caption, setCaption] = useState<{ key: string; line: { text: string; state: string }[] }>();
	const think = useRef<HTMLElement | null>(null);
	const segments = useRef<(HTMLElement | null)[]>([]);
	const palette = useRef<StoryPalette | undefined>(undefined);
	const [vars, setVars] = useState<Record<string, string>>({});
	const live = useRef<Live>({
		lengths: [],
		added: 0,
		now: 0,
		local: 0,
		speed: 1,
		status: "waiting",
		done: false,
		auto: opts.auto,
		dirty: true,
		shown: "",
	});
	const [api, setApi] = useState<PlayApi>();
	const callbacks = useRef(opts);
	callbacks.current = opts;
	const feedRef = useRef(feed);
	feedRef.current = feed;

	useEffect(() => {
		const me = live.current;
		const cam = opts.host.current!;
		const cache = new Map<string, Element | null>();
		const el = (name: string) => {
			let found = cache.get(name);
			if (!found) cache.set(name, (found = cam.querySelector(`[id="${name}"]`)));
			return found as SVGElement | null;
		};
		const stage = createStage({ insert: (into, html) => (into === "cam" ? cam : el(into))?.insertAdjacentHTML("beforeend", html), el });
		const audio = new Audio();
		audio.preload = "auto";
		Object.assign(me, {
			stage,
			audio,
			lengths: [],
			added: 0,
			now: 0,
			local: 0,
			speed: 1,
			status: "waiting",
			done: false,
			auto: opts.auto,
			dirty: true,
			shown: "",
		} satisfies Partial<Live>);
		const setStatusNow = (s: PlayStatus) => {
			me.status = s;
			setStatus(s);
		};
		const theme = () => {
			palette.current = readPalette(document.documentElement);
			setVars(storyPaletteVars(palette.current));
			me.dirty = true;
		};
		theme();
		const watch = new MutationObserver(theme);
		watch.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
		const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");

		const start = async () => {
			setStatusNow("playing");
			setRefused(false);
			audio.defaultPlaybackRate = audio.playbackRate = me.speed;
			try {
				await audio.play();
			} catch (e) {
				// The browser wants a click first: the Play button is there.
				if ((e as Error).name === "NotAllowedError") {
					setStatusNow("paused");
					setRefused(true);
				}
			}
		};
		const go = (i: number, play: boolean) => {
			me.now = i;
			me.local = 0;
			audio.src = audioUrl(id, i);
			me.dirty = true;
			setScene(i);
			callbacks.current.onScene(i);
			if (play) void start();
			else if (me.status === "playing" || me.status === "waiting" || me.status === "over") (audio.pause(), setStatusNow("paused"));
		};
		const next = () => {
			if (me.now + 1 < stage.scenes.length) return go(me.now + 1, true);
			if (!me.done) return setStatusNow("waiting"); // the next scene is still being made
			audio.pause();
			setStatusNow("over");
			callbacks.current.onOver();
		};

		const api: PlayApi = {
			toggle() {
				if (!stage.scenes.length) return;
				if (me.status === "over") return go(0, true);
				if (me.status === "playing") return api.pause();
				if (me.status === "waiting") return setStatusNow("paused"); // stop waiting for the next scene
				void start();
			},
			pause() {
				if (me.status !== "playing") return;
				audio.pause();
				setStatusNow("paused");
			},
			go: (i: number) => go(i, me.status === "playing" || me.status === "waiting"),
			next: () => me.now + 1 < stage.scenes.length && go(me.now + 1, me.status === "playing"),
			prev: () => stage.scenes.length > 0 && go(me.local > 1.5 ? me.now : Math.max(0, me.now - 1), me.status === "playing"),
			setSpeed(v: number) {
				me.speed = v;
				audio.defaultPlaybackRate = audio.playbackRate = v;
				setSpeedState(v);
			},
		};
		setApi(api);
		callbacks.current.control.current = { pause: api.pause };

		// Scenes that arrived since the last look.
		me.take = () => {
			const f = feedRef.current;
			me.done = f.done;
			while (me.added < f.scenes.length) {
				const item = f.scenes[me.added++]!;
				const i = stage.add(item);
				me.dirty = true; // what was drawn needs its state
				me.lengths[i] = item.length;
				if (i === 0) {
					me.dirty = true;
					setScene(0);
					// Scene 0 is shown at once, and plays when the story starts by itself.
					go(0, me.auto);
					me.auto = false;
				} else if (me.status === "waiting") go(i, true);
			}
			if (me.status === "waiting" && me.done && stage.scenes.length && me.now + 1 >= stage.scenes.length) next();
			bump();
		};

		let last = performance.now(),
			frame = 0;
		const tick = (ts: number) => {
			frame = requestAnimationFrame(tick);
			const dt = Math.min(0.25, (ts - last) / 1000);
			last = ts;
			if (stage.scenes.length && me.status === "playing") {
				const length = me.lengths[me.now] ?? 0;
				if (audio.ended || audio.error) me.local += dt * me.speed;
				else if (!audio.paused) me.local = audio.currentTime;
				if (me.local >= length) next();
				me.dirty = true;
			}
			if (me.dirty && stage.scenes.length && palette.current) {
				me.dirty = false;
				const t = (stage.scenes[me.now]?.start ?? 0) + Math.min(me.local, me.lengths[me.now] ?? 0);
				stage.render(t, palette.current, reduced.matches);
				const c = stage.caption(t);
				const key = c ? `${c.index}:${c.states.join(",")}` : "";
				if (key !== me.shown) {
					me.shown = key;
					setCaption(c && { key, line: c.line.map((w, k) => ({ text: w.text, state: c.states[k]! })) });
				}
				if (think.current) think.current.style.transform = `scaleX(${stage.think(t)})`;
				segments.current.forEach((b, k) => {
					const from = stage.scenes[k]!.start,
						to = stage.scenes[k + 1]?.start ?? stage.duration;
					if (b) b.style.transform = `scaleX(${Math.min(1, Math.max(0, (t - from) / (to - from)))})`;
				});
			}
		};
		frame = requestAnimationFrame(tick);
		me.take();
		return () => {
			cancelAnimationFrame(frame);
			watch.disconnect();
			audio.pause();
			audio.removeAttribute("src");
			audio.load();
			cam.replaceChildren();
			if (callbacks.current.control.current?.pause === api.pause) callbacks.current.control.current = undefined;
		};
	}, [id]);

	useEffect(() => {
		live.current.take?.();
	}, [feed]);

	return { status, speed, scene, count: feed.scenes.length, caption, refused, vars, think, segments, api };
}
