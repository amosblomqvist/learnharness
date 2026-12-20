// One stage for the whole film: a note on a disk, the save that writes it, and the steps of that save.
// Yellow is what is happening now. Red is what went wrong. Everything else is grey.
const C = { ink: "#e6e6e6", soft: "#8d8d8d", card: "#303030", slab: "#202020", line: "#4a4a4a", acc: "#ffd45e", bad: "#ff7a6b", dark: "#141414" };
export const css = `html,main,#check{background:#141414}body{color:#e6e6e6}#stage svg{stroke:none;font-weight:600}#stage text{white-space:pre;stroke:none}.m{font-family:Geist Mono,monospace;font-weight:500}
#box2{font-weight:500;font-size:calc(62*var(--u))}#caption span{color:#8d8d8d}#caption .said,#caption .now{color:#e6e6e6}
#parts button{background:linear-gradient(#333,#333) content-box;padding:calc(30*var(--u)) 0}#parts i{background:#8d8d8d}
#controls button,#controls #play{background:none;color:#8d8d8d}#controls #play{color:#e6e6e6}:focus-visible{outline-color:#e6e6e6}`;
export const base = { cam: { x: 540, y: 740, s: 1 } };
const g = (id, start, inside) => ((base[id] = start), `<g id="${id}">${inside}</g>`);
const text = (x, y, s, { size = 42, fill = C.ink, at = "start", cls = "", id = "" } = {}) => `<text ${id && `id="${id}"`} x="${x}" y="${y}" font-size="${size}" fill="${fill}" text-anchor="${at}" class="${cls}">${s.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</text>`;
const box = (x, y, w, h, fill, r = 22, more = "") => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" ${more}/>`;
// Icons from Lucide (ISC licence).
const lucide = { database: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5V19A9 3 0 0 0 21 19V5"/><path d="M3 12A9 3 0 0 0 21 12"/>', memory: '<path d="M12 12v-2"/><path d="M12 18v-2"/><path d="M16 12v-2"/><path d="M16 18v-2"/><path d="M2 11h1.5"/><path d="M20 18v-2"/><path d="M20.5 11H22"/><path d="M4 18v-2"/><path d="M8 12v-2"/><path d="M8 18v-2"/><rect x="2" y="6" width="20" height="10" rx="2"/>', cloud: '<path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/>', zap: '<path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/>' };
const icon = (name, x, y, size, color, fill = "none") => `<g transform="translate(${x - size / 2} ${y - size / 2}) scale(${size / 24})" fill="${fill}" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${lucide[name]}</g>`;

// ---- The disks. Only the plugged-in one is on stage; the file on it is drawn once, on top.
const DY = 420;
const diskBox = (id, start, name, pic, more) => g(id, start, box(-440, -250, 880, 500, C.slab, 34, more) + icon(pic, -385, -198, 52, C.soft) + text(-342, -184, name, { size: 40, fill: C.soft }));
const disks = diskBox("real", { x: 540, y: DY }, "your disk", "database", "") + diskBox("fake", { x: 1640, y: DY }, "pretend disk, in memory", "memory", `stroke="${C.acc}" stroke-width="5" stroke-dasharray="18 16"`);
// A file: c picks the text, v is how much of it is written.
const says = ["Call Mum at 6", "Call Mum at 8"];
const file = (id, start, name) => g(id, start, box(-200, -110, 400, 220, C.card, 22) + text(-166, -56, name, { size: 34, fill: C.soft, cls: "m", id: id + "N" }) + `<path d="M-200 -30H200" stroke="${C.slab}" stroke-width="5"/>` +
	text(0, 52, "", { size: 46, at: "middle", id: id + "T" }) + text(0, 52, "empty", { size: 46, at: "middle", fill: C.bad, id: id + "E" }));
const files = file("tmp", { x: 760, y: DY + 30, s: 0, c: 1, v: 0, e: 0, n: 0 }, "note.new") + file("note", { x: 540, y: DY + 30, s: 1.4, c: 0, v: 1, e: 0 }, "note.txt") + g("newTag", { x: 540, y: DY + 30, o: 0 }, "");

// ---- The cable and the save itself.
const SY = 890;
const cable = g("cable", { x: 540, y: SY - 95, sy: 1 }, `<path d="M0 0V-125" stroke="${C.acc}" stroke-width="12" stroke-linecap="round"/>`) + g("plug", { x: 540, y: 688 }, box(-34, -20, 68, 46, C.acc, 10));
const two = (id, start, a, b, dark) => g(id, start, text(-390, -18, a, { size: 44, cls: "m" }) + text(-390, 52, b, { size: 44, cls: "m", fill: dark ?? C.ink }));
const saveCard = g("fn", { x: 540, y: SY }, box(-440, -95, 880, 190, C.slab, 34) + box(-52, -108, 104, 26, C.line, 8)) +
	g("press", { x: 540, y: SY, o: 1 }, text(0, 16, 'save "Call Mum at 8"', { size: 50, cls: "m", at: "middle" })) +
	g("needHi", { x: 540, y: SY, o: 0 }, box(-408, 8, 400, 62, C.acc, 12)) + two("code", { x: 540, y: SY, o: 0 }, "fn save_note(text: str)", "  needs { Fs }") + g("needInk", { x: 540, y: SY, o: 0 }, text(-390, 52, "  needs { Fs }", { size: 44, cls: "m", fill: C.dark })) +
	g("anyHi", { x: 540, y: SY, o: 0 }, box(-390 + 26.4 * 9 - 2, -18, 26.4 * 4 + 4, 62, C.acc, 10)) + g("any", { x: 540, y: SY, o: 0 }, text(-390, 28, "saveNote(", { size: 44, cls: "m" }) + text(-390 + 26.4 * 13, 28, ", text)", { size: 44, cls: "m" })) + g("anyInk", { x: 540, y: SY, o: 0 }, text(-390 + 26.4 * 9, 28, "disk", { size: 44, cls: "m" })) + g("anyInk2", { x: 540, y: SY, o: 0 }, text(-390 + 26.4 * 9, 28, "disk", { size: 44, cls: "m", fill: C.dark }));

// ---- The steps, and under each what a crash right after it leaves on the disk.
const TY = 1110, RY = 1300;
const track = (p, names, xs, w, left) => names.map((n, i) => g(p + (i + 1), { x: xs[i], y: TY, o: 0 }, box(-w / 2, -52, w, 104, C.card, 20) + text(0, 14, n, { size: 38, at: "middle" })) +
	g(p + (i + 1) + "L", { x: xs[i], y: TY, o: 0 }, box(-w / 2, -52, w, 104, C.acc, 20) + text(0, 14, n, { size: 38, at: "middle", fill: C.dark })) +
	g(p + (i + 1) + "R", { x: xs[i], y: RY, s: 0 }, `<path d="M0 -108V-62" stroke="${C.line}" stroke-width="5"/>` + box(-w / 2, -56, w, 112, left[i] ? C.slab : C.bad, 20) + text(0, 15, left[i] || "empty", { size: 44, at: "middle", fill: left[i] ? C.ink : C.dark }))).join("");
const a3 = [247, 540, 833], b4 = [200, 427, 653, 880];
const steps3 = track("a", ["1  open", "2  clear", "3  write"], a3, 273, ["at 6", "", ""]), steps4 = track("b", ["new file", "write", "flush", "swap"], b4, 207, ["at 6", "at 6", "at 6", "at 8"]);
const gap = g("gap", { x: 687, y: TY, o: 0 }, `<path d="M0 -76V76" stroke="${C.bad}" stroke-width="12" stroke-linecap="round"/>`);
const under = g("under", { x: 540, y: 1418, o: 0 }, text(0, 0, "what a crash leaves behind", { size: 38, fill: C.soft, at: "middle" }));

// ---- What goes wrong: the power, and a network call nobody declared.
const dark = g("night", { x: 540, y: DY, o: 0 }, box(-441, -251, 882, 502, "#0b0b0b", 34)) + g("bolt", { x: 540, y: DY + 20, s: 0 }, icon("zap", 0, 0, 190, C.bad, C.bad));
const net = g("net", { x: 540, y: 1640, o: 1 }, box(-210, -80, 420, 160, C.card, 26) + icon("cloud", -130, 0, 84, C.ink) + text(-60, 16, "send(note)", { size: 40, cls: "m" }) + `<path d="M0 -80V-128" stroke="${C.ink}" stroke-width="12" stroke-linecap="round"/>`) +
	g("netBad", { x: 540, y: 1180, o: 0 }, box(-210, -80, 420, 160, C.bad, 26) + icon("cloud", -130, 0, 84, C.dark) + text(-60, 16, "send(note)", { size: 40, cls: "m", fill: C.dark }) + `<path d="M0 -80V-128" stroke="${C.bad}" stroke-width="12" stroke-linecap="round"/>`) +
	g("wont", { x: 540, y: 1350, s: 0 }, text(0, 0, "won't compile", { size: 54, fill: C.bad, at: "middle" }));

// ---- Why people care: a title card, a thousand crashes, one recheck, two bars.
const cover = g("cName", { x: 540, y: 440, o: 0 }, text(0, 0, "Blood", { size: 190, at: "middle" })) + g("cStars", { x: 540, y: 700, o: 0 }, text(0, 0, "2,500+", { size: 150, at: "middle", fill: C.acc }) + text(0, 78, "stars on GitHub", { size: 50, at: "middle", fill: C.soft })) + g("cNo", { x: 540, y: 960, s: 0 }, box(-290, -62, 580, 124, C.bad, 22) + text(0, 18, "you can't run it yet", { size: 52, at: "middle", fill: C.dark }));
const many = g("many", { x: 100, y: 1050, v: 0, o: 0 }, `<path id="cells" d="" fill="${C.soft}"/>` + text(440, 385, "", { size: 46, at: "middle", id: "manyT" }));
const cells = [...Array(24)].map((_, k) => [k % 8, Math.floor(k / 8)]), at = ([c, r]) => [155 + c * 110, 1085 + r * 82], changed = 10, users = [5, 20];
const funcs = g("funcs", { o: 0 }, cells.map((k) => { const [x, y] = at(k); return box(x - 48, y - 32, 96, 64, C.card, 12); }).join("")) +
	g("fUse", { o: 0 }, users.map((u) => { const [x, y] = at(cells[u]), [a, b] = at(cells[changed]); return `<path d="M${a} ${b}L${x} ${y}" stroke="${C.acc}" stroke-width="5"/>` + box(x - 48, y - 32, 96, 64, "#6b5c2f", 12, `stroke="${C.acc}" stroke-width="5"`); }).join("")) +
	g("fOne", { x: at(cells[changed])[0], y: at(cells[changed])[1], s: 0 }, box(-48, -32, 96, 64, C.acc, 12)) +
	g("ms", { x: 540, y: 1410, o: 0 }, `<text y="0" font-size="110" text-anchor="middle" fill="${C.acc}">32 ms<tspan font-size="42" fill="${C.soft}" dx="26">says the team</tspan></text>`);
const bar = (id, y, name, ms, color) => g(id, { x: 100, y, o: 0 }, text(0, -22, name, { size: 44 }) + text(880, -22, ms + " ms", { size: 44, at: "end" })) + g(id + "B", { x: 100, y, sx: 0 }, box(0, 0, 880 * ms / 280, 74, color, 12));
const bars = bar("bgB", 1130, "bgrep, written in Blood", 201, C.acc) + bar("rgB", 1310, "ripgrep, written in Rust", 280, C.soft);
export const svg = `<g id="cam">${cover}${g("set", { o: 0, y: 70 }, disks + files + cable + saveCard + steps3 + steps4 + gap + under + dark + net + many + funcs + bars)}</g>`;

// ---- The moves.
const m = [], add = (at, who, values, seconds = 0.35, kind = "out") => m.push([at, who, values, seconds, kind]);
const show = (at, ids, s = 0.3) => [ids].flat().forEach((id) => add(at, id, { o: 1 }, s)), hide = (at, ids, s = 0.25) => [ids].flat().forEach((id) => add(at, id, { o: 0 }, s));
const lit = (at, p, k, n) => { for (let i = 1; i <= n; i++) add(at, `${p}${i}L`, { o: i === k ? 1 : 0 }, 0.12); };
const old = (at) => add(at, "note", { c: 0, v: 1, e: 0 }, 0.01, "line");
const clear = (at) => (add(at, "note", { v: 0 }, 0.25), add(at, "note", { e: 1 }, 0.2));
const crash = (at, s = 0.16) => { add(at, "night", { o: 0.9 }, 0.05); add(at, "bolt", { s: 1 }, 0.1, "back"); add(`${at}+${s + 0.12}`, "bolt", { s: 0 }, 0.12, "in"); add(`${at}+${s + 0.16}`, "night", { o: 0 }, 0.2); };
const result = (at, id) => add(at, id, { s: 1 }, 0.32, "back");
// 0 the language nobody can run
add("star-0.5", "cStars", { o: 1 }, 0.3); add("run-0.3", "cNo", { s: 1 }, 0.35, "back"); show("name-0.35", "cName"); hide("lose-0.5", ["cName", "cStars"]); add("lose-0.5", "cNo", { s: 0 }, 0.2, "in"); add("lose-0.3", "set", { o: 1, y: 0 }, 0.5);
// 1 the accident
add("note-0.4", "note", { s: 1.5 }, 0.25); add("note", "note", { s: 1.4 }, 0.4);
show("save-0.5", ["a1", "a2", "a3"]); add("eight-0.2", "fn", { s: 1.02 }, 0.2); add("eight+0.1", "fn", { s: 1 }, 0.3);
lit("a1-0.3", "a", 1, 3); lit("a2-0.3", "a", 2, 3); add("a2", "note", { v: 0 }, 0.45); lit("cut-0.75", "a", 3, 3);
add("cut-0.1", "night", { o: 1 }, 0.06); add("cut-0.1", "bolt", { s: 1 }, 0.16, "back"); lit("cut-0.05", "a", 0, 3); add("file-0.2", "bolt", { s: 0.72 }, 0.5, "both");
// 2 what was left
add("none-0.35", "bolt", { s: 0 }, 0.2, "in"); add("none-0.2", "night", { o: 0 }, 0.35); add("none-0.3", "note", { e: 1 }, 0.1); add("lost-0.2", "note", { s: 1.5 }, 0.2); add("lost+0.1", "note", { s: 1.4 }, 0.35);
// 3 the gap
show("gap-0.5", "gap"); hide("each-0.4", "gap");
for (let i = 1; i <= 3; i++) lit(`each+${(i - 1) * 0.55 - 0.1}`, "a", i, 3); lit("each+1.6", "a", 0, 3);
// 4 the same save in Blood, and the swap of disks
hide("look-0.5", "press"); show("look-0.35", "code"); hide("look-0.5", ["a1", "a2", "a3"]);
show("needs-0.3", ["needHi", "needInk"]); hide("un+0.6", ["needHi", "needInk"]);
add("un-0.2", "cable", { sy: 0.2 }, 0.35, "both"); add("un-0.2", "plug", { y: 772 }, 0.35, "both"); add("un+0.2", "real", { x: -560 }, 0.6, "in"); add("un+0.2", "note", { x: -560 }, 0.6, "in");
add("un+0.85", "note", { x: 1640, c: 0, v: 1, e: 0 }, 0.01, "line"); add("in-0.5", "fake", { x: 540 }, 0.65); add("in-0.5", "note", { x: 540 }, 0.65); add("in+0.2", "cable", { sy: 1 }, 0.3, "back"); add("in+0.2", "plug", { y: 688 }, 0.3, "back");
// 5 crash it on purpose
show("cr1-1.6", ["a1", "a2", "a3"]); show("cr1-0.2", "under");
lit("cr1-0.2", "a", 1, 3); crash("cr1+0.3"); result("cr1+0.6", "a1R"); lit("cr1+0.7", "a", 0, 3);
lit("cr2-0.75", "a", 1, 3); lit("cr2-0.3", "a", 2, 3); clear("cr2-0.25"); crash("cr2+0.3"); result("cr2+0.6", "a2R"); lit("cr2+0.7", "a", 0, 3);
old("cr3-1.25"); lit("cr3-1.1", "a", 1, 3); lit("cr3-0.7", "a", 2, 3); add("cr3-0.7", "note", { v: 0 }, 0.2); lit("cr3-0.3", "a", 3, 3); add("cr3-0.3", "note", { c: 1 }, 0.01); add("cr3-0.25", "note", { v: 1 }, 0.35, "line"); crash("cr3+0.35"); add("cr3+0.42", "note", { v: 0, e: 1 }, 0.01); result("cr3+0.65", "a3R"); lit("cr3+0.75", "a", 0, 3);
// 6 the fix: never touch the old note until the new one is safe
hide("fix-0.4", ["a1", "a2", "a3", "under"]); for (const i of [1, 2, 3]) add("fix-0.4", `a${i}R`, { s: 0 }, 0.2, "in");
old("fix"); add("fix+0.1", "note", { x: 320, s: 1 }, 0.5, "both"); show("fix+0.3", ["b1", "b2", "b3", "b4"]);
lit("tmp-0.3", "b", 1, 4); add("tmp-0.3", "tmp", { s: 1 }, 0.35, "back"); lit("tmp+0.5", "b", 2, 4); add("tmp+0.5", "tmp", { v: 1 }, 0.6, "line"); lit("fl-0.3", "b", 3, 4); add("fl", "tmp", { s: 1.06 }, 0.2); add("fl+0.25", "tmp", { s: 1 }, 0.25);
const swap = (at) => { add(at, "note", { y: DY + 330, s: 0.5 }, 0.35, "in"); add(at, "tmp", { x: 320, n: 1 }, 0.4, "both"); add(`${at}+0.36`, "note", { s: 0 }, 0.05); };
lit("sw-0.25", "b", 4, 4); swap("sw-0.1"); lit("sw+1.1", "b", 0, 4); add("sw+0.5", "tmp", { x: 540, s: 1.4 }, 0.45, "both");
// 7 and 8 the same crashes, in silence while you guess
const reset = (at) => { add(at, "note", { x: 320, y: DY + 30, s: 1, c: 0, v: 1, e: 0 }, 0.01); add(at, "tmp", { x: 760, s: 0, v: 0, n: 0 }, 0.01); };
reset("again-0.7"); show("pick", "under");
const run = [2.2, 3.1, 4.1, 5.2];
run.forEach((r, i) => {
	reset(`pick+${r}`); lit(`pick+${r}`, "b", 1, 4); add(`pick+${r}`, "tmp", { s: 1 }, 0.1);
	if (i > 0) (lit(`pick+${r + 0.14}`, "b", 2, 4), add(`pick+${r + 0.14}`, "tmp", { v: 1 }, 0.1));
	if (i > 1) lit(`pick+${r + 0.28}`, "b", 3, 4);
	if (i > 2) (lit(`pick+${r + 0.42}`, "b", 4, 4), add(`pick+${r + 0.42}`, "tmp", { x: 320, n: 1 }, 0.12), add(`pick+${r + 0.42}`, "note", { s: 0 }, 0.1));
	const at = r + 0.14 * i + 0.26; crash(`pick+${at.toFixed(2)}`, 0.06); result(`pick+${(at + 0.2).toFixed(2)}`, `b${i + 1}R`); lit(`pick+${(at + 0.3).toFixed(2)}`, "b", 0, 4);
});
for (const [i, d] of [0, 0.1, 0.2, 0.3].entries()) { add(`nope+${d}`, `b${i + 1}R`, { s: 1.1 }, 0.15); add(`nope+${d + 0.18}`, `b${i + 1}R`, { s: 1 }, 0.25); }
add("never-0.3", "tmp", { x: 540, s: 1.4 }, 0.45, "both");
// a thousand of them, and what that is good for
hide("thou-0.5", ["b1", "b2", "b3", "b4", "under"]); for (const i of [1, 2, 3, 4]) add("thou-0.5", `b${i}R`, { s: 0 }, 0.2, "in");
show("thou-0.35", "many"); add("thou-0.3", "many", { v: 1 }, 3.4, "in"); for (let i = 0; i < 9; i++) crash(`thou+${(i * 0.34).toFixed(2)}`, 0.02);
hide("one-0.9", "many"); show("one-0.7", "funcs"); add("one-0.3", "fOne", { s: 1 }, 0.3, "back"); show("uses-0.4", "fUse"); show("ms-0.3", "ms");
hide("line-0.6", ["funcs", "fUse", "ms"]); add("line-0.6", "fOne", { s: 0 }, 0.2, "in");
// 9 the second job of the same line
show("line-0.2", ["needHi", "needInk"]);
add("net-0.5", "net", { y: 1114 }, 0.55); add("net+0.1", "net", { y: 1180 }, 0.3, "back"); show("no-0.5", "netBad", 0.12); add("no-0.3", "wont", { s: 1 }, 0.3, "back");
// 10 the honest part, and the part to keep
hide("cost-0.8", ["needHi", "needInk", "netBad"]); add("cost-0.8", "net", { o: 0 }, 0.2); add("cost-0.8", "wont", { s: 0 }, 0.2, "in");
for (const [mark, id] of [["bg-0.4", "bgB"], ["rg-0.4", "rgB"]]) { show(mark, id); add(mark, id + "B", { sx: 1 }, id === "bgB" ? 0.5 : 0.7, "line"); }
hide("today-0.8", ["bgB", "rgB", "bgBB", "rgBB"]);
hide("today-0.4", "code"); show("today-0.2", ["any", "anyInk"]); show("disk-0.3", ["anyHi", "anyInk2"]);
add("plug-0.15", "cable", { sy: 0.2 }, 0.3, "both"); add("plug-0.15", "plug", { y: 772 }, 0.3, "both"); add("plug", "night", { o: 0.9 }, 0.06); add("plug", "bolt", { s: 1 }, 0.16, "back");
export const moves = m;
export const check = null;

// ---- The text in a file is written letter by letter.
export function draw(now, before, $) {
	for (const id of ["note", "tmp"]) {
		const { c, v, e } = now[id], s = says[Math.round(c)];
		$(id + "T").textContent = s.slice(0, Math.round(v * s.length));
		$(id + "E").style.opacity = v < 0.02 ? e : 0;
	}
	const n = Math.round(now.many.v * 1000);
	let d = "";
	for (let k = 0; k < n; k++) d += `M${(k % 50) * 17.6 + 1.5} ${Math.floor(k / 50) * 16.5}h13v12h-13z`;
	$("cells").setAttribute("d", d);
	$("manyT").textContent = `${n.toLocaleString("en")} crashes, 0 lost notes`;
	$("tmpN").textContent = now.tmp.n > 0.5 ? "note.txt" : "note.new";
}
