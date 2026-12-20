/** The picture and the captions of a story, drawn from its scenes as data. Ported from the story POC
 *  (parts.js and stage.js): eight ready-made parts, and moves that fire when a marked word is spoken.
 *  One stage belongs to one player; nothing here is global, and every element id carries the stage's own prefix. */
import type { PlayableScene, StoryScene, StoryWord } from "@/src/core";
import { storyIcons as icons } from "./story-icons";

export type RGB = [number, number, number];
/** The theme colours a picture is painted with. */
export interface StoryPalette {
	paper: RGB;
	ink: RGB;
	muted: RGB;
	accent: RGB;
	error: RGB;
}
/** Where the picture goes: `insert("cam", html)` adds a stage, any other name is an element id. */
export interface StageHost {
	insert(into: string, html: string): void;
	el(id: string): { style: CSSStyleDeclaration; setAttribute(name: string, value: string): void; firstElementChild: Element | null } | null;
}

const L = 100,
	R = 980,
	W = R - L,
	TOP = 210,
	BOTTOM = 1450,
	GAP = 64;
const MONO = 0.6,
	SANS = 0.56,
	BOLD = 0.6; // how wide a letter is, as a share of the font size

const ease = {
	line: (k: number) => k,
	out: (k: number) => 1 - (1 - k) ** 3,
};
type Kind = keyof typeof ease;
type Placed = StoryWord & { scene: number };

const mixRgb = (a: RGB, b: RGB, k: number): RGB => a.map((v, n) => v + (b[n]! - v) * k) as RGB;
const css = (c: RGB) => `rgb(${c.map(Math.round)})`;
const luma = ([r, g, b]: RGB) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const contrast = (a: RGB, b: RGB) => {
	const [x, y] = [a, b].map((c) => luma(c.map((v) => (v / 255) ** 2.2) as RGB) + 0.05) as [number, number];
	return Math.max(x, y) / Math.min(x, y);
};

/** Each role is a colour at rest, when something else is explained, when it is explained, and when it fails.
 *  Greys are steps between the page and the text colour, so they follow any theme. */
function rolesOf(p: StoryPalette) {
	const tone = (k: number) => mixRgb(p.paper, p.ink, k);
	const dark = luma(p.paper) < luma(p.ink) ? p.paper : p.ink;
	const { ink, muted, accent, error } = p;
	const onError = contrast(p.paper, error) > contrast(ink, error) ? p.paper : ink;
	const roles: Record<string, RGB[]> = {
		ink: [ink, muted, accent, error],
		on: [ink, muted, accent, error], // text on a card: changes when its own card is filled
		soft: [muted, tone(0.44), accent, error],
		card: [tone(0.13), tone(0.07), accent, error],
		slab: [tone(0.057), tone(0.038), tone(0.057), tone(0.057)],
		edge: [tone(0.057), tone(0.038), accent, error], // the outline of a slab
		pill: [accent, accent, accent, error], // not visible until it is lit
		bar: [tone(0.25), tone(0.15), accent, error], // text that doesn't matter
		link: [tone(0.26), tone(0.15), accent, error],
		badge: [tone(0.25), tone(0.15), dark, dark],
		mass: [ink, tone(0.34), accent, error],
		hero: [accent, muted, accent, error],
	};
	return { roles, dark, onError, bar: roles.bar![0]! };
}

/** CSS variables for what the drawing's own markup refers to. Set them on the element that holds the picture. */
export function storyPaletteVars(p: StoryPalette): Record<string, string> {
	const { dark, bar } = rolesOf(p);
	return {
		"--story-paper": css(p.paper),
		"--story-accent": css(p.accent),
		"--story-error": css(p.error),
		"--story-muted": css(p.muted),
		"--story-dark": css(dark),
		"--story-bar": css(bar),
	};
}

const esc = (s: unknown) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const fit = (size: number, chars: number, width: number, em: number) => Math.min(size, width / (Math.max(1, chars) * em));
const longest = (list: unknown[]) => Math.max(0, ...list.map((s) => String(s).length));

// The names a move can point at inside a part, besides the part itself.
const pieces: Record<string, (p: any) => string[]> = {
	table: () => [],
	code: (p) => p.lines.map((_: unknown, k: number) => `l${k}`),
	steps: (p) => p.items.map((_: unknown, k: number) => `i${k}`),
	bars: (p) => p.items.map((_: unknown, k: number) => `i${k}`),
	flow: (p) => p.nodes.map((n: any) => n.id),
	pair: () => ["left", "right"],
	count: () => [],
	tree: () => [],
};

/** A move is `[at, who, values, seconds, kind]`, with `at` in seconds from the start of the story. */
type Move = [at: number, who: string, values: Record<string, number>, seconds: number, kind: Kind];

let counter = 0;

export function createStage(host: StageHost, uid = `st${counter++}-`) {
	const base: Record<string, any> = { cam: { x: 540, y: 740, s: 1 } };
	const moves: Move[] = [],
		steps: { at: number; who: string; values: Record<string, number>; seconds: number; kind: Kind }[] = [],
		painted: { name: string; role: string; all: string }[] = [],
		stages: any[] = [],
		lines: (StoryWord & { scene: number })[][] = [],
		marks: Record<string, number> = {},
		scenes: { start: number; think?: [number, number] }[] = [],
		words: (StoryWord & { scene: number })[] = [];
	let stage: any; // what is on screen now, and what happened to it so far
	let duration = 0;

	const heading = (s: string) => `<text x="${L}" y="150" font-size="40" style="fill:var(--story-muted)" font-weight="500">${esc(s)}</text>`;
	const into = (name: string, html: string) => host.insert(name, html);

	function drawStage(scene: StoryScene, i: number, acts: any[], here: number) {
		const parts = scene.parts!;
		// Anything listed in "hidden" waits for its "show" move, in any scene. Without that list the stage lasts one scene, and what that scene shows starts hidden.
		const lasts = Boolean(scene.hidden),
			hidden = new Set<string>([...(scene.hidden ?? []), ...acts.filter((a) => a.act === "show").map((a) => a.to)]),
			id = (name: string) => `${uid}s${i}.${name}`;
		// If that would leave the screen empty, the first one to come is there from the start.
		if (
			parts.every(
				(p: any) => hidden.has(p.id) || (pieces[p.kind]!(p).length && pieces[p.kind]!(p).every((x) => hidden.has(`${p.id}.${x}`))),
			)
		) {
			const first: string = acts.find((a) => a.act === "show")?.to ?? parts[0]!.id;
			hidden.delete(first);
			hidden.delete(first.split(".")[0]!);
		}
		const leaves: any[] = [],
			wordsOf: Record<string, any> = {},
			runs: any[] = [],
			links: any[] = [],
			bars: Record<string, any> = {},
			counts: Record<string, any> = {},
			later: { names: string[]; run: (t: number) => void }[] = [];
		stages.push(
			(stage = {
				i,
				id,
				lasts,
				hidden,
				leaves,
				words: wordsOf,
				runs,
				links,
				bars,
				counts,
				later,
				shown: {},
				last: {},
				changed: {},
				busy: {},
				sent: 0,
				title: scene.title,
				titles: 0,
			}),
		);
		// Runs as soon as everything named is visible.
		const once = (names: string[], run: (t: number) => void) => later.push({ names, run });
		// "target" is what a move can point at.
		const group = (name: string, x: number, y: number, inside: string, target?: string | null) => {
			base[id(name)] = { x, y, o: target && hidden.has(target) ? 0 : 1 };
			return `<g id="${id(name)}">${inside}</g>`;
		};
		// f: explained, b: failing, d: in the background, k: its own card is filled.
		// row: the row a cell belongs to. sweep: also lights up, one after another, when the whole part does.
		const paint = (
			name: string,
			role: string,
			target: string | null | undefined,
			part: string,
			inside: string,
			more: Record<string, unknown> = {},
		) => {
			base[id(name)] = { x: 0, y: 0, o: 1, f: 0, b: 0, d: 0, k: 0 };
			painted.push({ name: id(name), role, all: id("all") });
			leaves.push({ name: id(name), target, part, ...more });
			return `<g id="${id(name)}">${inside}</g>`;
		};
		const text = (x: number, y: number, s: unknown, size: number, more = "") =>
			`<text x="${x}" y="${y}" font-size="${size.toFixed(1)}" ${more}>${esc(s)}</text>`;
		const mono = 'class="m"',
			bold = 'font-weight="650"',
			mid = 'text-anchor="middle"';
		const box = (x: number, y: number, w: number, h: number, r = 16) =>
			`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="${Math.min(r, h / 2)}" fill="currentColor"/>`;
		const frame = (w: number, h: number) =>
			`<rect x="2.5" y="2.5" width="${w - 5}" height="${h - 5}" rx="18" fill="none" stroke="currentColor" stroke-width="5"/>`;
		const slab = (name: string, w: number, h: number, target: string) =>
			paint(`${name}.slab`, "slab", null, name.split(".")[0]!, box(0, 0, w, h, 20)) +
			paint(`${name}.edge`, "edge", target, name.split(".")[0]!, frame(w, h));
		const line = (d: string, width = 6) =>
			`<path d="${d}" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;
		const icon = (name: string, x: number, y: number, size: number) =>
			`<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${(size / 24).toFixed(3)})" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${icons[name]}</g>`;
		const all = (target: string, value: unknown) => [
			String(value),
			...acts.filter((a) => a.act === "change" && a.to === target).map((a) => a.value),
		];
		const touched = (target: string) => acts.some((a) => a.to === target);
		// Words a "change" move can replace. A new version is added next to the old one, no wider than the room there is.
		const word = (
			target: string,
			part: string,
			x: number,
			y: number,
			s: unknown,
			size: number,
			more: string,
			extra: Record<string, unknown>,
			role = "on",
			room = 1e4,
			name = target,
			first = text(x, y, s, size, more),
		) => {
			wordsOf[name] = { n: 0, x, y, size, more, room, em: /class="m"/.test(more) ? MONO : BOLD };
			base[id(name + "~0")] = { x: 0, y: 0, o: 1 };
			return paint(name + "~", role, target, part, `<g id="${id(name + "~0")}">${first}</g>`, extra);
		};
		// A dot that runs along a line and arrives when the thing at its end is explained.
		const runner = (name: string, points: number[][], part: string, target: string | null) => {
			runs.push({ name, points, part, target, left: lasts ? 1e4 : 1 });
			base[id(name)] = { x: points[0]![0], y: points[0]![1], o: 0 };
			return `<g id="${id(name)}"><circle r="13" fill="var(--story-accent)"/></g>`;
		};

		// Every part returns its height and its drawing, with its top left corner at 0,0 and W wide.
		let k1 = 1; // how much bigger than its smallest comfortable size everything is drawn
		const make: Record<string, (p: any) => { h: number; svg: string }> = {
			table({ id: p, name, columns, rows, widest = [] }) {
				// Rows that no move points at are drawn as grey bars, so only the text that matters is left to read.
				const cells = (r: any[], k: number) => [`${p}.r${k}`, ...r.map((_, j) => `${p}.r${k}c${j}`)],
					matters = rows.map((r: any[], k: number) => cells(r, k).some(touched)),
					ghosts = !lasts && matters.some(Boolean);
				const real = rows.map((r: any[], k: number) => [r, k]).filter(([, k]: any) => !ghosts || matters[k]);
				const chars: number[] = columns.map((c: string, j: number) =>
					Math.max(
						c.length * 0.75,
						2,
						longest(real.flatMap(([r, k]: any) => all(`${p}.r${k}c${j}`, r[j]))),
						lasts ? Math.min(14, widest[j] ?? (rows.some((r: any[]) => r[j] === "") ? 8 : 0)) : 0,
					),
				);
				const pad = 40,
					gap = 48,
					inner = W - 2 * pad,
					sum = chars.reduce((a, b) => a + b, 0),
					size = fit(46 * k1, sum, inner - gap * (columns.length - 1), MONO);
				const spare = Math.max(0, Math.min(150, (inner - sum * size * MONO) / columns.length - gap));
				const X = chars.map((_, j) => pad + chars.slice(0, j).reduce((n, c) => n + c * size * MONO + gap + spare, 0)),
					step = 88 * k1,
					top = name ? 66 : 0,
					head = 74;
				const h = head + rows.length * step + 14;
				return {
					h: top + h,
					svg:
						(name ? paint(`${p}.name`, "ink", p, p, text(4, 38, name, fit(44, name.length, W, BOLD), bold)) : "") +
						group(
							`${p}.body`,
							0,
							top,
							slab(p, W, h, p) +
								columns.map((c: string, j: number) => paint(`${p}.h${j}`, "soft", null, p, text(X[j]!, 50, c, 34))).join("") +
								rows
									.map((r: any[], k: number) =>
										group(
											`${p}.r${k}`,
											0,
											head + k * step,
											paint(`${p}.r${k}.card`, "pill", `${p}.r${k}`, p, box(14, 0, W - 28, step - 6)) +
												r
													.map((c, j) => {
														const to = `${p}.r${k}c${j}`,
															wide = longest(all(to, c)) * size * MONO,
															room = (X[j + 1] ?? W - pad + gap) - X[j]! - gap;
														// Text that doesn't matter yet is a grey line, until a "change" writes it out.
														const line =
															lasts && c === "..."
																? paint(
																		`${to}.bar`,
																		"bar",
																		null,
																		p,
																		box(X[j]!, step / 2 - 3 - size * 0.26, chars[j]! * size * MONO * 0.8, size * 0.52, 99),
																		{ sweep: k, lit: true },
																	)
																: undefined;
														if (ghosts && !matters[k])
															return paint(
																`${to}.bar`,
																"bar",
																null,
																p,
																box(
																	X[j]!,
																	step / 2 - 3 - size * 0.26,
																	Math.min(chars[j]!, Math.max(1.5, String(c).length * 0.9)) * size * MONO,
																	size * 0.52,
																	99,
																),
																{ sweep: k, lit: true },
															);
														return group(
															to,
															0,
															0,
															paint(`${to}.pill`, "pill", to, p, box(X[j]! - 16, 5, (lasts ? room : wide) + 32, step - 16, 12), {
																row: `${p}.r${k}`,
															}) +
																word(
																	to,
																	p,
																	X[j]!,
																	step / 2 - 3 + size * 0.35,
																	c,
																	size,
																	mono,
																	{ row: `${p}.r${k}`, sweep: k },
																	"on",
																	lasts ? room : 1e4,
																	to,
																	line,
																),
															to,
														);
													})
													.join(""),
											`${p}.r${k}`,
										),
									)
									.join(""),
						),
				};
			},
			code({ id: p, lines }) {
				const size = fit(42 * k1, longest(lines.flatMap((l: string, k: number) => all(`${p}.l${k}`, l))), W - 84, MONO),
					step = size * 1.75,
					h = lines.length * step + 48;
				return {
					h,
					svg:
						slab(p, W, h, p) +
						lines
							.map((l: string, k: number) =>
								group(
									`${p}.l${k}`,
									0,
									24 + k * step,
									paint(`${p}.l${k}.card`, "pill", `${p}.l${k}`, p, box(14, 2, W - 28, step - 4, 12)) +
										word(
											`${p}.l${k}`,
											p,
											42,
											step * 0.5 + size * 0.34,
											l,
											size,
											mono,
											{},
											/^\s*(--|#|\/\/)/.test(l) ? "soft" : "on",
											W - 84,
										),
									`${p}.l${k}`,
								),
							)
							.join(""),
				};
			},
			steps({ id: p, items }) {
				const step = 116 * k1,
					tall = step - 16,
					r = 30 * k1,
					left = items.length > 1 ? 30 + r * 2 + 26 : 34, // a list of one needs no number
					size = fit(42 * k1, longest(items.flatMap((s: string, k: number) => all(`${p}.i${k}`, s))), W - left - 30, SANS);
				return {
					h: items.length * step - 16,
					svg: items
						.map((s: string, k: number) => {
							const to = `${p}.i${k}`;
							return group(
								to,
								0,
								k * step,
								paint(`${to}.card`, "card", to, p, box(0, 0, W, tall, 20)) +
									(items.length < 2
										? ""
										: paint(`${to}.badge`, "badge", to, p, `<circle cx="${30 + r}" cy="${tall / 2}" r="${r}" fill="currentColor"/>`) +
											paint(`${to}.n`, "ink", to, p, text(30 + r, tall / 2 + r * 0.42, k + 1, r * 1.2, mid + " " + bold), {
												sweep: k,
												lit: true,
											})) +
									word(to, p, left, tall / 2 + size * 0.35, s, size, 'font-weight="500"', {}, "on", W - left - 30),
								to,
							);
						})
						.join(""),
				};
			},
			bars({ id: p, items }) {
				const most = Math.max(...items.map((b: any) => b.value)) || 1,
					thick = 58 * k1,
					step = thick + 60 * k1 ** 0.5 + 44,
					value = (b: any) => `${b.value.toLocaleString("en")} ${b.unit ?? ""}`.trim();
				const size = fit(
						42 * k1 ** 0.5,
						Math.max(...items.map((b: any, k: number) => longest(all(`${p}.i${k}`, b.label)) + value(b).length * 1.1)),
						W - 40,
						SANS,
					),
					top = size + 22;
				return {
					h: items.length * step - 44,
					svg: items
						.map((b: any, k: number) => {
							const to = `${p}.i${k}`,
								wide = Math.max(16, (b.value / most) * W);
							base[id(`${to}.bar`)] = { x: 0, y: top, sx: 0.001, o: 1 };
							bars[to] = { p, value: b.value, unit: b.unit, most };
							// A bar that may grow later is drawn at full length and squeezed.
							once([p, to], (t) =>
								moves.push([
									t + k * 0.15,
									id(`${to}.bar`),
									{ sx: lasts ? Math.max(0.001, bars[to].value / bars[to].most) : 1 },
									0.8,
									"out",
								]),
							);
							return group(
								to,
								0,
								k * step,
								word(to, p, 2, size * 0.8, b.label, size, 'font-weight="500"', {}, "ink") +
									word(to, p, W, size * 0.8, value(b), size, `text-anchor="end" ${bold}`, {}, "ink", 1e4, `${to}.v`) +
									paint(`${to}.track`, "slab", null, p, box(0, top, W, thick)) +
									paint(`${to}.b`, "mass", to, p, `<g id="${id(`${to}.bar`)}">${box(0, 0, lasts ? W : wide, thick)}</g>`, {
										sweep: k,
										lit: true,
									}),
								to,
							);
						})
						.join(""),
				};
			},
			pair({ id: p, left, right }) {
				const wide = W / 2 - 14,
					row = 72 * k1,
					size = fit(40 * k1, longest([...left.points, ...right.points]), wide - 60, SANS),
					head = 100 * k1,
					named = [left, right].some((s) => icons[s.icon]),
					sign2 = 46 * Math.min(1.4, k1),
					size2 = fit(44 * k1, longest([left.title, right.title]), wide - 56 - (named ? sign2 + 16 : 0), BOLD);
				const h = head + Math.max(left.points.length, right.points.length) * row + 40;
				return {
					h,
					svg: [
						["left", left, 0],
						["right", right, W / 2 + 14],
					]
						.map(([side, { title, points, icon: sign }, x]: any) => {
							const to = `${p}.${side}`,
								from = icons[sign] ? 44 + sign2 : 30;
							return group(
								to,
								x,
								0,
								slab(to, wide, h, to) +
									paint(`${to}.head`, "card", to, p, box(0, 0, wide, head, 20)) +
									paint(
										`${to}.name`,
										"on",
										to,
										p,
										(icons[sign] ? icon(sign, 28, head / 2 - sign2 / 2, sign2) : "") +
											text(from, head / 2 + size2 * 0.35, title, size2, bold),
									) +
									points
										.map((s: string, k: number) =>
											paint(`${to}.p${k}`, "ink", null, p, text(30, head + 20 + row * (k + 0.5) + size * 0.35, s, size), { inside: to }),
										)
										.join(""),
								to,
							);
						})
						.join(""),
				};
			},
			// One number, and what it is out of, drawn to scale.
			count({ id: p, value, label, of, ofLabel }) {
				const n = value.toLocaleString("en"),
					big = fit(330 * Math.min(1.1, k1), n.length, W * (n.length < 4 ? 0.5 : 1), 0.62),
					beside = n.length < 4 && !lasts,
					left = n.length * big * 0.62 + 34,
					size = fit(58, label.length, beside ? W - left : W, BOLD),
					top = big * 0.74,
					under = top + size + 18 + (n.includes(",") ? big * 0.1 : 0);
				let y = beside ? top : under + 16,
					svg =
						word(p, p, -big * 0.04, top, n, big, 'font-weight="700" letter-spacing="-.03em"', {}, "hero", beside ? 1e4 : W, `${p}.n`) +
						paint(`${p}.l`, "ink", null, p, text(beside ? left : 2, beside ? top - 4 : under, label, size, bold), { inside: p });
				if (of > 0 && of >= value) {
					const per = Math.max(1, 10 ** Math.ceil(Math.log10(of / 10000))),
						cells = Math.ceil(of / per),
						H = Math.min(520, 330 * k1),
						near = Math.max(7, Math.ceil(Math.sqrt((cells * W) / H))),
						even = Array.from({ length: near }, (_, k) => k + Math.ceil(near * 0.8)).find((k) => k < near * 1.5 && cells % k === 0),
						cols = cells <= 12 ? cells : (even ?? near),
						c = Math.min(W / cols, 170),
						rows = Math.ceil(cells / cols),
						full = Math.floor(cells / cols),
						last = cells - full * cols,
						lit = value / per,
						hole = Math.min(10, c * 0.22);
					void last;
					y += 70;
					const area = (count: number, from = 0) => {
						// whole rows in one piece, so 10,000 squares stay cheap
						let d = "";
						for (let a = from, end = from + count; a < end;) {
							const col = a % cols,
								many = col === 0 && end - a >= cols ? Math.floor((end - a) / cols) : 1,
								wide = col === 0 && end - a >= cols ? cols : Math.min(end - a, cols - col);
							d += `M${col * c} ${Math.floor(a / cols) * c}h${wide * c}v${many * c}h${-wide * c}z`;
							a += wide === cols ? many * cols : wide;
						}
						return `<path d="${d}" fill="currentColor"/>`;
					};
					const grid = `<pattern id="${id(`${p}.mesh`)}" width="${c}" height="${c}" patternUnits="userSpaceOnUse" patternTransform="translate(${c / 2} ${c / 2})"><path d="M${c / 2} 0V${c}M0 ${c / 2}H${c}" style="stroke:var(--story-paper)" stroke-width="${hole}"/></pattern><rect x="-${hole}" y="-${hole}" width="${cols * c + 2 * hole}" height="${rows * c + 2 * hole}" fill="url(#${id(`${p}.mesh`)})"/>`;
					const from = (lit: number) => (c < 30 && lit < cols ? Math.floor(rows * 0.4) * cols + Math.floor(cols * 0.6) : 0),
						some = (lit: number) => Math.max(1, Math.round(lit));
					const squares = (lit: number) => area(some(lit), Math.min(from(lit), cells - some(lit)));
					// Too small to see: a lens shows the same squares bigger.
					const lens = (lit: number) => {
						if (c >= 30 || lit >= cols || !lit) return "";
						const many = lit > 16 ? 1 : some(lit),
							side = Math.ceil(Math.sqrt(many)),
							x0 = ((from(lit) % cols) + some(lit) / 2) * c,
							y0 = (Math.floor(from(lit) / cols) + 0.5) * c,
							s = 92 / side;
						let d = "";
						for (let a = 0; a < many; a++)
							d += box(
								x0 - 46 + (a % side) * s + 4,
								y0 - 46 + Math.floor(a / side) * s + 4,
								s - 8,
								(s - 8) * (lit < 1 ? Math.max(0.12, lit) : 1),
								8,
							);
						return (
							`<circle cx="${x0}" cy="${y0}" r="84" style="fill:var(--story-paper)"/>` +
							(lit < 1 ? `<rect x="${x0 - 42}" y="${y0 - 42}" width="84" height="84" rx="8" style="fill:var(--story-bar)"/>` : "") +
							`<circle cx="${x0}" cy="${y0}" r="84" fill="none" stroke="currentColor" stroke-width="7"/>` +
							d
						);
					};
					const piece = (name: string, inside: string) => (
						(base[id(name + "~0")] = { x: 0, y: 0, o: 1 }),
						paint(name, "hero", p, p, `<g id="${id(name + "~0")}">${inside}</g>`)
					);
					counts[p] = { n: 0, squares: (v: number) => (v ? squares(v / per) : ""), lens: (v: number) => lens(v / per) };
					svg += group(
						`${p}.grid`,
						0,
						y,
						paint(`${p}.cells`, "bar", null, p, area(cells), { inside: p }) + piece(`${p}.lit`, value ? squares(lit) : "") + grid,
					);
					svg += group(`${p}.lens`, 0, y, piece(`${p}.seen`, lens(lit)));
					y += rows * c;
					const note = `${of.toLocaleString("en")} ${ofLabel ?? ""}`.trim() + (per > 1 ? `, ${per.toLocaleString("en")} per square` : "");
					svg += paint(`${p}.of`, "soft", null, p, text(2, y + 52, note, fit(40, note.length, W, SANS)), { inside: p });
					y += 62;
				}
				return { h: y, svg };
			},
			// Levels from the top down, with one way through them.
			tree({ id: p, levels }) {
				const tall = 150 * k1,
					gap = 84 * k1,
					place: any[][] = [],
					level = (n: any) => `${p}.${n.id}`;
				levels.forEach(({ items, on, id: l }: any, n: number) => {
					const names = items.map((s: string, j: number) => (j === on ? longest(all(`${p}.${l}`, s)) : s.length)),
						between = 20,
						free = W - between * (items.length - 1);
					// The box on the way gets more room when its name needs it.
					const want = names.map((c: number, j: number) => Math.max(j === on ? 1.25 : 1, 1 + Math.max(0, c - 5) * 0.16)),
						sum = want.reduce((a: number, b: number) => a + b, 0),
						most = items.length === 1 ? 420 : 300;
					const wide = want.map((w: number) => Math.min(most * w, (free * w) / sum)),
						all1 = wide.reduce((a: number, b: number) => a + b, 0) + between * (items.length - 1);
					let x = (W - all1) / 2;
					place.push(wide.map((w: number) => ((x += w + between), { x: x - w - between, w, y: n * (tall + gap) })));
				});
				const centre = (b: any) => b.x + b.w / 2;
				// Nothing on the way may cross a box, so every box hangs from the nearest one above it.
				let svg = "";
				levels.forEach(({ items, on }: any, n: number) => {
					const to = level(levels[n]);
					let grey = "",
						way = "",
						boxes = "";
					place[n]!.forEach((b: any, j: number) => {
						if (n) {
							const up = place[n - 1]!,
								a = j === on ? up[levels[n - 1].on] : up[Math.min(up.length - 1, Math.floor((j * up.length) / items.length))],
								y1 = a.y + tall,
								half = y1 + gap / 2,
								points =
									Math.abs(centre(a) - centre(b)) < 2
										? [
												[centre(b), y1],
												[centre(b), b.y],
											]
										: [
												[centre(a), y1],
												[centre(a), half],
												[centre(b), half],
												[centre(b), b.y],
											],
								d = points.map(([x, y]: number[], m: number) => `${m ? "L" : "M"}${x!.toFixed(1)} ${y!.toFixed(1)}`).join("");
							if (j === on)
								way += paint(`${to}.way`, "link", to, p, line(d, 8), { sweep: n, lit: true }) + runner(`${to}.dot`, points, p, to);
							else grey += paint(`${to}.k${j}`, "slab", null, p, line(d, 5));
						}
						const size = fit(44 * k1, j === on ? longest(all(to, items[j])) : items[j].length, b.w - 28, BOLD),
							y = tall / 2 + size * 0.35;
						const rows = [0.8, 0.6, 0.72],
							barsOf = () => rows.map((r, m) => box(b.w * 0.14, tall * (0.24 + m * 0.2), b.w * 0.72 * r, tall * 0.11, 99)).join("");
						boxes += group(
							`${to}.b${j}`,
							b.x,
							b.y,
							j === on
								? paint(`${to}.card`, "card", to, p, box(0, 0, b.w, tall, 18)) +
										(items[j]
											? word(to, p, b.w / 2, y, items[j], size, mid + " " + bold, {}, "on", b.w - 28)
											: paint(`${to}.bars`, "badge", to, p, barsOf()))
								: paint(`${to}.card${j}`, "slab", null, p, box(0, 0, b.w, tall, 18)) +
										paint(
											`${to}.t${j}`,
											items[j] ? "soft" : "card",
											null,
											p,
											items[j] ? text(b.w / 2, y, items[j], size, mid + " " + bold) : barsOf(),
										),
						);
					});
					svg += group(to, 0, 0, grey + way + boxes, to);
				});
				return { h: levels.length * (tall + gap) - gap, svg };
			},
			flow({ id: p, nodes, links: given = [] }) {
				const links: string[][] = given;
				// Rows follow the arrows: a node sits below everything that leads to it. In a circle, the link back to an earlier node doesn't count.
				const place = (n: string) => nodes.findIndex((x: any) => x.id === n),
					leads = (a: string, b: string, seen: string[] = []): boolean =>
						a === b || links.some((l) => l[0] === a && !seen.includes(l[1]!) && leads(l[1]!, b, [...seen, l[1]!]));
				const down = links.filter(([a, b]) => place(a!) < place(b!) || !leads(b!, a!)),
					row: Record<string, number> = {},
					walk = (n: string): number => (row[n] ??= 1 + Math.max(-1, ...down.filter((l) => l[1] === n).map((l) => walk(l[0]!))));
				nodes.forEach((n: any) => walk(n.id));
				const order = [...nodes].sort((a: any, b: any) => row[a.id]! - row[b.id]!),
					count = new Set(Object.values(row)).size,
					chain = links.length === nodes.length - 1 && count === nodes.length;
				const letters = (n: any) => longest(all(`${p}.${n.id}`, n.text)),
					signs = nodes.some((n: any) => icons[n.icon]);
				// A short chain next to other parts runs left to right.
				const flat = links.length
					? parts.length > 1 &&
						chain &&
						nodes.length < 4 &&
						nodes.every((n: any) => letters(n) * SANS * 36 < (W - (nodes.length - 1) * 80) / nodes.length - 30)
					: nodes.length < 4;
				const rows: any[][] = flat ? [order] : (Object.values(Object.groupBy(order, (n: any) => row[n.id]!)) as any[][]),
					gapX = flat && links.length ? 80 : 24,
					gapY = (lasts ? 104 : 84) * k1,
					b: Record<string, any> = {};
				let y = 0;
				for (const r of rows) {
					const alone = r.length === 1,
						room = (W - gapX * (r.length - 1)) / r.length,
						tall = (alone ? 116 : signs ? 176 : 116) * k1;
					const size = Math.min(44 * k1, ...r.map((n) => fit(44 * k1, letters(n), room - 36 - (alone && icons[n.icon] ? 100 : 0), SANS)));
					const wide = alone
						? Math.max(400 * Math.max(1.15, k1 * 0.9), letters(r[0]) * size * SANS + 90 + (icons[r[0].icon] ? 80 * k1 : 0))
						: room;
					r.forEach(
						(n, j) =>
							(b[n.id] = { x: alone ? (W - Math.min(W, wide)) / 2 : j * (room + gapX), y, w: Math.min(W, wide), h: tall, size, alone }),
					);
					y += tall + gapY;
				}
				const single = Object.values(b).filter((n: any) => n.alone),
					same = Math.max(...single.map((n: any) => n.w));
				for (const n of single) (((n as any).w = same), ((n as any).x = (W - same) / 2));
				const side = Math.min(W + 46, Math.max(...Object.values(b).map((n: any) => n.x + n.w)) + 60),
					both = ([from, to]: string[]) => links.some((l) => l[0] === to && l[1] === from);
				const way = ([from, to]: string[]): number[][] => {
					const a = b[from!],
						z = b[to!],
						am = a.x + a.w / 2,
						zm = z.x + z.w / 2,
						off = both([from!, to!]) ? (place(from!) < place(to!) ? -44 : 44) : 0,
						far = Math.abs(row[to!]! - row[from!]!);
					if (flat)
						return [
							[a.x + a.w + 8, a.h / 2],
							[z.x - 10, z.h / 2],
						];
					if (far === 1) {
						const falls = row[to!]! > row[from!]!,
							y1 = falls ? a.y + a.h + 6 : a.y - 6,
							y2 = falls ? z.y - 10 : z.y + z.h + 10;
						return Math.abs(am - zm) < 2
							? [
									[am + off, y1],
									[zm + off, y2],
								]
							: [
									[am + off, y1],
									[am + off, (y1 + y2) / 2],
									[zm + off, (y1 + y2) / 2],
									[zm + off, y2],
								];
					}
					return [
						[a.x + a.w + 6, a.y + a.h / 2],
						[side, a.y + a.h / 2],
						[side, z.y + z.h / 2 + (far ? 0 : 20)],
						[z.x + z.w + 10, z.y + z.h / 2 + (far ? 0 : 20)],
					];
				};
				return {
					h: y - gapY,
					svg:
						links
							.map((l, k) => {
								const points = way(l),
									[x1, y1] = points.at(-2)!,
									[x2, y2] = points.at(-1)!,
									turn = Math.atan2(y2! - y1!, x2! - x1!),
									tip = (d: number) => `${(x2! - 20 * Math.cos(turn + d)).toFixed(1)} ${(y2! - 20 * Math.sin(turn + d)).toFixed(1)}`;
								const d =
									points.map(([x, y], m) => `${m ? "L" : "M"}${x!.toFixed(1)} ${y!.toFixed(1)}`).join("") +
									`M${tip(0.6)}L${x2!.toFixed(1)} ${y2!.toFixed(1)}L${tip(-0.6)}`;
								const only = links.filter((x) => x[1] === l[1]).length === 1,
									to = lasts ? `${p}.k${k}` : only ? `${p}.${l[1]}` : null,
									ends = l.map((n) => `${p}.${n}`);
								const svg = group(
									`${p}.k${k}`,
									0,
									0,
									paint(`${p}.a${k}`, "link", to, p, line(d), { sweep: k, lit: true }) +
										(only && !lasts ? runner(`${p}.d${k}`, points, p, to) : ""),
								);
								stage.links.push({ p, ends, points, flat, name: `${p}.k${k}` });
								if (ends.some((n) => hidden.has(n))) {
									base[id(`${p}.k${k}`)].o = 0;
									once(ends, (t) => moves.push([t, id(`${p}.k${k}`), { o: 1 }, 0.35, "out"]));
								}
								return svg;
							})
							.join("") +
						nodes
							.map((n: any) => {
								const to = `${p}.${n.id}`,
									{ x, y, w, h, size, alone } = b[n.id],
									sign = icons[n.icon],
									s = (alone ? 56 : 62) * k1,
									run = letters(n) * size * SANS;
								// One node in a row: icon and name side by side. Several: icon above the name.
								const from = (w - run - s - 26) / 2;
								return group(
									to,
									x,
									y,
									paint(`${to}.card`, "card", to, p, box(0, 0, w, h, 20)) +
										(sign
											? paint(
													`${to}.icon`,
													"on",
													to,
													p,
													alone ? icon(n.icon, from, h / 2 - s / 2, s) : icon(n.icon, w / 2 - s / 2, 26 * k1, s),
												)
											: "") +
										(alone && sign
											? word(to, p, from + s + 26, h / 2 + size * 0.35, n.text, size, 'font-weight="550"', {}, "on", w - from - s - 26 - 18)
											: word(
													to,
													p,
													w / 2,
													alone || !signs ? h / 2 + size * 0.35 : h - 34 * k1,
													n.text,
													size,
													mid + ' font-weight="550"',
													{},
													"on",
													w - 24,
												)),
									to,
								);
							})
							.join(""),
				};
			},
		};

		// Stack the parts, centred. Draw them as big as the height allows; shrink only when the smallest size would not fit.
		let drawn: any[], tall: number;
		const before: [any[], number][] = [moves, painted, leaves, later, runs, links].map((a) => [a, a.length]);
		for (k1 = 2.1; ; k1 -= 0.1) {
			for (const [a, n] of before) a.length = n;
			drawn = parts.map((p: any) => ({ p, ...make[p.kind]!(p) }));
			tall = drawn.reduce((n, d) => n + d.h, 0) + GAP * (drawn.length - 1);
			if (k1 < 0.85 || tall <= (BOTTOM - TOP) * 0.96) break;
		}
		const s = Math.min(1, (BOTTOM - TOP) / tall);
		let y = TOP + (BOTTOM - TOP - tall * s) / 2;
		const svg = drawn
			.map((d, k) => {
				const part = group(d.p.id, 0, 0, d.svg, d.p.id),
					stack = id(`at${k}`);
				base[stack] = { x: L + (W - W * s) / 2, y: y + (i ? 26 : 0), s, o: i ? 0 : 1 };
				if (i) moves.push([here - 0.2 + k * 0.07, stack, { y, o: 1 }, 0.4, "out"]);
				y += (d.h + GAP) * s;
				return `<g id="${stack}">${part}</g>`;
			})
			.join("");

		base[id("all")] = { o: i ? 0 : 1 };
		if (i) moves.push([here - 0.38, stages.at(-2).id("all"), { o: 0 }, 0.16, "line"], [here - 0.2, id("all"), { o: 1 }, 0.1, "line"]);
		base[id("title0")] = { o: 1 };
		return `<g id="${id("all")}"><g id="${id("title0")}">${heading(scene.title)}</g>${svg}</g>`;
	}

	// Draws a scene and puts what happens in it into "moves". The page must already have everything before it.
	function addScene(scene: StoryScene, i: number) {
		const here = scenes[i]!.start,
			// A mark the voice never reached happens at the start of its scene.
			at = (mark: string) => marks[`s${i}${mark}`] ?? here;
		const acts = scene.moves
				.map(([mark, act, to, value, text]: any) => ({ mark, act, to, value, text, t: at(mark) }))
				.sort((a, b) => a.t - b.t),
			marked = [...new Set(acts.map((a) => a.mark))];
		if (scene.parts) into("cam", drawStage(scene, i, acts, here));
		if (!stage) return; // the first scene must bring a stage
		const { id, lasts, hidden, leaves, words: wordsOf, runs, links, bars, counts, shown, last } = stage;

		if (!scene.parts && scene.title !== stage.title) {
			const old = id("title" + stage.titles++),
				now = id("title" + stage.titles);
			into(id("all"), `<g id="${now}">${heading((stage.title = scene.title))}</g>`);
			base[now] = { o: 0 };
			moves.push([here - 0.2, old, { o: 0 }, 0.15, "line"], [here - 0.05, now, { o: 1 }, 0.2, "line"]);
		}

		const show = (to: string, t: number) => {
			if (!hidden.delete(to) || !base[id(to)]) return;
			if (to in shown) moves.push([t - 0.08, id(to), { o: 1 }, 0.4, "out"]);
			else ((base[id(to)].y += 18), moves.push([t - 0.08, id(to), { o: 1, y: base[id(to)].y - 18 }, 0.4, "out"]));
			shown[to] = t;
		};
		// Whatever is named complete and visible by now gets its line, or grows.
		const catchUp = () => {
			for (const x of stage.later.splice(0))
				x.names.some((n: string) => hidden.has(n))
					? stage.later.push(x)
					: x.run(Math.max(here - 0.1, ...x.names.map((n: string) => shown[n] ?? 0)));
		};
		const version = (name: string, inside: string, t: number) => {
			const w = wordsOf[name] ?? counts[name],
				old = id(`${name}~${w.n++}`),
				now = id(`${name}~${w.n}`);
			into(id(wordsOf[name] ? name + "~" : name), `<g id="${now}">${inside}</g>`);
			base[now] = { x: 0, y: wordsOf[name] ? 16 : 0, o: 0 };
			moves.push(
				[t - 0.05, old, wordsOf[name] ? { o: 0, y: -16 } : { o: 0 }, 0.2, "line"],
				[t + 0.08, now, wordsOf[name] ? { o: 1, y: 0 } : { o: 1 }, 0.3, "out"],
			);
		};
		const rewrite = (name: string, value: unknown, t: number) => {
			if (!wordsOf[name]) return;
			const { x, y, size, more, room, em } = wordsOf[name];
			version(
				name,
				`<text x="${x}" y="${y}" font-size="${fit(size, String(value).length, room, em).toFixed(1)}" ${more}>${esc(value)}</text>`,
				t,
			);
		};

		const sent: any[] = []; // what travels along an arrow, and when it arrives
		for (const a of acts) {
			const { act, to, value, text, mark } = a;
			// What comes after a send on the same mark is its effect, so it waits until that has arrived.
			const t =
				act === "send"
					? a.t
					: (a.t = Math.max(
							a.t,
							...sent.filter((x) => x.mark === mark).map((x) => x.end - 0.1),
							...(act === "change" ? [(stage.changed[to] ?? -1) + 0.7] : []),
						));
			if (act === "change") stage.changed[to] = t; // two changes of one thing follow each other
			if (act === "hide") {
				moves.push([t - 0.05, id(to), { o: 0 }, 0.25, "line"]);
				if (!lasts) continue;
				hidden.add(to);
				shown[to] ??= 0;
				for (const l of links.filter((l: any) => l.ends.includes(to))) {
					moves.push([t - 0.05, id(l.name), { o: 0 }, 0.25, "line"]);
					stage.later.push({ names: l.ends, run: (t: number) => moves.push([t, id(l.name), { o: 1 }, 0.35, "out"]) });
				}
				continue;
			}
			// One row, line or item shown out of a hidden part comes alone: the others wait until they are named.
			const kin = lasts && act === "show" && to.match(/^(.+)\.([rli])\d+$/);
			if (kin && hidden.has(kin[1]))
				for (let k = 0; base[id(`${kin[1]}.${kin[2]}${k}`)]; k++)
					if (!hidden.has(`${kin[1]}.${kin[2]}${k}`)) {
						hidden.add(`${kin[1]}.${kin[2]}${k}`);
						base[id(`${kin[1]}.${kin[2]}${k}`)].o = 0;
					}
			// On a stage that lasts, naming something hidden brings it on.
			for (const x of lasts
				? [to, to.split(".")[0], to.replace(/c\d+$/, ""), ...(act === "send" ? [value] : [])]
				: act === "show"
					? [to]
					: [])
				show(x, t);
			if (act === "change" && bars[to] && typeof value === "number") {
				const group = Object.values(bars).filter((b: any) => b.p === bars[to].p);
				bars[to].value = value;
				const most = Math.max(...group.map((b: any) => b.value)) || 1;
				for (const [name, b] of Object.entries<any>(bars))
					if (b.p === bars[to].p)
						((b.most = most), moves.push([t, id(name + ".bar"), { sx: Math.max(0.001, b.value / most) }, 0.8, "out"]));
				rewrite(to + ".v", `${value.toLocaleString("en")} ${bars[to].unit ?? ""}`.trim(), t);
			} else if (act === "change" && wordsOf[to + ".n"]) {
				rewrite(to + ".n", value.toLocaleString("en"), t);
				if (counts[to])
					for (const [k, draw] of [
						["lit", counts[to].squares],
						["seen", counts[to].lens],
					] as const)
						((counts[`${to}.${k}`] ??= { n: 0 }), version(`${to}.${k}`, draw(value), t));
			} else if (act === "change") rewrite(to, value, t);
			if (act === "send") {
				const link =
					links.find((l: any) => l.ends[0] === to && l.ends[1] === value) ??
					links.find((l: any) => l.ends[1] === to && l.ends[0] === value);
				if (!link) continue;
				const way = (link.ends[0] === to ? link.points : link.points.toReversed()).map(([x, y]: number[]) => [
					x,
					link.flat && text ? -8 : y,
				]); // in a row, a label rides above the names
				// Sent on from where the one before arrived, or along the same arrow: it waits for that one.
				const from = Math.max(
						t - 0.05,
						stage.busy[link.name] ?? 0,
						...sent.filter((x) => x.mark === mark && x.to === to).map((x) => x.end),
					),
					name = id(`sent${stage.sent++}`),
					size = 38,
					wide = text ? Math.max(90, text.length * size * BOLD + 44) : 0;
				into(
					id(link.p),
					`<g id="${name}">${text ? `<rect x="${-wide / 2}" y="-34" width="${wide}" height="68" rx="34" style="fill:var(--story-accent);stroke:var(--story-paper)" stroke-width="8"/><text y="13" font-size="${size}" text-anchor="middle" font-weight="650" style="fill:var(--story-dark);stroke:none">${esc(text)}</text>` : `<circle r="17" style="fill:var(--story-accent);stroke:var(--story-paper)" stroke-width="8"/>`}</g>`,
				);
				const long = way.slice(1).map(([x, y]: number[], k: number) => Math.hypot(x! - way[k][0], y! - way[k][1])),
					sum = long.reduce((x: number, y: number) => x + y, 0),
					takes = text ? 0.9 : 0.6;
				base[name] = { x: way[0][0], y: way[0][1], o: 0 };
				moves.push([from, name, { o: 1 }, 0.12, "line"]);
				let now = from + 0.1;
				long.forEach(
					(d: number, k: number) => (
						moves.push([now, name, { x: way[k + 1][0], y: way[k + 1][1] }, (takes * d) / sum, "line"]),
						(now += (takes * d) / sum)
					),
				);
				moves.push([now + 0.1, name, { o: 0 }, 0.25, "line"]);
				stage.busy[link.name] = now + 0.35;
				sent.push({ mark, to: value, link: link.name, from, end: now });
			}
		}
		catchUp();
		for (const r of runs)
			for (const a of acts
				.filter((a) => (a.act === "focus" || a.act === "fail") && (a.to === r.target || a.to === r.part))
				.slice(0, r.left)) {
				const { points } = r,
					name = id(r.name),
					long = points.slice(1).map(([x, y]: number[], k: number) => Math.hypot(x! - points[k][0], y! - points[k][1])),
					sum = long.reduce((x: number, y: number) => x + y, 0);
				let t = Math.max(here - 0.1, shown[r.part] ?? 0, shown[r.target] ?? 0, a.t - 0.5);
				if (r.left-- < 1e4) {
					const dot = host.el(name)?.firstElementChild as SVGElement | null | undefined;
					dot?.setAttribute("fill", a.act === "fail" ? "var(--story-error)" : "var(--story-accent)");
				} else moves.push([t - 0.02, name, { x: points[0][0], y: points[0][1], o: 0 }, 0.01, "line"]);
				moves.push([t, name, { o: 1 }, 0.05, "line"]);
				long.forEach(
					(d: number, k: number) => (
						moves.push([t, name, { x: points[k + 1][0], y: points[k + 1][1] }, (0.45 * d) / sum, "line"]),
						(t += (0.45 * d) / sum)
					),
				);
				moves.push([t, name, { o: 0 }, 0.15, "line"]);
			}

		// Focus and fail last until the next mark, also when that mark is in the next scene.
		for (const mark of marked) {
			const of = (...kinds: string[]) => acts.filter((a) => a.mark === mark && kinds.includes(a.act)).map((a) => a.to),
				came = sent.filter((x) => x.mark === mark);
			const bad = of("fail"),
				lit = [
					...acts.filter((a) => a.mark === mark && (a.act === "focus" || (a.act === "change" && a.value !== ""))).map((a) => a.to),
					...came.flatMap((x) => [x.to, x.link]),
				].filter((x) => !bad.includes(x)),
				any = [...lit, ...bad],
				fresh = of("show");
			const rowOf = (x: string) => x.match(/^(.+\.r\d+)c\d+$/)?.[1] ?? x;
			for (const v of leaves) {
				const own = (list: string[]) => Boolean(v.target && (list.includes(v.target) || (v.row && list.includes(v.row))));
				// The whole part is explained or fails: its pieces follow one after another.
				const swept = "sweep" in v && v.target !== v.part,
					b = own(bad) || (swept && bad.includes(v.part)),
					f = !b && (own(lit) || Boolean(swept && v.lit && lit.includes(v.part)));
				const near =
					any.includes(v.part) ||
					fresh.some((x) => x === v.part || x === v.target || x === v.row) ||
					any.includes(v.inside) ||
					(v.row && any.some((x) => rowOf(x) === v.row));
				const want = { f: +f, b: +b, d: +(any.length > 0 && !f && !b && !near), k: +(own(bad) || own(lit)) },
					had = last[v.name] ?? { f: 0, b: 0, d: 0, k: 0 };
				const trip = came.findLast((x) => x.to === v.target),
					mine = acts.filter((a) => a.mark === mark && a.act !== "send" && [v.target, v.row, v.part].includes(a.to)).map((a) => a.t),
					late = (mine.length ? Math.min(...mine) : (trip?.end ?? at(mark))) - at(mark);
				if (["f", "b", "d", "k"].some((x) => (want as any)[x] !== had[x]))
					moves.push([
						at(mark) - 0.05 + late + (swept && !own(any) && (f || b) ? Math.min(v.sweep * 0.14, 1) : 0),
						v.name,
						want,
						0.22,
						"out",
					]);
				last[v.name] = want;
			}
		}
	}

	// Captions: one sentence at a time. A long sentence splits near its middle, at a comma when there is one.
	function split(ws: Placed[]) {
		const size = (w: Placed[]) => w.reduce((n, x) => n + x.text.length + 1, 0);
		if (size(ws) <= 52) return void lines.push(ws);
		const cost = (i: number) => Math.abs(size(ws.slice(0, i)) - size(ws.slice(i))) - (/[,;]$/.test(ws[i - 1]!.text) ? 22 : 0);
		const cut = ws
			.map((_, i) => i)
			.slice(1)
			.reduce((best, i) => (cost(i) < cost(best) ? i : best));
		split(ws.slice(0, cut));
		split(ws.slice(cut));
	}
	function addWords(ws: Placed[]) {
		let sentence: Placed[] = [];
		for (const w of ws) {
			sentence.push(w);
			if (/[.?!]$/.test(w.text)) (split(sentence), (sentence = []));
		}
		if (sentence.length) split(sentence);
	}

	/** Adds the next scene: its drawing, its moves and its words. Returns its index. */
	function add({ scene, words: spoken, length }: PlayableScene) {
		const i = scenes.length,
			start = duration;
		scenes.push({ start, think: scene.wait ? [start + length - scene.wait, start + length] : undefined });
		const mine: (StoryWord & { scene: number })[] = [];
		for (const w of spoken) {
			if (w.mark) marks[`s${i}${w.mark}`] ??= start + w.start;
			const placed = { text: w.text, scene: i, start: start + w.start, end: start + w.end };
			mine.push(placed);
			words.push(placed);
		}
		duration += length;
		addScene(scene, i);
		steps.push(...moves.splice(0).map(([at, who, values, seconds, kind]) => ({ at, who, values, seconds, kind })));
		steps.sort((a, b) => a.at - b.at);
		addWords(mine);
		return i;
	}

	/** Where everything is at second `t`. With `jump`, a move is over the moment it starts. */
	function state(t: number, jump = false) {
		const now = structuredClone(base);
		for (const { at, who, values, seconds, kind } of steps) {
			if (at > t) break;
			const k = jump ? 1 : ease[kind](Math.min(1, (t - at) / seconds));
			for (const [key, to] of Object.entries(values)) {
				const from = now[who][key] ?? ({ s: 1, sx: 1, sy: 1, o: 1 } as Record<string, number>)[key] ?? 0;
				now[who][key] = from + (to - from) * k;
			}
		}
		return now;
	}

	const written = new Map<string, string>();
	// Writes only what changed since the last frame.
	const set = (name: string, what: string, value: string, write: (el: NonNullable<ReturnType<StageHost["el"]>>) => void) => {
		const key = `${name}|${what}`;
		if (written.get(key) === value) return;
		const el = host.el(name);
		if (!el) return;
		written.set(key, value);
		write(el);
	};

	/** Puts the picture at second `t` on screen. */
	function render(t: number, palette: StoryPalette, jump = false) {
		if (!scenes.length) return;
		const all = state(t, jump),
			{ roles, dark, onError } = rolesOf(palette);
		for (const [id, v] of Object.entries<any>(all)) {
			if (id === "cam") continue;
			set(id, "t", `translate(${v.x ?? 0} ${v.y ?? 0}) scale(${(v.s ?? 1) * (v.sx ?? 1)} ${v.s ?? 1})`, (el) =>
				el.setAttribute("transform", `translate(${v.x ?? 0} ${v.y ?? 0}) scale(${(v.s ?? 1) * (v.sx ?? 1)} ${v.s ?? 1})`),
			);
			set(id, "o", String(v.o ?? 1), (el) => (el.style.opacity = String(v.o ?? 1)));
		}
		for (const { i, id } of stages)
			set(id("all"), "d", all[id("all")].o > 0.001 ? "" : "none", (el) => (el.style.display = all[id("all")].o > 0.001 ? "" : "none"));
		for (const { name, role, all: group } of painted) {
			if (all[group].o <= 0.001) continue;
			const v = all[name],
				[rest, back, lit, bad] = roles[role]!,
				own = role === "on" || role === "soft" ? v.k : 0;
			if (role === "pill") set(name, "p", String(Math.max(v.f, v.b)), (el) => (el.style.fillOpacity = String(Math.max(v.f, v.b))));
			const colour = css(mixRgb(mixRgb(mixRgb(rest!, back!, v.d), mixRgb(lit!, dark, own), v.f), mixRgb(bad!, onError, own), v.b));
			set(name, "c", colour, (el) => (el.style.color = colour));
		}
	}

	/** What the caption shows at second `t`: the line, and for each word whether it is still to come, being said, or said. */
	function caption(t: number) {
		// A part's first line shows as soon as the part starts, so a jump never lands on the old caption. Audio rounds a jump down a hair, hence the 0.01.
		const index = lines.findLastIndex(
			([w], i) => (w!.scene === lines[i - 1]?.[0]?.scene ? w!.start - 0.15 : scenes[w!.scene]!.start) <= t + 0.01,
		);
		const line = lines[index];
		if (!line) return undefined;
		const states = line.map((w, i) => (t < w.start ? "" : t < (line[i + 1]?.start ?? w.end) ? "now" : "said")) as ("" | "now" | "said")[];
		return { index, line, states };
	}

	/** How much of the guessing time is left at second `t`, from 1 down to 0; 0 when nobody is guessing. */
	function think(t: number) {
		const guess = scenes.find((s) => s.think && s.think[0] <= t && t < s.think[1])?.think;
		return guess ? 1 - (t - guess[0]) / (guess[1] - guess[0]) : 0;
	}

	return {
		add,
		state,
		render,
		caption,
		think,
		get duration() {
			return duration;
		},
		get scenes() {
			return scenes;
		},
		/** The scene a second belongs to. */
		sceneAt: (t: number) =>
			Math.max(
				0,
				scenes.findLastIndex((s) => s.start <= t + 0.01),
			),
	};
}
export type StoryStage = ReturnType<typeof createStage>;
