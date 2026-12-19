// Six ready-made parts (table, code, flow, steps, bars, pair) that draw any story from its data.
// The accent marks only what the voice is explaining right now; everything else goes grey until the next mark.
const ink = [230, 230, 230], dim = [141, 141, 141], hair = [67, 67, 67], accent = [255, 212, 94], error = [255, 122, 107];
const L = 100, R = 980, W = R - L, TOP = 230, BOTTOM = 1440, GAP = 96;
const base = { cam: { x: 540, y: 740, s: 1 } }, moves = [], check = null;
const painted = [];

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt()};`);
const MONO = 0.6, SANS = 0.56; // how wide a letter is, as a share of the font size
const fit = (size, chars, width, em) => Math.min(size, width / (Math.max(1, chars) * em));
const longest = (list) => Math.max(0, ...list.map((s) => String(s).length));

function drawScene(scene, i) {
	const here = timeline.scenes[i].start, at = (mark) => timeline.marks[`s${i}${mark}`], id = (name) => `s${i}.${name}`;
	const marks = [...new Set(scene.moves.map((m) => m[0]))].sort((a, b) => at(a) - at(b));
	const acts = scene.moves.map(([mark, act, to, value]) => ({ mark, act, to, value, t: at(mark) })).sort((a, b) => a.t - b.t);
	// Anything with a "show" move starts hidden. If that would leave the screen empty, the first one to come is there from the start.
	const hidden = new Set(acts.filter((a) => a.act === "show").map((a) => a.to));
	const pieces = { steps: (p) => p.items.map((_, k) => `i${k}`), bars: (p) => p.items.map((_, k) => `i${k}`), code: (p) => p.lines.map((_, k) => `l${k}`), flow: (p) => p.nodes.map((n) => n.id), pair: () => ["left", "right"], table: () => [""] };
	if (scene.parts.every((p) => hidden.has(p.id) || pieces[p.kind](p).every((x) => hidden.has(`${p.id}.${x}`)))) {
		const first = acts.find((a) => a.act === "show").to;
		hidden.delete(first);
		hidden.delete(first.split(".")[0]);
	}

	const leaves = [];
	// "target" is what a move can point at; "row" keeps a cell's own row bright while the cell is lit.
	const group = (name, x, y, inside, target) => {
		base[id(name)] = { x, y, o: target && hidden.has(target) ? 0 : 1 };
		return `<g id="${id(name)}">${inside}</g>`;
	};
	const paint = (name, role, target, part, inside, more = {}) => {
		base[id(name)] = { x: 0, y: 0, o: 1, f: 0, b: 0, d: 0 };
		painted.push({ name: id(name), role: more?.quiet ? "dim" : role, scene: i });
		leaves.push({ name: id(name), role, target, part, ...more });
		return `<g id="${id(name)}">${inside}</g>`;
	};
	const text = (x, y, s, size, more = "") => `<text x="${x}" y="${y}" font-size="${size.toFixed(1)}" ${more}>${esc(s)}</text>`;
	const mono = 'class="m"', bold = 'font-weight="600"', mid = 'text-anchor="middle"';
	// Words a "change" move can replace: every version is drawn, one is visible.
	const word = (target, part, x, y, s, size, more, extra) =>
		paint(target + "~", "ink", target, part, [s, ...acts.filter((a) => a.act === "change" && a.to === target).map((a) => a.value)].map((v, n) => {
			base[id(`${target}~${n}`)] = { x: 0, y: 0, o: n ? 0 : 1 };
			return `<g id="${id(`${target}~${n}`)}">${text(x, y, v, size, more)}</g>`;
		}).join(""), extra);
	const line = (d, width = 2) => `<path d="${d}" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;
	const all = (target, value) => [value, ...acts.filter((a) => a.act === "change" && a.to === target).map((a) => a.value)];

	// Every part returns its height and its drawing, with its top left corner at 0,0 and W wide.
	let k1 = 1; // how much bigger than its smallest comfortable size everything is drawn
	const make = {
		table({ id: p, name, columns, rows }) {
			const chars = columns.map((c, j) => Math.max(c.length * 0.75, longest(rows.flatMap((r, k) => all(`${p}.r${k}c${j}`, r[j])))));
			const gap = 52, size = fit(42 * k1, chars.reduce((a, b) => a + b, 0), W - gap * (columns.length - 1), MONO);
			const spare = Math.min(90, (W - chars.reduce((n, c) => n + c * size * MONO, 0)) / columns.length - gap);
			const X = chars.map((_, j) => chars.slice(0, j).reduce((n, c) => n + c * size * MONO + gap + Math.max(0, spare), 0)), step = 76 * k1;
			return { h: 134 + rows.length * step - 20, svg:
				paint(`${p}.name`, "ink", p, p, text(0, 34, name ?? "", 44, bold), { edge: true }) +
				columns.map((c, j) => paint(`${p}.h${j}`, "dim", null, p, text(X[j], 98, c, 34))).join("") +
				paint(`${p}.edge`, "hair", p, p, line(`M0 122H${W}`), { edge: true }) +
				rows.map((r, k) => group(`${p}.r${k}`, 0, 134 + k * step, r.map((c, j) =>
					group(`${p}.r${k}c${j}`, X[j], 0, word(`${p}.r${k}c${j}`, p, 0, step * 0.5 + size * 0.35, c, size, mono, { row: `${p}.r${k}` }), `${p}.r${k}c${j}`)).join(""), `${p}.r${k}`)).join("") };
		},
		code({ id: p, lines }) {
			const size = fit(40 * k1, longest(lines.flatMap((l, k) => all(`${p}.l${k}`, l))), W - 36, MONO), step = size * (1.35 + k1 * 0.25);
			return { h: lines.length * step, svg:
				paint(`${p}.edge`, "hair", p, p, line(`M1 0V${lines.length * step}`), { edge: true }) +
				lines.map((l, k) => group(`${p}.l${k}`, 36, k * step, word(`${p}.l${k}`, p, 0, step * 0.5 + size * 0.35, l, size, mono, { quiet: /^\s*(--|#|\/\/)/.test(l) }), `${p}.l${k}`)).join("") };
		},
		steps({ id: p, items }) {
			const size = fit(42 * k1, longest(items.flatMap((s, k) => all(`${p}.i${k}`, s))), W - 78, SANS), step = 82 * k1, indent = items.length > 1 ? 78 : 0; // a list of one needs no number
			return { h: items.length * step - 22, svg: items.map((s, k) => group(`${p}.i${k}`, 0, k * step,
				paint(`${p}.n${k}`, "dim", p, p, text(0, 44, indent ? k + 1 : "", size * 0.86, mono), { edge: true, own: `${p}.i${k}` }) + word(`${p}.i${k}`, p, indent, 44, s, size, ""), `${p}.i${k}`)).join("") };
		},
		bars({ id: p, items }) {
			const most = Math.max(...items.map((b) => b.value)), step = 124 * k1, size = 36 * k1 ** 0.5;
			return { h: items.length * step - 40, svg: items.map((b, k) => {
				const to = `${p}.i${k}`;
				base[id(`${to}.bar`)] = { x: 0, y: 72, sx: 0.001, o: 1 };
				moves.push([hidden.has(to) || hidden.has(p) ? acts.find((a) => a.act === "show" && (a.to === to || a.to === p)).t : here - 0.1, id(`${to}.bar`), { sx: 1 }, 0.7, "out"]);
				return group(to, 0, k * step, word(to, p, 0, 42, b.label, size, "") +
					paint(`${to}.v`, "ink", to, p, text(W, 42, `${b.value.toLocaleString("en")} ${b.unit ?? ""}`, size, mono + ' text-anchor="end"')) +
					paint(`${to}.b`, "ink", to, p, `<g id="${id(`${to}.bar`)}"><rect width="${Math.max(8, (b.value / most) * W)}" height="${12 * k1}" fill="currentColor"/></g>`), to);
			}).join("") };
		},
		pair({ id: p, left, right }) {
			const wide = W / 2 - 24, row = 66 * k1, size = fit(36 * k1, longest([...left.points, ...right.points]), wide, SANS), head = fit(42 * k1, longest([left.title, right.title]), wide, SANS);
			return { h: 92 + Math.max(left.points.length, right.points.length) * row, svg: [["left", left, 0], ["right", right, W / 2 + 24]].map(([side, { title, points }, x]) => {
				const to = `${p}.${side}`;
				return group(to, x, 0, paint(`${to}.name`, "ink", to, p, text(0, 34, title, head, bold), { edge: true }) + paint(`${to}.edge`, "hair", to, p, line(`M0 66H${wide}`), { edge: true }) +
					points.map((s, k) => paint(`${to}.p${k}`, "ink", to, p, text(0, 66 + row * (k + 0.5) + size * 0.35 + 8, s, size), { inside: true })).join(""), to);
			}).join("") };
		},
		flow({ id: p, nodes, links = [] }) {
			// Rows follow the arrows: a node sits below everything that leads to it. In a circle, the link back to an earlier node doesn't count.
			const place = (n) => nodes.findIndex((x) => x.id === n), leads = (a, b, seen = []) => a === b || links.some((l) => l[0] === a && !seen.includes(l[1]) && leads(l[1], b, [...seen, l[1]]));
			const down = links.filter(([a, b]) => place(a) < place(b) || !leads(b, a)), row = {}, walk = (n) => (row[n] ??= 1 + Math.max(-1, ...down.filter((l) => l[1] === n).map((l) => walk(l[0]))));
			nodes.forEach((n) => walk(n.id));
			const wide = (n, size) => longest(all(`${p}.${n.id}`, n.text)) * size * SANS;
			const order = [...nodes].sort((a, b) => row[a.id] - row[b.id]), chain = links.length === nodes.length - 1 && new Set(Object.values(row)).size === nodes.length;
			const flat = links.length ? scene.parts.length > 1 && chain && nodes.length < 4 && order.reduce((n, x) => n + wide(x, 40), 0) + (nodes.length - 1) * 110 <= W : nodes.length < 4;
			const at = {}; let size = 44 * k1, h;
			if (flat) {
				size = 40;
				const free = (W - order.reduce((n, x) => n + wide(x, size), 0)) / Math.max(1, nodes.length - 1);
				order.reduce((x, n) => ((at[n.id] = { x: x + wide(n, size) / 2, y: 30, w: wide(n, size) }), x + wide(n, size) + free), 0);
				h = 60;
			} else {
				const rows = Object.groupBy(order, (n) => row[n.id]), step = 126 * k1;
				for (const r of Object.values(rows)) size = Math.min(size, ...r.map((n) => fit(44 * k1, longest(all(`${p}.${n.id}`, n.text)), W / r.length - 24, SANS)));
				Object.values(rows).forEach((r, k) => r.forEach((n, j) => (at[n.id] = { x: (W / r.length) * (j + 0.5), y: 30 + k * step, w: wide(n, size) })));
				h = (Object.keys(rows).length - 1) * step + 60;
			}
			const arrow = ([from, to]) => {
				const a = at[from], b = at[to];
				const [x1, y1, x2, y2] = flat ? [a.x + a.w / 2 + 14, 30, b.x - b.w / 2 - 14, 30] : row[to] > row[from] ? [a.x, a.y + 36 * k1, b.x, b.y - 36 * k1] : [a.x, a.y - 36 * k1, b.x, b.y + 36 * k1];
				const turn = Math.atan2(y2 - y1, x2 - x1), tip = (d) => `${(x2 - 14 * Math.cos(turn + d)).toFixed(1)} ${(y2 - 14 * Math.sin(turn + d)).toFixed(1)}`;
				const skip = !flat && Math.abs(row[to] - row[from]) > 1;
				return line((skip ? `M${W - 60} ${a.y}H${W - 20}V${b.y}H${W - 60}M${W - 48} ${b.y - 7}L${W - 60} ${b.y}L${W - 48} ${b.y + 7}` : `M${x1.toFixed(1)} ${y1.toFixed(1)}L${x2.toFixed(1)} ${y2.toFixed(1)}`) + (skip ? "" : `M${tip(0.5)}L${x2.toFixed(1)} ${y2.toFixed(1)}L${tip(-0.5)}`), 2.5);
			};
			return { h, svg: links.map((l, k) => {
				const late = l.map((n) => `${p}.${n}`).filter((n) => hidden.has(n));
				const svg = group(`${p}.k${k}`, 0, 0, paint(`${p}.a${k}`, "hair", links.filter((x) => x[1] === l[1]).length > 1 ? null : `${p}.${l[1]}`, p, arrow(l)));
				if (late.length) {
					base[id(`${p}.k${k}`)].o = 0;
					moves.push([Math.max(...late.map((n) => acts.find((a) => a.act === "show" && a.to === n).t)), id(`${p}.k${k}`), { o: 1 }, 0.35, "out"]);
				}
				return svg;
			}).join("") + nodes.map((n) => group(`${p}.${n.id}`, at[n.id].x, at[n.id].y, word(`${p}.${n.id}`, p, 0, size * 0.35, n.text, size, mid + ' font-weight="500"'), `${p}.${n.id}`)).join("") };
		},
	};

	// Stack the parts, centred. Draw them as big as the height allows; shrink only when the smallest size would not fit.
	let drawn, tall;
	const before = [moves, painted, leaves].map((a) => [a, a.length]);
	for (k1 = 1.5; ; k1 -= 0.1) {
		for (const [a, n] of before) a.length = n;
		drawn = scene.parts.map((p) => ({ p, ...make[p.kind](p) }));
		tall = drawn.reduce((n, d) => n + d.h, 0) + GAP * (drawn.length - 1);
		if (k1 < 1.05 || tall <= (BOTTOM - TOP) * 0.92) break;
	}
	const s = Math.min(1, (BOTTOM - TOP) / tall);
	let y = TOP + (BOTTOM - TOP - tall * s) / 2;
	const svg = drawn.map((d, k) => {
		const part = group(d.p.id, 0, 0, d.svg, d.p.id), stack = id(`at${k}`);
		base[stack] = { x: L + (W - W * s) / 2, y, s, o: i ? 0 : 1 };
		if (i) (base[stack].y += 26, moves.push([here - 0.2 + k * 0.07, stack, { y, o: 1 }, 0.4, "out"]));
		y += (d.h + GAP) * s;
		return `<g id="${stack}">${part}</g>`;
	}).join("");

	// Moves: show, hide and change act on one piece. Focus and fail last until the next mark.
	for (const { act, to, t } of acts) {
		if (act === "show" && hidden.has(to)) ((base[id(to)].y += 18), moves.push([t - 0.08, id(to), { o: 1, y: base[id(to)].y - 18 }, 0.4, "out"]), hidden.delete(to));
		if (act === "hide") moves.push([t - 0.05, id(to), { o: 0 }, 0.25, "line"]);
	}
	const turn = {};
	for (const a of acts.filter((a) => a.act === "change")) {
		const n = (turn[a.to] = (turn[a.to] ?? 0) + 1), old = id(`${a.to}~${n - 1}`), now = id(`${a.to}~${n}`);
		base[now].y = 16;
		moves.push([a.t - 0.05, old, { o: 0, y: -16 }, 0.2, "line"], [a.t + 0.08, now, { o: 1, y: 0 }, 0.3, "out"]);
	}
	const last = {};
	for (const mark of marks) {
		const of = (...kinds) => acts.filter((a) => a.mark === mark && kinds.includes(a.act)).map((a) => a.to);
		const bad = of("fail"), lit = of("focus", "change").filter((x) => !bad.includes(x)), any = [...lit, ...bad], fresh = of("show");
		const rowOf = (x) => x.match(/^(.+\.r\d+)c\d+$/)?.[1] ?? x;
		for (const v of leaves) {
			const on = (list) => Boolean(v.target && (v.inside ? false : list.includes(v.target) || (v.row && list.includes(v.row)) || (v.own && list.includes(v.own))));
			const b = on(bad) && !(on(lit) && !bad.includes(v.target)), f = !b && on(lit);
			const near = any.includes(v.part) || fresh.includes(v.part) || (v.inside && any.includes(v.target)) || (v.row && any.some((x) => rowOf(x) === v.row));
			const want = { f: +f, b: +b, d: +(any.length > 0 && !f && !b && !near) }, had = last[v.name] ?? { f: 0, b: 0, d: 0 };
			if (want.f !== had.f || want.b !== had.b || want.d !== had.d) moves.push([at(mark) - 0.05, v.name, want, 0.22, "out"]);
			last[v.name] = want;
		}
	}

	base[id("all")] = { o: i ? 0 : 1 };
	if (i) moves.push([here - 0.2, id("all"), { o: 1 }, 0.1, "line"]);
	if (timeline.scenes[i + 1]) moves.push([timeline.scenes[i + 1].start - 0.38, id("all"), { o: 0 }, 0.16, "line"]);
	return `<g id="${id("all")}">${text(L, 150, scene.title, 40, 'fill="rgb(141,141,141)" font-weight="500"')}${svg}</g>`;
}

const svg = `<g id="cam" stroke="none" fill="currentColor" font-weight="450">${story.map(drawScene).join("")}</g>`;
document.querySelector("#stage svg").innerHTML = svg;

const mix = (a, b, k) => a.map((v, n) => v + (b[n] - v) * k), roles = { ink, dim, hair };
function draw(now, _, $) {
	story.forEach((_, i) => ($(`s${i}.all`).style.display = now[`s${i}.all`].o > 0.001 ? "" : "none"));
	for (const { name, role, scene } of painted) {
		if (now[`s${scene}.all`].o <= 0.001) continue;
		const v = now[name], from = role === "ink" ? mix(ink, dim, v.d) : roles[role];
		$(name).style.color = `rgb(${mix(mix(from, accent, v.f), error, v.b).map(Math.round)})`;
	}
}
