// Eight ready-made parts (table, code, flow, steps, bars, pair, count, tree) that draw any story from its data.
// The accent fills only what the voice is explaining right now; everything else goes grey until the next mark.
const L = 100, R = 980, W = R - L, TOP = 210, BOTTOM = 1450, GAP = 64;
const base = { cam: { x: 540, y: 740, s: 1 } }, moves = [], check = null;
const painted = [];

// Each role is a colour at rest, when something else is explained, when it is explained, and when it fails.
const rgb = (hex) => hex.match(/\w\w/g).map((h) => parseInt(h, 16));
const paper = "141414", accent = "ffd45e", error = "ff7a6b", dark = "141414";
const roles = Object.fromEntries(Object.entries({
	ink: ["e6e6e6", "8d8d8d", accent, error],
	on: ["e6e6e6", "8d8d8d", accent, error], // text on a card: turns dark when its own card is filled
	soft: ["8d8d8d", "707070", accent, error],
	card: ["303030", "222222", accent, error],
	slab: ["202020", "1c1c1c", "202020", "202020"],
	edge: ["202020", "1c1c1c", accent, error], // the outline of a slab
	pill: [accent, accent, accent, error], // not visible until it is lit
	bar: ["484848", "343434", accent, error], // text that doesn't matter
	link: ["4a4a4a", "343434", accent, error],
	badge: ["484848", "343434", dark, dark],
	mass: ["e6e6e6", "5c5c5c", accent, error],
	hero: [accent, "8d8d8d", accent, error],
}).map(([k, v]) => [k, v.map(rgb)]));
const onCard = rgb(dark);

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt()};`);
const MONO = 0.6, SANS = 0.56, BOLD = 0.6; // how wide a letter is, as a share of the font size
const fit = (size, chars, width, em) => Math.min(size, width / (Math.max(1, chars) * em));
const longest = (list) => Math.max(0, ...list.map((s) => String(s).length));

// The names a move can point at inside a part, besides the part itself.
const pieces = {
	table: () => [],
	code: (p) => p.lines.map((_, k) => `l${k}`),
	steps: (p) => p.items.map((_, k) => `i${k}`),
	bars: (p) => p.items.map((_, k) => `i${k}`),
	flow: (p) => p.nodes.map((n) => n.id),
	pair: () => ["left", "right"],
	count: () => [],
	tree: () => [],
};

function drawScene(scene, i) {
	const here = timeline.scenes[i].start, at = (mark) => timeline.marks[`s${i}${mark}`], id = (name) => `s${i}.${name}`;
	const marks = [...new Set(scene.moves.map((m) => m[0]))].sort((a, b) => at(a) - at(b));
	const acts = scene.moves.map(([mark, act, to, value]) => ({ mark, act, to, value, t: at(mark) })).sort((a, b) => a.t - b.t);
	// Anything with a "show" move starts hidden. If that would leave the screen empty, the first one to come is there from the start.
	const hidden = new Set(acts.filter((a) => a.act === "show").map((a) => a.to));
	if (scene.parts.every((p) => hidden.has(p.id) || (pieces[p.kind](p).length && pieces[p.kind](p).every((x) => hidden.has(`${p.id}.${x}`))))) {
		const first = acts.find((a) => a.act === "show").to;
		hidden.delete(first);
		hidden.delete(first.split(".")[0]);
	}
	const shownAt = (...names) => Math.max(here - 0.1, ...names.filter((n) => hidden.has(n)).map((n) => acts.find((a) => a.act === "show" && a.to === n).t));

	const leaves = [];
	// "target" is what a move can point at.
	const group = (name, x, y, inside, target) => {
		base[id(name)] = { x, y, o: target && hidden.has(target) ? 0 : 1 };
		return `<g id="${id(name)}">${inside}</g>`;
	};
	// f: explained, b: failing, d: in the background, k: its own card is filled.
	// row: the row a cell belongs to. sweep: also lights up, one after another, when the whole part does.
	const paint = (name, role, target, part, inside, more = {}) => {
		base[id(name)] = { x: 0, y: 0, o: 1, f: 0, b: 0, d: 0, k: 0 };
		painted.push({ name: id(name), role, scene: i });
		leaves.push({ name: id(name), target, part, ...more });
		return `<g id="${id(name)}">${inside}</g>`;
	};
	const text = (x, y, s, size, more = "") => `<text x="${x}" y="${y}" font-size="${size.toFixed(1)}" ${more}>${esc(s)}</text>`;
	const mono = 'class="m"', bold = 'font-weight="650"', mid = 'text-anchor="middle"';
	const box = (x, y, w, h, r = 16) => `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="${Math.min(r, h / 2)}" fill="currentColor"/>`;
	const frame = (w, h) => `<rect x="2.5" y="2.5" width="${w - 5}" height="${h.toFixed(1) - 5}" rx="18" fill="none" stroke="currentColor" stroke-width="5"/>`;
	const slab = (name, w, h, target) => paint(`${name}.slab`, "slab", null, name.split(".")[0], box(0, 0, w, h, 20)) + paint(`${name}.edge`, "edge", target, name.split(".")[0], frame(w, h));
	const line = (d, width = 6) => `<path d="${d}" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;
	const icon = (name, x, y, size) => `<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${(size / 24).toFixed(3)})" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${icons[name]}</g>`;
	const all = (target, value) => [value, ...acts.filter((a) => a.act === "change" && a.to === target).map((a) => a.value)];
	const touched = (target) => acts.some((a) => a.to === target);
	// Words a "change" move can replace: every version is drawn, one is visible.
	const word = (target, part, x, y, s, size, more, extra, role = "on") =>
		paint(target + "~", role, target, part, all(target, s).map((v, n) => {
			base[id(`${target}~${n}`)] = { x: 0, y: 0, o: n ? 0 : 1 };
			return `<g id="${id(`${target}~${n}`)}">${text(x, y, v, size, more)}</g>`;
		}).join(""), extra);
	// A dot that runs along a line and arrives when the thing at its end is explained.
	const runner = (name, points, part, target) => acts.filter((a) => (a.act === "focus" || a.act === "fail") && (a.to === target || a.to === part)).slice(0, 1).map((a) => {
		const long = points.slice(1).map(([x, y], k) => Math.hypot(x - points[k][0], y - points[k][1])), sum = long.reduce((x, y) => x + y, 0);
		let t = Math.max(shownAt(part, target), a.t - 0.5);
		base[id(name)] = { x: points[0][0], y: points[0][1], o: 0 };
		moves.push([t, id(name), { o: 1 }, 0.05, "line"]);
		long.forEach((d, k) => (moves.push([t, id(name), { x: points[k + 1][0], y: points[k + 1][1] }, (0.45 * d) / sum, "line"]), (t += (0.45 * d) / sum)));
		moves.push([t, id(name), { o: 0 }, 0.15, "line"]);
		return `<g id="${id(name)}"><circle r="13" fill="rgb(${rgb(a.act === "fail" ? error : accent)})"/></g>`;
	}).join("");

	// Every part returns its height and its drawing, with its top left corner at 0,0 and W wide.
	let k1 = 1; // how much bigger than its smallest comfortable size everything is drawn
	const make = {
		table({ id: p, name, columns, rows }) {
			// Rows that no move points at are drawn as grey bars, so only the text that matters is left to read.
			const cells = (r, k) => [`${p}.r${k}`, ...r.map((_, j) => `${p}.r${k}c${j}`)], matters = rows.map((r, k) => cells(r, k).some(touched)), ghosts = matters.some(Boolean);
			const real = rows.map((r, k) => [r, k]).filter(([, k]) => !ghosts || matters[k]);
			const chars = columns.map((c, j) => Math.max(c.length * 0.75, 2, longest(real.flatMap(([r, k]) => all(`${p}.r${k}c${j}`, r[j])))));
			const pad = 40, gap = 48, inner = W - 2 * pad, sum = chars.reduce((a, b) => a + b, 0), size = fit(46 * k1, sum, inner - gap * (columns.length - 1), MONO);
			const spare = Math.max(0, Math.min(150, (inner - sum * size * MONO) / columns.length - gap));
			const X = chars.map((_, j) => pad + chars.slice(0, j).reduce((n, c) => n + c * size * MONO + gap + spare, 0)), step = 88 * k1, top = name ? 66 : 0, head = 74;
			const h = head + rows.length * step + 14;
			return { h: top + h, svg:
				(name ? paint(`${p}.name`, "ink", p, p, text(4, 38, name, fit(44, name.length, W, BOLD), bold)) : "") +
				group(`${p}.body`, 0, top, slab(p, W, h, p) +
				columns.map((c, j) => paint(`${p}.h${j}`, "soft", null, p, text(X[j], 50, c, 34))).join("") +
				rows.map((r, k) => group(`${p}.r${k}`, 0, head + k * step, paint(`${p}.r${k}.card`, "pill", `${p}.r${k}`, p, box(14, 0, W - 28, step - 6)) + r.map((c, j) => {
					const to = `${p}.r${k}c${j}`, wide = longest(all(to, c)) * size * MONO;
					if (ghosts && !matters[k]) return paint(`${to}.bar`, "bar", null, p, box(X[j], step / 2 - 3 - size * 0.26, Math.min(chars[j], Math.max(1.5, String(c).length * 0.9)) * size * MONO, size * 0.52, 99), { sweep: k, lit: true });
					return group(to, 0, 0, paint(`${to}.pill`, "pill", to, p, box(X[j] - 16, 5, wide + 32, step - 16, 12), { row: `${p}.r${k}` }) +
						word(to, p, X[j], step / 2 - 3 + size * 0.35, c, size, mono, { row: `${p}.r${k}`, sweep: k }), to);
				}).join(""), `${p}.r${k}`)).join("")) };
		},
		code({ id: p, lines }) {
			const size = fit(42 * k1, longest(lines.flatMap((l, k) => all(`${p}.l${k}`, l))), W - 84, MONO), step = size * 1.75, h = lines.length * step + 48;
			return { h, svg: slab(p, W, h, p) + lines.map((l, k) => group(`${p}.l${k}`, 0, 24 + k * step, paint(`${p}.l${k}.card`, "pill", `${p}.l${k}`, p, box(14, 2, W - 28, step - 4, 12)) +
				word(`${p}.l${k}`, p, 42, step * 0.5 + size * 0.34, l, size, mono, {}, /^\s*(--|#|\/\/)/.test(l) ? "soft" : "on"), `${p}.l${k}`)).join("") };
		},
		steps({ id: p, items }) {
			const step = 116 * k1, tall = step - 16, r = 30 * k1, left = items.length > 1 ? 30 + r * 2 + 26 : 34, // a list of one needs no number
				 size = fit(42 * k1, longest(items.flatMap((s, k) => all(`${p}.i${k}`, s))), W - left - 30, SANS);
			return { h: items.length * step - 16, svg: items.map((s, k) => {
				const to = `${p}.i${k}`;
				return group(to, 0, k * step, paint(`${to}.card`, "card", to, p, box(0, 0, W, tall, 20)) +
					(items.length < 2 ? "" : paint(`${to}.badge`, "badge", to, p, `<circle cx="${30 + r}" cy="${tall / 2}" r="${r}" fill="currentColor"/>`) + paint(`${to}.n`, "ink", to, p, text(30 + r, tall / 2 + r * 0.42, k + 1, r * 1.2, mid + " " + bold), { sweep: k, lit: true })) +
					word(to, p, left, tall / 2 + size * 0.35, s, size, 'font-weight="500"'), to);
			}).join("") };
		},
		bars({ id: p, items }) {
			const most = Math.max(...items.map((b) => b.value)), thick = 58 * k1, step = thick + 60 * k1 ** 0.5 + 44, value = (b) => `${b.value.toLocaleString("en")} ${b.unit ?? ""}`.trim();
			const size = fit(42 * k1 ** 0.5, Math.max(...items.map((b, k) => longest(all(`${p}.i${k}`, b.label)) + value(b).length * 1.1)), W - 40, SANS), top = size + 22;
			return { h: items.length * step - 44, svg: items.map((b, k) => {
				const to = `${p}.i${k}`, wide = Math.max(16, (b.value / most) * W);
				base[id(`${to}.bar`)] = { x: 0, y: top, sx: 0.001, o: 1 };
				moves.push([shownAt(p, to) + k * 0.15, id(`${to}.bar`), { sx: 1 }, 0.8, "out"]);
				return group(to, 0, k * step, word(to, p, 2, size * 0.8, b.label, size, 'font-weight="500"', {}, "ink") + paint(`${to}.v`, "ink", to, p, text(W, size * 0.8, value(b), size, `text-anchor="end" ${bold}`)) +
					paint(`${to}.track`, "slab", null, p, box(0, top, W, thick)) + paint(`${to}.b`, "mass", to, p, `<g id="${id(`${to}.bar`)}">${box(0, 0, wide, thick)}</g>`, { sweep: k, lit: true }), to);
			}).join("") };
		},
		pair({ id: p, left, right }) {
			const wide = W / 2 - 14, row = 72 * k1, size = fit(40 * k1, longest([...left.points, ...right.points]), wide - 60, SANS), head = 100 * k1, named = [left, right].some((s) => icons[s.icon]), sign2 = 46 * Math.min(1.4, k1), size2 = fit(44 * k1, longest([left.title, right.title]), wide - 56 - (named ? sign2 + 16 : 0), BOLD);
			const h = head + Math.max(left.points.length, right.points.length) * row + 40;
			return { h, svg: [["left", left, 0], ["right", right, W / 2 + 14]].map(([side, { title, points, icon: sign }, x]) => {
				const to = `${p}.${side}`, from = icons[sign] ? 44 + sign2 : 30;
				return group(to, x, 0, slab(to, wide, h, to) + paint(`${to}.head`, "card", to, p, box(0, 0, wide, head, 20)) +
					paint(`${to}.name`, "on", to, p, (icons[sign] ? icon(sign, 28, head / 2 - sign2 / 2, sign2) : "") + text(from, head / 2 + size2 * 0.35, title, size2, bold)) +
					points.map((s, k) => paint(`${to}.p${k}`, "ink", null, p, text(30, head + 20 + row * (k + 0.5) + size * 0.35, s, size), { inside: to })).join(""), to);
			}).join("") };
		},
		// One number, and what it is out of, drawn to scale.
		count({ id: p, value, label, of, ofLabel }) {
			const n = value.toLocaleString("en"), big = fit(330 * Math.min(1.1, k1), n.length, W * (n.length < 4 ? 0.5 : 1), 0.62), beside = n.length < 4, left = n.length * big * 0.62 + 34, size = fit(58, label.length, beside ? W - left : W, BOLD), top = big * 0.74, under = top + size + 18 + (n.includes(",") ? big * 0.1 : 0);
			let y = beside ? top : under + 16, svg = paint(`${p}.n`, "hero", p, p, text(-big * 0.04, top, n, big, 'font-weight="700" letter-spacing="-.03em"')) + paint(`${p}.l`, "ink", null, p, text(beside ? left : 2, beside ? top - 4 : under, label, size, bold), { inside: p });
			if (of > 0 && of >= value) {
				const per = Math.max(1, 10 ** Math.ceil(Math.log10(of / 10000))), cells = Math.ceil(of / per), H = Math.min(520, 330 * k1), near = Math.max(7, Math.ceil(Math.sqrt((cells * W) / H))), even = Array.from({ length: near }, (_, k) => k + Math.ceil(near * 0.8)).find((k) => k < near * 1.5 && cells % k === 0), cols = cells <= 12 ? cells : (even ?? near), c = Math.min(W / cols, 170), rows = Math.ceil(cells / cols), full = Math.floor(cells / cols), last = cells - full * cols, lit = value / per, hole = Math.min(10, c * 0.22);
				y += 70;
				const area = (count, from = 0) => { // whole rows in one piece, so 10,000 squares stay cheap
					let d = ""; for (let a = from, end = from + count; a < end; ) { const col = a % cols, many = col === 0 && end - a >= cols ? Math.floor((end - a) / cols) : 1, wide = col === 0 && end - a >= cols ? cols : Math.min(end - a, cols - col); d += `M${col * c} ${Math.floor(a / cols) * c}h${wide * c}v${many * c}h${-wide * c}z`; a += wide === cols ? many * cols : wide; }
					return `<path d="${d}" fill="currentColor"/>`;
				};
				const grid = `<pattern id="${id(`${p}.mesh`)}" width="${c}" height="${c}" patternUnits="userSpaceOnUse" patternTransform="translate(${c / 2} ${c / 2})"><path d="M${c / 2} 0V${c}M0 ${c / 2}H${c}" stroke="#${paper}" stroke-width="${hole}"/></pattern><rect x="-${hole}" y="-${hole}" width="${cols * c + 2 * hole}" height="${rows * c + 2 * hole}" fill="url(#${id(`${p}.mesh`)})"/>`;
				const start = c < 30 && lit < cols ? Math.floor(rows * 0.4) * cols + Math.floor(cols * 0.6) : 0;
				svg += group(`${p}.grid`, 0, y, paint(`${p}.cells`, "bar", null, p, area(cells), { inside: p }) + paint(`${p}.lit`, "hero", p, p, area(Math.max(1, Math.round(lit)), Math.min(start, cells - Math.max(1, Math.round(lit))))) + grid);
				if (c < 30 && lit < cols) {
					// Too small to see: a lens shows the same squares bigger.
					const many = lit > 16 ? 1 : Math.max(1, Math.round(lit)), side = Math.ceil(Math.sqrt(many)), x0 = ((start % cols) + Math.max(1, Math.round(lit)) / 2) * c, y0 = (Math.floor(start / cols) + 0.5) * c, s = 92 / side;
					let d = ""; for (let a = 0; a < many; a++) d += box(x0 - 46 + (a % side) * s + 4, y0 - 46 + Math.floor(a / side) * s + 4, s - 8, (s - 8) * (lit < 1 ? Math.max(0.12, lit) : 1), 8);
					svg += group(`${p}.lens`, 0, y, `<circle cx="${x0}" cy="${y0}" r="84" fill="#${paper}"/>` + (lit < 1 ? paint(`${p}.empty`, "bar", null, p, box(x0 - 42, y0 - 42, 84, 84, 8), { inside: p }) : "") + paint(`${p}.seen`, "hero", p, p, `<circle cx="${x0}" cy="${y0}" r="84" fill="none" stroke="currentColor" stroke-width="7"/>` + d));
				}
				y += rows * c;
				const note = `${of.toLocaleString("en")} ${ofLabel ?? ""}`.trim() + (per > 1 ? `, ${per.toLocaleString("en")} per square` : "");
				svg += paint(`${p}.of`, "soft", null, p, text(2, y + 52, note, fit(40, note.length, W, SANS)), { inside: p });
				y += 62;
			}
			return { h: y, svg };
		},
		// Levels from the top down, with one way through them.
		tree({ id: p, levels }) {
			const tall = 150 * k1, gap = 84 * k1, place = [], level = (n) => `${p}.${n.id}`;
			levels.forEach(({ items, on, id: l }, n) => {
				const names = items.map((s, j) => (j === on ? longest(all(`${p}.${l}`, s)) : s.length)), between = 20, free = W - between * (items.length - 1);
				// The box on the way gets more room when its name needs it.
				const want = names.map((c, j) => Math.max(j === on ? 1.25 : 1, 1 + Math.max(0, c - 5) * 0.16)), sum = want.reduce((a, b) => a + b, 0), most = items.length === 1 ? 420 : 300;
				const wide = want.map((w) => Math.min(most * w, (free * w) / sum)), all1 = wide.reduce((a, b) => a + b, 0) + between * (items.length - 1);
				let x = (W - all1) / 2;
				place.push(wide.map((w) => ((x += w + between), { x: x - w - between, w, y: n * (tall + gap) })));
			});
			const centre = (b) => b.x + b.w / 2;
			// Nothing on the way may cross a box, so every box hangs from the nearest one above it.
			let grey = "", way = "", boxes = "";
			levels.forEach(({ items, on }, n) => {
				const to = level(levels[n]);
				place[n].forEach((b, j) => {
					if (n) {
						const up = place[n - 1], a = j === on ? up[levels[n - 1].on] : up[Math.min(up.length - 1, Math.floor((j * up.length) / items.length))], y1 = a.y + tall, half = y1 + gap / 2, points = Math.abs(centre(a) - centre(b)) < 2 ? [[centre(b), y1], [centre(b), b.y]] : [[centre(a), y1], [centre(a), half], [centre(b), half], [centre(b), b.y]], d = points.map(([x, y], m) => `${m ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join("");
						if (j === on) way += paint(`${to}.way`, "link", to, p, line(d, 8), { sweep: n, lit: true }) + runner(`${to}.dot`, points, p, to);
						else grey += paint(`${to}.k${j}`, "slab", null, p, line(d, 5));
					}
					const size = fit(44 * k1, j === on ? longest(all(to, items[j])) : items[j].length, b.w - 28, BOLD), y = tall / 2 + size * 0.35;
					const rows = [0.8, 0.6, 0.72], bars = () => rows.map((r, m) => box(b.w * 0.14, tall * (0.24 + m * 0.2), b.w * 0.72 * r, tall * 0.11, 99)).join("");
					boxes += group(`${to}.b${j}`, b.x, b.y, j === on ? paint(`${to}.card`, "card", to, p, box(0, 0, b.w, tall, 18)) + (items[j] ? word(to, p, b.w / 2, y, items[j], size, mid + " " + bold) : paint(`${to}.bars`, "badge", to, p, bars()))
						: paint(`${to}.card${j}`, "slab", null, p, box(0, 0, b.w, tall, 18)) + paint(`${to}.t${j}`, items[j] ? "soft" : "card", null, p, items[j] ? text(b.w / 2, y, items[j], size, mid + " " + bold) : bars()));
				});
			});
			return { h: levels.length * (tall + gap) - gap, svg: grey + way + boxes };
		},
		flow({ id: p, nodes, links = [] }) {
			// Rows follow the arrows: a node sits below everything that leads to it. In a circle, the link back to an earlier node doesn't count.
			const place = (n) => nodes.findIndex((x) => x.id === n), leads = (a, b, seen = []) => a === b || links.some((l) => l[0] === a && !seen.includes(l[1]) && leads(l[1], b, [...seen, l[1]]));
			const down = links.filter(([a, b]) => place(a) < place(b) || !leads(b, a)), row = {}, walk = (n) => (row[n] ??= 1 + Math.max(-1, ...down.filter((l) => l[1] === n).map((l) => walk(l[0]))));
			nodes.forEach((n) => walk(n.id));
			const order = [...nodes].sort((a, b) => row[a.id] - row[b.id]), count = new Set(Object.values(row)).size, chain = links.length === nodes.length - 1 && count === nodes.length;
			const letters = (n) => longest(all(`${p}.${n.id}`, n.text)), signs = nodes.some((n) => icons[n.icon]);
			// A short chain next to other parts runs left to right.
			const flat = links.length ? scene.parts.length > 1 && chain && nodes.length < 4 && nodes.every((n) => letters(n) * SANS * 36 < (W - (nodes.length - 1) * 80) / nodes.length - 30) : nodes.length < 4;
			const rows = flat ? [order] : Object.values(Object.groupBy(order, (n) => row[n.id])), gapX = flat && links.length ? 80 : 24, gapY = 84 * k1, b = {};
			let y = 0;
			for (const r of rows) {
				const alone = r.length === 1, room = (W - gapX * (r.length - 1)) / r.length, tall = (alone ? 116 : signs ? 176 : 116) * k1;
				const size = Math.min(44 * k1, ...r.map((n) => fit(44 * k1, letters(n), room - 36 - (alone && icons[n.icon] ? 100 : 0), SANS)));
				const wide = alone ? Math.max(400 * Math.max(1.15, k1 * 0.9), letters(r[0]) * size * SANS + 90 + (icons[r[0].icon] ? 80 * k1 : 0)) : room;
				r.forEach((n, j) => (b[n.id] = { x: alone ? (W - Math.min(W, wide)) / 2 : j * (room + gapX), y, w: Math.min(W, wide), h: tall, size, alone }));
				y += tall + gapY;
			}
			const single = Object.values(b).filter((n) => n.alone), same = Math.max(...single.map((n) => n.w));
			for (const n of single) (n.w = same), (n.x = (W - same) / 2);
			const side = Math.min(W + 46, Math.max(...Object.values(b).map((n) => n.x + n.w)) + 60), both = ([from, to]) => links.some((l) => l[0] === to && l[1] === from);
			const way = ([from, to]) => {
				const a = b[from], z = b[to], am = a.x + a.w / 2, zm = z.x + z.w / 2, off = both([from, to]) ? (place(from) < place(to) ? -44 : 44) : 0, far = Math.abs(row[to] - row[from]);
				if (flat) return [[a.x + a.w + 8, a.h / 2], [z.x - 10, z.h / 2]];
				if (far === 1) {
					const falls = row[to] > row[from], y1 = falls ? a.y + a.h + 6 : a.y - 6, y2 = falls ? z.y - 10 : z.y + z.h + 10;
					return Math.abs(am - zm) < 2 ? [[am + off, y1], [zm + off, y2]] : [[am + off, y1], [am + off, (y1 + y2) / 2], [zm + off, (y1 + y2) / 2], [zm + off, y2]];
				}
				return [[a.x + a.w + 6, a.y + a.h / 2], [side, a.y + a.h / 2], [side, z.y + z.h / 2 + (far ? 0 : 20)], [z.x + z.w + 10, z.y + z.h / 2 + (far ? 0 : 20)]];
			};
			return { h: y - gapY, svg: links.map((l, k) => {
				const points = way(l), [x1, y1] = points.at(-2), [x2, y2] = points.at(-1), turn = Math.atan2(y2 - y1, x2 - x1), tip = (d) => `${(x2 - 20 * Math.cos(turn + d)).toFixed(1)} ${(y2 - 20 * Math.sin(turn + d)).toFixed(1)}`;
				const d = points.map(([x, y], m) => `${m ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join("") + `M${tip(0.6)}L${x2.toFixed(1)} ${y2.toFixed(1)}L${tip(-0.6)}`;
				const only = links.filter((x) => x[1] === l[1]).length === 1, to = only ? `${p}.${l[1]}` : null, ends = l.map((n) => `${p}.${n}`);
				const svg = group(`${p}.k${k}`, 0, 0, paint(`${p}.a${k}`, "link", to, p, line(d), { sweep: k, lit: true }) + (only ? runner(`${p}.d${k}`, points, p, to) : ""));
				if (ends.some((n) => hidden.has(n))) {
					base[id(`${p}.k${k}`)].o = 0;
					moves.push([shownAt(...ends), id(`${p}.k${k}`), { o: 1 }, 0.35, "out"]);
				}
				return svg;
			}).join("") + nodes.map((n) => {
				const to = `${p}.${n.id}`, { x, y, w, h, size, alone } = b[n.id], sign = icons[n.icon], s = (alone ? 56 : 62) * k1, run = letters(n) * size * SANS;
				// One node in a row: icon and name side by side. Several: icon above the name.
				const from = (w - run - s - 26) / 2;
				return group(to, x, y, paint(`${to}.card`, "card", to, p, box(0, 0, w, h, 20)) + (sign ? paint(`${to}.icon`, "on", to, p, alone ? icon(n.icon, from, h / 2 - s / 2, s) : icon(n.icon, w / 2 - s / 2, 26 * k1, s)) : "") +
					(alone && sign ? word(to, p, from + s + 26, h / 2 + size * 0.35, n.text, size, 'font-weight="550"') : word(to, p, w / 2, alone || !signs ? h / 2 + size * 0.35 : h - 34 * k1, n.text, size, mid + ' font-weight="550"')), to);
			}).join("") };
		},
	};

	// Stack the parts, centred. Draw them as big as the height allows; shrink only when the smallest size would not fit.
	let drawn, tall;
	const before = [moves, painted, leaves].map((a) => [a, a.length]);
	for (k1 = 2.1; ; k1 -= 0.1) {
		for (const [a, n] of before) a.length = n;
		drawn = scene.parts.map((p) => ({ p, ...make[p.kind](p) }));
		tall = drawn.reduce((n, d) => n + d.h, 0) + GAP * (drawn.length - 1);
		if (k1 < 0.85 || tall <= (BOTTOM - TOP) * 0.96) break;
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
			const own = (list) => Boolean(v.target && (list.includes(v.target) || (v.row && list.includes(v.row))));
			// The whole part is explained or fails: its pieces follow one after another.
			const swept = "sweep" in v && v.target !== v.part, b = own(bad) || (swept && bad.includes(v.part)), f = !b && (own(lit) || Boolean(swept && v.lit && lit.includes(v.part)));
			const near = any.includes(v.part) || fresh.some((x) => x === v.part || x === v.target || x === v.row) || any.includes(v.inside) || (v.row && any.some((x) => rowOf(x) === v.row));
			const want = { f: +f, b: +b, d: +(any.length > 0 && !f && !b && !near), k: +(own(bad) || own(lit)) }, had = last[v.name] ?? { f: 0, b: 0, d: 0, k: 0 };
			if (["f", "b", "d", "k"].some((x) => want[x] !== had[x])) moves.push([at(mark) - 0.05 + (swept && !own(any) && (f || b) ? Math.min(v.sweep * 0.14, 1) : 0), v.name, want, 0.22, "out"]);
			last[v.name] = want;
		}
	}

	base[id("all")] = { o: i ? 0 : 1 };
	if (i) moves.push([here - 0.38, `s${i - 1}.all`, { o: 0 }, 0.16, "line"], [here - 0.2, id("all"), { o: 1 }, 0.1, "line"]);
	return `<g id="${id("all")}">${text(L, 150, scene.title, 40, 'fill="rgb(141,141,141)" font-weight="500"')}${svg}</g>`;
}

const svg = `<g id="cam" stroke="none" fill="currentColor" font-weight="450">${story.map(drawScene).join("")}</g>`;
document.querySelector("#stage svg").innerHTML = svg;

const mix = (a, b, k) => a.map((v, n) => v + (b[n] - v) * k);
function draw(now, _, $) {
	story.forEach((_, i) => ($(`s${i}.all`).style.display = now[`s${i}.all`].o > 0.001 ? "" : "none"));
	for (const { name, role, scene } of painted) {
		if (now[`s${scene}.all`].o <= 0.001) continue;
		const v = now[name], [rest, back, lit, bad] = roles[role], own = role === "on" || role === "soft" ? v.k : 0;
		if (role === "pill") $(name).style.fillOpacity = Math.max(v.f, v.b);
		$(name).style.color = `rgb(${mix(mix(mix(rest, back, v.d), mix(lit, onCard, own), v.f), mix(bad, onCard, own), v.b).map(Math.round)})`;
	}
}
