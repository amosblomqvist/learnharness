// The picture. One world stays on screen for the whole story: warehouse far away, counter close, road between.
const INK = "#14233a";
const lerp = (a, b, k) => a + (b - a) * k;
const limb = (d, color, w = 24) =>
	`<path d="${d}" stroke="${INK}" stroke-width="${w + 12}" fill="none"/><path d="${d}" stroke="${color}" stroke-width="${w}" fill="none"/>`;
const carton = (price) => `<g stroke-width="5"><path fill="#fff" d="M-19 0V-50L-9 -68H9L19 -50V0Z"/><path fill="#4b9fe0" stroke="none" d="M-16 -34H16V-14H-16Z"/><path d="M-19 -50H19" /></g>`;
const pill = (id, text, w, fill, color = INK, size = 34) =>
	`<g id="${id}"><rect x="${-w / 2}" y="-31" width="${w}" height="62" rx="14" fill="${fill}"/><text y="12" font-size="${size}" fill="${color}" stroke="none" text-anchor="middle">${text}</text></g>`;

function person(id, { skin, shirt, pants, hair, cut, extra = "", carry = "" }) {
	const cuts = {
		short: `<path fill="${hair}" d="M-55 -300Q-62 -366 0 -366Q62 -366 55 -300Q34 -334 -4 -330Q-38 -328 -55 -300Z"/>`,
		long: `<path fill="${hair}" d="M-56 -232Q-76 -366 0 -366Q76 -366 56 -232L38 -240Q56 -318 4 -328Q-50 -322 -38 -240Z"/>`,
		curly: `<path fill="${hair}" d="M-52 -292Q-84 -318 -56 -340Q-54 -378 -18 -370Q6 -392 30 -370Q66 -374 60 -336Q82 -314 52 -292Q42 -332 0 -328Q-42 -328 -52 -292Z"/>`,
		bun: `<circle cx="0" cy="-378" r="27" fill="${hair}"/><path fill="${hair}" d="M-55 -296Q-62 -364 0 -364Q62 -364 55 -296Q40 -334 0 -332Q-40 -334 -55 -296Z"/>`,
		bald: `<path fill="none" d="M18 -336Q28 -332 33 -322"/>`,
	};
	return `<g id="${id}"><g class="lean">
		<g class="l">${limb("M-20 -120V-10", pants)}</g><g class="r">${limb("M20 -120V-10", pants)}</g>
		<path fill="${shirt}" d="M-58 -104Q-68 -244 0 -244Q68 -244 58 -104Z"/>${extra}
		<g class="al">${limb("M-50 -206L-70 -132", shirt, 22)}</g><g class="ar">${limb("M50 -206L70 -132", shirt, 22)}</g>
		${carry}<circle cy="-300" r="53" fill="${skin}"/>
		<g class="face"><circle cx="-32" cy="-302" r="5.5" fill="${INK}" stroke="none"/><circle cx="6" cy="-302" r="5.5" fill="${INK}" stroke="none"/><path class="mouth" fill="none" stroke-width="6" d=""/></g>
		${cuts[cut]}<path class="back" fill="${hair}" d="M-54 -300Q-62 -364 0 -364Q62 -364 54 -300Q50 -254 0 -252Q-50 -254 -54 -300Z"/>
	</g></g>`;
}

// The road. Mia and the drawing use the same curve, so she always stays on it.
const curves = [[[330, 1390], [330, 1130], [980, 1110], [880, 910]], [[880, 910], [800, 750], [470, 790], [640, 602]]];
function road(p) {
	const i = p < 0.6 ? 0 : 1, k = i ? (p - 0.6) / 0.4 : p / 0.6, c = curves[i];
	const at = (n) => c[0][n] * (1 - k) ** 3 + 3 * c[1][n] * k * (1 - k) ** 2 + 3 * c[2][n] * k * k * (1 - k) + c[3][n] * k ** 3;
	const y = at(1);
	return { x: at(0), y, s: lerp(0.25, 1, (y - 602) / 788) };
}
const edge = [...Array(41)].map((_, i) => road(i / 40));
const roadShape = "M" + [...edge.map((e) => `${e.x - 78 * e.s} ${e.y}`), ...edge.reverse().map((e) => `${e.x + 78 * e.s} ${e.y}`)].join("L") + "Z";

const looks = [
	{ skin: "#f2b48c", shirt: "#7b6fd0", pants: "#3b3f78", hair: "#3a2430", cut: "short" },
	{ skin: "#8d5a3c", shirt: "#ef8fa5", pants: "#5d3a5e", hair: "#22171d", cut: "curly" },
	{ skin: "#f6c9a4", shirt: "#3fa9a0", pants: "#274d5e", hair: "#b5532a", cut: "long" },
	{ skin: "#c98a5e", shirt: "#f1ede2", pants: "#46618c", hair: "#2a2026", cut: "short" },
	{ skin: "#e9a982", shirt: "#4a78c9", pants: "#2c355c", hair: "#777", cut: "bald" },
	{ skin: "#6f4630", shirt: "#f0a04b", pants: "#3c4a3f", hair: "#1d1518", cut: "long" },
	{ skin: "#f4bd97", shirt: "#9ccf6a", pants: "#4f4468", hair: "#e2b04a", cut: "curly" },
	{ skin: "#b97a50", shirt: "#d06a9c", pants: "#33426b", hair: "#2b1d22", cut: "bun" },
];
const tree = (x, y, s) => `<g transform="translate(${x} ${y}) scale(${s})"><path fill="#7a4b34" d="M-9 0V-50H9V0Z"/><path fill="#2f7d63" d="M0 -190Q70 -120 56 -70Q40 -36 0 -38Q-40 -36 -56 -70Q-70 -120 0 -190Z"/></g>`;

export const svg = `
<g id="cam">
	<rect x="-600" y="-600" width="2300" height="2600" fill="#a9dcea" stroke="none"/>
	<circle cx="190" cy="215" r="62" fill="#ffd45e" stroke="none"/>
	<g fill="#eef9fb" stroke="none"><path id="cloud1" d="M0 0Q-8 -38 34 -38Q52 -78 98 -58Q140 -66 142 -30Q178 -28 172 0Z"/><path id="cloud2" d="M0 0Q-8 -30 28 -30Q44 -62 80 -46Q116 -50 118 -22Q144 -20 140 0Z"/></g>
	<path fill="#8ccb9b" stroke="none" d="M-600 700Q-200 480 240 640Q700 470 1180 620L1700 560V2000H-600Z"/>
	<path fill="#69b585" stroke="none" d="M-600 760Q100 640 520 606Q900 590 1700 800V2000H-600Z"/>
	<path fill="#4f9f76" stroke="none" d="M-600 1080Q60 960 520 1040Q900 1090 1700 980V2000H-600Z"/>
	<path d="${roadShape}" fill="#f3dca8" stroke="none"/>
	${tree(200, 760, 0.7)}${tree(110, 810, 0.9)}${tree(1000, 750, 0.75)}${tree(330, 730, 0.5)}
	<g id="warehouse"><path fill="#d9654f" d="M-215 -165L0 -268L215 -165Z"/><path fill="#f6efe0" d="M-200 0V-165H200V0Z"/><path fill="#33507c" d="M-62 0V-104H62V0Z"/>
		<path fill="none" stroke-width="4" stroke="#6f8fbd" d="M-58 -80H58M-58 -55H58M-58 -30H58"/>
		<g fill="#bcdcea" stroke-width="5"><path d="M-168 -78H-102V-34H-168Z"/><path d="M102 -78H168V-34H102Z"/></g></g>
	${pill("wareA", "WAREHOUSE", 250, "#fff")}${pill("wareB", "DATABASE", 250, "#ffd45e")}
	<g id="board"><path d="M0 0V-70" stroke-width="8"/>${pill("hi1", "€1", 92, "#fff", INK, 42)}${pill("hi2", "€2", 92, "#ffd45e", INK, 42)}${pill("hi3", "€3", 92, "#ffd45e", INK, 42)}</g>
	${person("mia", { skin: "#eeb08a", shirt: "#fff6e3", pants: "#2c3d66", hair: "#5a2f2a", cut: "bun",
		extra: `<path class="apron" fill="#f5b83d" d="M-38 -104V-196Q0 -178 38 -196V-104Z"/>`,
		carry: `<g id="one" ><g transform="translate(-74 -112)">${carton()}</g></g><g id="box"><path fill="#c98a4b" d="M-66 -150H66V-84H-66Z"/><path fill="none" stroke-width="5" d="M-66 -118H66"/></g>` })}
	<g id="stall">
		<path fill="#b8764a" d="M92 900H112V1420H92ZM588 900H608V1420H588Z" stroke-width="7"/>
		<path fill="#e6a562" d="M70 1192H630V1420H70Z"/><path stroke-width="5" fill="none" d="M210 1222V1420M350 1222V1420M490 1222V1420" stroke="#a86a3a"/>
		<path fill="#f3c98c" d="M52 1180H648V1224H52Z"/>
		<path fill="#fff" d="M92 800H608L660 905H40Z"/><g fill="#4b9fe0" stroke="none"><path d="M96 804H178L148 901H47Z"/><path d="M264 804H350V901H251Z"/><path d="M436 804H522L553 901H452Z"/></g>
		<path fill="none" d="M92 800H608L660 905H40Z"/>
		<path fill="none" stroke-width="8" d="M40 905Q91 948 142 905Q194 948 246 905Q298 948 350 905Q402 948 454 905Q506 948 558 905Q609 948 660 905"/>
	</g>
	${pill("counterA", "COUNTER", 220, "#fff")}${pill("counterB", "CACHE", 220, "#ffd45e")}
	<g id="crate"><g id="milks">${[-52, -17, 18, 53].map((x) => `<g transform="translate(${x} -38) scale(.82)">${carton()}</g>`).join("")}</g>
		<path fill="#c98a4b" d="M-84 -62H84V0H-84Z"/><path fill="none" stroke-width="5" d="M-84 -31H84"/>
		<g id="tag1">${pill("tagA", "€1", 78, "#fff", INK, 36)}</g><g id="tag2">${pill("tagB", "€2", 78, "#ffd45e", INK, 36)}</g></g>
	<g id="ring"><circle r="44" fill="#fff"/><path id="pie" stroke="none" fill="#3fa9a0"/><circle r="44" fill="none"/><path d="M0 -44V-60M-14 -62H14" stroke-width="9"/></g>
	${pill("ttl", "TTL", 110, "#3fa9a0", "#fff", 40)}
	<g id="staleTag">${pill("staleIn", "STALE", 176, "#e4573d", "#fff", 46)}</g>
	${looks.map((l, i) => person("p" + i, l)).join("")}
	<g id="sold"><g>${carton()}</g></g>
	<g id="bubble"><path fill="#fff" d="M-58 -120H58Q76 -120 76 -102V-30Q76 -12 58 -12H16L0 14L-14 -12H-58Q-76 -12 -76 -30V-102Q-76 -120 -58 -120Z"/><g transform="translate(0 -30) scale(1.05)">${carton()}</g></g>
	<g id="watch"><rect x="-112" y="-38" width="224" height="76" rx="38" fill="${INK}"/><circle cx="-72" r="20" fill="none" stroke="#ffd45e" stroke-width="6"/><path id="hand" stroke="#ffd45e" stroke-width="6" d=""/><text id="time" x="20" y="15" font-size="44" fill="#fff" stroke="none" text-anchor="middle"></text></g>
</g>
<g id="trade"><rect x="-430" y="-96" width="860" height="206" rx="34" fill="#fff"/>
	<path d="M-330 -32H330" stroke="#c9d4df" stroke-width="18"/><circle id="knob" r="30" cy="-32" fill="#3fa9a0"/>
	<g font-size="40" fill="${INK}" stroke="none"><g id="tShort"><text x="-380" y="42">Short timer</text><text x="-380" y="86" font-size="32" fill="#4a5b72">fresh, more walks</text></g>
	<g id="tLong" text-anchor="end"><text x="380" y="42">Long timer</text><text x="380" y="86" font-size="32" fill="#4a5b72">fast, sometimes old</text></g></g></g>`;

// ---- Movement: [when, who, values, seconds, easing]. "when" is a spoken word's mark, optionally +/- seconds.
const CT = { x: 470, y: 1184 };
const slot = [735, 850, 955, 1045];
export const base = {
	cam: { x: 540, y: 740, s: 1 }, mia: { p: 0, up: 0 }, one: { o: 0 }, box: { o: 0 },
	cloud1: { x: 830, y: 210 }, cloud2: { x: 330, y: 150 },
	warehouse: { x: 640, y: 606 }, wareA: { x: 640, y: 474, s: 0.8, sy: 0 }, wareB: { x: 640, y: 474, s: 0.8, sy: 0 },
	board: { x: 905, y: 640, o: 0 }, hi1: { y: -90 }, hi2: { y: -90, sy: 0 }, hi3: { y: -90, sy: 0 },
	counterA: { x: 215, y: 1310, sy: 0 }, counterB: { x: 215, y: 1310, sy: 0 },
	crate: { ...CT, o: 0 }, tag1: { x: 30, y: -14, s: 0 }, tag2: { x: 30, y: -14, s: 0 },
	ring: { x: 590, y: 1072, s: 0, v: 1 }, ttl: { x: 590, y: 985, s: 0 }, staleTag: { x: 462, y: 1080, r: -8, s: 0 },
	...Object.fromEntries(looks.map((_, i) => ["p" + i, { x: 1250, y: 1440 + (i % 2) * 14, mood: 1 }])),
	sold: { x: 470, y: 1150, o: 0 }, bubble: { x: 735, y: 1050, s: 0 }, watch: { x: 925, y: 975, s: 0, v: 0 },
	trade: { x: 540, y: 180, o: 0 }, knob: { x: 0 }, tShort: { o: 0.4 }, tLong: { o: 0.4 },
};

const m = [];
const add = (when, who, values, seconds = 0.5, ease = "out") => m.push([when, who, values, seconds, ease]);
const pop = (when, who, s = 1) => add(when, who, { s }, 0.45, "back");
const drop = (when, who) => add(when, who, { s: 0 }, 0.22);
const flip = (when, a, b) => (add(when, a, { sy: 0 }, 0.16, "in"), add(when + "+0.16", b, { sy: 1 }, 0.4, "back"));
const trip = (when, each, what = "one", wait = 0.25) => {
	const [mark, plus = 0] = when.split("+"), at = (s) => `${mark}+${+plus + s}`;
	add(at(0), "mia", { p: 1 }, each, "both");
	add(at(each + wait / 2), what, { o: 1 }, 0.01);
	add(at(each + wait), "mia", { p: 0 }, each, "both");
	return at(each * 2 + wait);
};
let line = [];
const come = (when, n) => (add(when + "-0.02", "p" + n, { x: 1250 }, 0.01), add(when, "p" + n, { x: slot[line.length] }, 1.1, "out"), line.push(n));
const serve = (when, from = { x: 330, y: 1170 }) => {
	const n = line.shift();
	add(when + "-0.01", "sold", { ...from, o: 1 }, 0.01);
	add(when, "sold", { x: 690, y: 1290 }, 0.3);
	add(when + "+0.3", "sold", { o: 0 }, 0.01);
	add(when, "p" + n, { mood: 1 }, 0.2);
	add(when + "+0.3", "p" + n, { x: -170 }, 1.15, "in");
	line.forEach((q, i) => add(`${when}+${0.35 + i * 0.08}`, "p" + q, { x: slot[i] }, 0.5, "both"));
};

// 1  Meet Mia, then show how far the milk is.
add("mia-1.1", "cam", { x: 360, y: 1060, s: 1.5 }, 1.1, "both");
add("nothere", "cam", { x: 540, y: 740, s: 1 }, 1.6, "both");
add("up", "wareA", { sy: 1 }, 0.45, "back");
// 2  One customer, one slow walk.
come("c1-0.5", 0);
pop("ask1", "bubble");
add("go1-0.2", "watch", { s: 1 }, 0.35, "back");
add("go1", "watch", { v: 584 }, 4.9, "line");
trip("go1", 1.9, "one", 0.6);
drop("works-0.1", "bubble");
add("works", "one", { o: 0 }, 0.01);
serve("works");
pop("slow", "watch", 1.25);
add("slow+0.5", "watch", { s: 0 }, 0.25);
// 3  Everybody wants the same thing.
come("more-0.3", 1); come("more+0.1", 2); come("more+0.5", 3);
pop("same", "bubble");
for (const [mark, n] of [["w2", 4], ["w3", 5]]) {
	const back = trip(mark + "+-0.3", 0.75, "one", 0.15);
	add(back, "one", { o: 0 }, 0.01);
	serve(back);
	come(back + "+0.3", n);
}
come("queue-0.5", 6);
for (const q of line) add("queue", "p" + q, { mood: -1 }, 0.5);
drop("queue", "bubble");
// 4  The crate on the counter.
pop("ask4-0.1", "bubble");
trip("change+0.7", 0.95, "box", 0.2);
add("counter", "box", { o: 0 }, 0.01); add("counter", "crate", { o: 1 }, 0.01);
add("counter-0.01", "crate", { y: CT.y - 40 }, 0.01); add("counter", "crate", { y: CT.y }, 0.35, "back");
add("counter+0.3", "counterA", { sy: 1 }, 0.45, "back");
add("ask4-0.2", "watch", { v: 0 }, 0.01); pop("ask4", "watch"); add("ask4+0.2", "watch", { v: 2 }, 1.2, "line");
for (const [i, mark] of ["there", "n1", "n2", "n3"].entries()) { serve(mark, { x: 470, y: 1140 }); if (i < 3) come(mark + "+0.35", [7, 0, 1][i]); }
drop("there+0.1", "bubble"); drop("n2", "watch");
for (const q of line) add("n2", "p" + q, { mood: 1 }, 0.3);
// 5  Give the two places their real names.
add("that", "crate", { s: 1.22 }, 0.35, "back"); add("that+0.9", "crate", { s: 1 }, 0.4);
add("wh-0.4", "cam", { x: 640, y: 560, s: 1.7 }, 1.0, "both");
flip("db", "wareA", "wareB");
add("ct-0.5", "cam", { x: 360, y: 1130, s: 1.6 }, 1.2, "both");
flip("cache", "counterA", "counterB");
add("cache+2.6", "cam", { x: 540, y: 740, s: 1 }, 1.4, "both");
// 6  The price changes in one place only.
add("catch+0.3", "board", { o: 1 }, 0.3); pop("catch+0.6", "tag1");
add("catch+0.3", "cam", { x: 720, y: 560, s: 1.7 }, 1.1, "both");
flip("rise", "hi1", "hi2");
add("doesnt-0.6", "cam", { x: 440, y: 1130, s: 1.6 }, 0.9, "both");
pop("doesnt", "tag1", 1.5); add("doesnt+0.5", "tag1", { s: 1 }, 0.3);
serve("sell", { x: 470, y: 1140 });
pop("stale", "staleTag");
come("stale+1.5", 2); come("stale+1.8", 3);
add("stale+1", "cam", { x: 540, y: 740, s: 1 }, 1.2, "both");
// 7  The timer.
drop("timer-0.3", "staleTag"); pop("timer", "ring");
add("timer+0.5", "ring", { v: 0 }, 2.2, "line");
add("bin-0.2", "crate", { x: -140, y: 1420, r: -70 }, 0.65, "in");
add("bin+0.6", "crate", { o: 0, r: 0, ...CT }, 0.01); add("bin+0.6", "tag1", { s: 0 }, 0.01); add("bin+0.6", "tag2", { s: 1 }, 0.01);
trip("go7", 1.0, "box", 0.2);
add("go7+2.2", "box", { o: 0 }, 0.01); add("go7+2.2", "crate", { o: 1 }, 0.01);
add("go7+2.3", "ring", { v: 1 }, 0.4);
pop("ttl", "ttl");
// 8  The trade.
add("trade-0.6", "trade", { o: 1 }, 0.5); drop("trade", "ttl");
add("short", "knob", { x: -300 }, 0.6, "both"); add("short", "tShort", { o: 1 }, 0.4);
for (let i = 0; i < 3; i++) {
	add(`short+${0.4 + i * 1.1}`, "ring", { v: 0 }, 0.65, "line"); add(`short+${1.06 + i * 1.1}`, "ring", { v: 1 }, 0.12);
	trip(`short+${0.4 + i * 1.1}`, 0.48, "box", 0.04); add(`short+${1.42 + i * 1.1}`, "box", { o: 0 }, 0.01);
}
add("long", "knob", { x: 300 }, 0.8, "both"); add("long", "tShort", { o: 0.4 }, 0.4); add("long", "tLong", { o: 1 }, 0.4);
add("long+0.5", "ring", { v: 0.12 }, 4.2, "line");
serve("long+0.2", { x: 470, y: 1140 }); serve("long+0.8", { x: 470, y: 1140 });
flip("old-0.7", "hi2", "hi3"); pop("old", "staleTag");
add("old+1", "knob", { x: 0 }, 1.2, "both"); add("old+1", "tLong", { o: 0.4 }, 0.5); drop("old+1.2", "staleTag");
add("end", "tLong", { o: 1 }, 0.4); add("end", "tShort", { o: 1 }, 0.4);
export const moves = m;

// ---- What plain moving cannot do: walking, faces, clock hands.
export function draw(now, before, $, t) {
	const walk = (id, going, phase, front) => {
		const a = going ? Math.sin(phase) * 24 : 0, el = $(id);
		const turn = (cls, deg, x, y) => el.querySelector(cls).setAttribute("transform", `rotate(${deg} ${x} ${y})`);
		turn(".l", a, -20, -120); turn(".r", -a, 20, -120); turn(".al", -a, -50, -206); turn(".ar", a, 50, -206);
		el.querySelector(".lean").setAttribute("transform", `translate(0 ${going ? -Math.abs(Math.cos(phase)) * 9 : Math.sin(t * 2.2 + id.length * 3 + id.charCodeAt(1)) * 2})`);
		el.querySelector(".face").style.opacity = front ? 1 : 0;
		el.querySelector(".back").style.opacity = front ? 0 : 1;
	};
	for (const i of looks.keys()) {
		const id = "p" + i, dx = now[id].x - before[id].x;
		walk(id, Math.abs(dx) > 0.4, now[id].x / 26, true);
		$(id).querySelector(".mouth").setAttribute("d", `M-26 -276Q-13 ${-276 + 13 * now[id].mood} 0 -276`);
	}
	const { p } = now.mia, dp = p - before.mia.p, at = road(p);
	$("mia").setAttribute("transform", `translate(${at.x} ${at.y}) scale(${at.s})`);
	walk("mia", Math.abs(dp) > 0.0004, p * 60, dp <= 0.0004);
	$("mia").querySelector(".face").setAttribute("transform", "translate(13 0)");
	$("mia").querySelector(".mouth").setAttribute("d", "M-26 -276Q-13 -263 0 -276");
	const v = now.watch.v, s = Math.round(v);
	$("time").textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
	$("hand").setAttribute("d", `M-72 0L${-72 + 13 * Math.sin(v / 9)} ${-13 * Math.cos(v / 9)}`);
	const f = Math.min(0.9999, Math.max(0, now.ring.v)), an = f * 2 * Math.PI;
	$("pie").setAttribute("d", f < 0.004 ? "" : `M0 0V-37A37 37 0 ${f > 0.5 ? 1 : 0} 0 ${-37 * Math.sin(an)} ${-37 * Math.cos(an)}Z`);
	$("pie").setAttribute("fill", f < 0.25 ? "#e4573d" : "#3fa9a0");
	$("cloud1").setAttribute("transform", `translate(${830 + t * 1.6} 210)`);
	$("cloud2").setAttribute("transform", `translate(${330 + t * 1.1} 150)`);
}

export const check = {
	ask: "Your turn. The stall stores the milk price at 12:00:00 with a 60 second timer. At 12:00:10 the price changes in the database. What price does a customer see at 12:00:30?",
	options: [
		["The old price", true, "Right. The timer still has 30 seconds left, so the counter answers and nobody walks up the hill. The customer sees the old price until 12:01:00."],
		["The new price", false, "Not yet. The database knows the new price, but nobody tells the counter. It keeps answering with its own copy until the timer ends at 12:01:00."],
		["No price, because the copy is out of date", false, "The counter can't tell that its copy is out of date. It only knows its timer, which still has 30 seconds left, so it answers with the old price."],
	],
};
