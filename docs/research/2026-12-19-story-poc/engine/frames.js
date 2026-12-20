// The frames of a story as SVG text, for engine/film to draw. Runs inside the film page, after the drawing code.
// The page is only asked where the caption's words are; everything else is worked out without touching it, which is what makes this fast.
const tree = (el) => {
	if (!el.id || el.tagName !== "g") {
		// Nothing in here ever moves, so its text is made once.
		if (!el.querySelector("g[id]")) return { still: el.outerHTML.replace(/ xmlns="[^"]*"/g, "").replace(/class="m"/g, 'font-family="Geist Mono"') };
	}
	const own = [...el.attributes].filter((a) => !["id", "style", "transform"].includes(a.name) || (a.name === "transform" && !el.id)).map((a) => ` ${a.name}="${a.value}"`).join("");
	return { id: el.id, own, kids: [...el.children].map(tree) };
};
const root = tree($("cam")), styles = new Map(), styleOf = (id) => styles.get(id) ?? (styles.set(id, { style: {} }), styles.get(id));
const round = (n) => Math.round(n * 1000) / 1000;

// Like state(t), for moments that only go forward: moves that are over are applied once and forgotten.
const settled = structuredClone(base), waiting = [...steps];
function forward(t) {
	while (waiting.length && waiting[0].at + waiting[0].seconds <= t) { const { who, values } = waiting.shift(); Object.assign(settled[who], values); }
	const now = Object.create(settled);
	for (const { at, who, values, seconds, kind } of waiting) {
		if (at > t) break;
		if (!Object.hasOwn(now, who)) now[who] = { ...settled[who] };
		const k = ease[kind](Math.min(1, (t - at) / seconds));
		for (const [key, to] of Object.entries(values)) { const from = now[who][key] ?? { s: 1, sx: 1, sy: 1, o: 1 }[key] ?? 0; now[who][key] = from + (to - from) * k; }
	}
	return now;
}

function write(node, now) {
	if (node.still !== undefined) return node.still;
	const v = now[node.id] ?? {}, { display, color, fillOpacity } = styles.get(node.id)?.style ?? {}, o = v.o ?? 1;
	if (display === "none" || o <= 0 || fillOpacity === 0) return "";
	let inside = "";
	for (const k of node.kids) inside += write(k, now);
	if (!inside) return "";
	const x = round(v.x ?? 0), y = round(v.y ?? 0), sx = (v.s ?? 1) * (v.sx ?? 1), sy = (v.s ?? 1) * (v.sy ?? 1);
	const place = node.id === "cam" ? "" : (x || y ? `translate(${x} ${y})` : "") + (v.r ? `rotate(${v.r})` : "") + (sx !== 1 || sy !== 1 ? `scale(${sx} ${sy})` : "");
	return `<g${node.own}${place && ` transform="${place}"`}${o < 1 ? ` opacity="${round(o)}"` : ""}${color ? ` color="${color}"` : ""}${fillOpacity !== undefined && fillOpacity < 1 ? ` fill-opacity="${round(fillOpacity)}"` : ""}>${inside}</g>`;
}

// The browser breaks the caption into lines. It is asked once per sentence where each word landed.
let sentence, spots;
function words() {
	const el = $("caption");
	if (el.firstChild !== sentence) {
		sentence = el.firstChild;
		const { fontSize, letterSpacing } = getComputedStyle(el), pen = document.createElement("canvas").getContext("2d"), range = document.createRange();
		pen.font = `500 ${fontSize} Geist`;
		const { fontBoundingBoxAscent: up, fontBoundingBoxDescent: down } = pen.measureText("x");
		spots = [...el.children].map((s) => {
			range.selectNodeContents(s);
			const r = range.getBoundingClientRect();
			return `<text x="${round(r.x)}" y="${round(r.y + (r.height - up - down) / 2 + up)}" font-family="Geist Caption" font-size="${parseFloat(fontSize)}" letter-spacing="${parseFloat(letterSpacing)}" font-weight="500" fill="#`;
		});
	}
	return [...el.children].map((s, i) => `${spots[i]}${s.className ? "e6e6e6" : "8d8d8d"}">${esc(s.textContent)}</text>`).join("");
}

// One line per frame that differs from the one before: its number, a tab, its SVG.
window.frames = (total, fps) => {
	const busy = new Uint8Array(total + 1), list = [];
	for (const { at, seconds } of steps) busy.fill(1, Math.max(0, Math.floor(at * fps)), Math.min(total, Math.ceil((at + seconds) * fps) + 2));
	for (const { think } of timeline.scenes) if (think) busy.fill(1, Math.floor(think[0] * fps), Math.min(total, Math.ceil(think[1] * fps) + 2));
	let before;
	for (let f = 0; f < total; f++) {
		const t = f / fps;
		caption(t);
		const said = words();
		if (f && !busy[f] && said === before) continue;
		before = said;
		const now = forward(t), guess = Number($("think").style.transform.slice(7, -1));
		draw(now, now, styleOf);
		list.push(`${f}\t<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920" viewBox="0 0 1080 1920"><g font-family="Geist" color="#e6e6e6" stroke-linejoin="round" stroke-linecap="round" xml:space="preserve">${write(root, now)}${said}${guess > 0 ? `<rect x="${540 - 188 * guess}" y="1782" width="${376 * guess}" height="8" rx="4" fill="#e6e6e6"/>` : ""}</g></svg>`);
	}
	return list.join("\n");
};
