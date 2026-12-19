// The picture. One order is followed all the way: receipt -> tables -> document -> machines.
// Colours mean the same thing everywhere: blue = customer, green = order, violet = items, yellow = key.
const C = { text: "#eaf1fb", dim: "#93a5bf", panel: "#1b2a42", line: "#344a6b", cus: "#78b7ff", ord: "#63d6a6", item: "#c9a2ff", key: "#ffd45e", bad: "#ff8a72", nosql: "#ffb169", ink: "#101b2d" };
export const css = `main{background:#101b2d}#stage svg{stroke:none}#parts button{background:linear-gradient(#ffffff30,#ffffff30) content-box}.mono{font-family:Geist Mono,monospace;font-weight:560}.soft{font-weight:500}.draw{fill:none;stroke-dasharray:1 1;stroke-linecap:round;stroke-linejoin:round}`;

export const base = { cam: { x: 540, y: 740, s: 1 } };
const g = (id, start, inside) => ((base[id] = start), `<g id="${id}">${inside}</g>`);
const text = (x, y, words, { size = 38, fill = C.text, at = "start", cls = "" } = {}) =>
	`<text x="${x}" y="${y}" font-size="${size}" fill="${fill}" text-anchor="${at}" class="${cls}">${words.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</text>`;
const mono = (x, y, words, o = {}) => text(x, y, words, { size: 35, ...o, cls: "mono" });
const box = (x, y, w, h, { fill = C.panel, line = "none", r = 24, width = 4 } = {}) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" stroke="${line}" stroke-width="${width}"/>`;
const wire = (d, color = C.key, width = 6) => `<path class="draw" pathLength="1" d="${d}" stroke="${color}" stroke-width="${width}"/>`;
const tag = (id, x, y, words, { fill = C.line, color = C.text, size = 38, w = words.length * size * 0.6 + 60 } = {}) =>
	g(id, { x, y, s: 0 }, box(-w / 2, -size * 0.85, w, size * 1.7, { fill, r: 16 }) + text(0, size * 0.35, words, { size, fill: color, at: "middle" }));

// ---- 1  The receipt, in loose pieces so each one can fly to its table.
const receipt = { recBox: 0, rOrd: -175, rCus: -90, rI1: 30, rI2: 100, rTot: 215 };
const R1 = 560, R2 = 475, R3 = 950;
const piece = (id, inside) => g(id, { x: 540, y: R1 + receipt[id] + (id === "rOrd" ? 10 : 36), o: id === "rOrd" ? 1 : 0 }, inside);
const ends = (a, b, color) => text(-310, 0, a, { size: 46, fill: color }) + text(310, 0, b, { size: 46, fill: color, at: "end" });
const one = g("recBox", { x: 540, y: R1 + 10, o: 1 }, box(-370, -270, 740, 560) + `<path d="M-310 -40H310M-310 145H310" stroke="${C.line}" stroke-width="4"/>`) +
	piece("rOrd", text(-310, 0, "Order 1042", { size: 60, fill: C.ord })) +
	piece("rCus", text(-310, 0, "Ada", { size: 46, fill: C.cus }) + text(310, 0, "ada@mail.com", { size: 40, fill: C.cus, at: "end", cls: "soft" })) +
	piece("rI1", ends("Keyboard × 1", "€79", C.item)) + piece("rI2", ends("Cable × 2", "€16", C.item)) + piece("rTot", ends("Total", "€95", C.ord));
const grid = (x, y, color) => box(x, y, 130, 92, { r: 12, line: color }) + `<path d="M${x} ${y + 32}H${x + 130}M${x} ${y + 62}H${x + 130}M${x + 46} ${y + 32}V${y + 92}" stroke="${color}" stroke-width="4"/>`;
const shapes = g("fork", { y: 55, v: 0, o: 1 }, wire("M540 715V760Q540 800 480 800H340Q280 800 280 850V890", C.line) + wire("M540 715V760Q540 800 600 800H740Q800 800 800 850V890", C.line)) +
	g("gSql", { x: 280, y: 1090, s: 0 }, `<path d="M-60 0V60H65M-60 60V90" fill="none" stroke="${C.key}" stroke-width="5"/>` + grid(-125, -112, C.cus) + grid(-125, 70, C.ord) + grid(35, 12, C.item) + text(0, 240, "SQL", { size: 60, at: "middle" }) + text(0, 292, "tables", { fill: C.dim, at: "middle", cls: "soft" })) +
	g("gNo", { x: 800, y: 1090, s: 0 }, box(-105, -112, 210, 274, { r: 20, line: C.nosql }) + mono(-78, -56, "{", { size: 44, fill: C.dim }) + [[C.cus, 120], [C.item, 92], [C.item, 70], [C.ord, 104]].map(([c, w], i) => box(-46, -38 + i * 38, w, 16, { fill: c, r: 8 })).join("") + mono(-78, 142, "}", { size: 44, fill: C.dim }) + text(0, 240, "NoSQL", { size: 60, at: "middle" }) + text(0, 292, "often one document", { fill: C.dim, at: "middle", cls: "soft" }));

// ---- 2 and 3  Tables. Each row knows its place, so keys can be drawn between cells.
const tables = {
	tC: { y: 310, name: "customers", color: C.cus, cols: [[30, "id"], [235, "name"], [480, "email"]], rows: [["7", "Ada", "ada@mail.com"], ["8", "Ben", "ben@mail.com"]] },
	tO: { y: 590, name: "orders", color: C.ord, cols: [[30, "id"], [250, "customer_id"], [560, "total"]], rows: [["1042", "7", "€95"], ["1043", "8", "€79"], ["1044", "7", "€40"]] },
	tI: { y: 930, name: "order_items", color: C.item, cols: [[30, "order_id"], [280, "product"], [560, "qty"], [740, "price"]], rows: [["1042", "Keyboard", "1", "€79"], ["1042", "Cable", "2", "€8"], ["1043", "Keyboard", "1", "€79"], ["1044", "Cable", "5", "€8"]] },
};
const rowY = (id, i) => tables[id].y + 141 + i * 58;
const table = (id) => {
	const { y, name, color, cols, rows } = tables[id];
	return g(id, { x: 60, y, o: 0 }, box(0, 0, 960, 124 + rows.length * 58) + mono(30, 50, name, { size: 38, fill: color }) + cols.map(([x, c]) => mono(x, 98, c, { size: 30, fill: C.dim })).join("") +
		rows.map((r, i) => {
			const ours = r.includes("1042") || r.includes("Ada");
			return g(`${id}r${i}`, { y: 141 + i * 58, o: ours ? 0 : 1 }, (ours ? box(14, -27, 932, 54, { fill: color + "26", r: 12 }) : "") + r.map((v, c) => mono(cols[c][0], 12, v, { fill: ours ? C.text : C.dim })).join(""));
		}).join(""));
};
const ring = (x, y, w, color = C.key) => box(x, y - 25, w, 50, { fill: "none", line: color, r: 12, width: 5 });
const two = table("tC") + table("tO") + table("tI") +
	tag("pg", 204, 235, "PostgreSQL") + tag("my", 459, 235, "MySQL") + tag("lite", 669, 235, "SQLite") +
	g("onceRing", { o: 0 }, ring(526, rowY("tC", 0), 282, C.cus)) +
	g("k1", { v: 0 }, wire(`M124 ${rowY("tC", 0)}H232Q250 ${rowY("tC", 0)} 250 ${rowY("tC", 0) + 18}V${rowY("tO", 0) - 18}Q250 ${rowY("tO", 0)} 268 ${rowY("tO", 0)}H296`)) +
	g("k1c", { o: 0 }, ring(78, rowY("tC", 0), 46) + ring(298, rowY("tO", 0), 46)) +
	g("k2", { v: 0 }, wire(`M78 ${rowY("tO", 0)}H52Q32 ${rowY("tO", 0)} 32 ${rowY("tO", 0) + 20}V${rowY("tI", 0) - 20}Q32 ${rowY("tI", 0)} 52 ${rowY("tI", 0)}H78`) + wire(`M32 ${rowY("tI", 0) - 20}V${rowY("tI", 1) - 20}Q32 ${rowY("tI", 1)} 52 ${rowY("tI", 1)}H78`)) +
	g("k2c", { o: 0 }, ring(78, rowY("tO", 0), 110) + ring(78, rowY("tI", 0), 110) + ring(78, rowY("tI", 1), 110));

const three = g("ins", { x: 60, y: 950, o: 0 }, box(0, 0, 960, 150) + mono(34, 60, "INSERT INTO orders") + mono(34, 112, "VALUES (1045,") + mono(328, 112, "99", { fill: C.bad }) + mono(370, 112, ", 12);")) +
	g("insRing", { x: 60, y: 950, o: 0 }, ring(322, 100, 50, C.bad)) +
	g("k3", { v: 0 }, wire("M409 1078V1100Q409 1120 389 1120H60Q40 1120 40 1100V418Q40 398 60 398H80", C.bad)) +
	tag("no99", 840, 342, "no customer 99", { fill: C.bad, color: C.ink, size: 36 }) +
	g("err", { x: 540, y: 1245, s: 0 }, box(-480, -105, 960, 210, { line: C.bad }) + mono(-446, -40, "ERROR: violates foreign key constraint", { fill: C.bad }) + mono(-446, 20, "Key (customer_id)=(99) is not present", { size: 33 }) + mono(-446, 68, 'in table "customers".', { size: 33 })) +
	g("jHead", { o: 0 }, mono(60 + 740, tables.tO.y + 98, "name", { size: 30, fill: C.cus })) +
	["Ada", "Ben", "Ada"].map((n, i) => g("j" + i, { x: 295, y: rowY("tC", i % 2) + 12, o: 0 }, mono(0, 0, n, { fill: C.cus }))).join("") +
	g("sql", { x: 60, y: 925, o: 0 }, box(0, 0, 960, 262) + [["SELECT", " c.name, SUM(o.total) AS spent"], ["FROM", "   orders o"], ["JOIN", "   customers c ON c.id = o.customer_id"], ["GROUP BY", " c.name"]].map(([k, rest], i) => mono(34, 62 + i * 54, k, { fill: C.key }) + mono(34 + (k.length + rest.length - rest.trimStart().length) * 21, 62 + i * 54, rest.trim())).join("")) +
	g("res", { x: 60, y: 1215, o: 0 }, box(0, 0, 960, 228, { line: C.key }) + mono(34, 56, "name", { size: 30, fill: C.dim }) + mono(560, 56, "spent", { size: 30, fill: C.dim }) + mono(34, 122, "Ada", { size: 46, fill: C.cus }) + mono(34, 192, "Ben", { size: 46, fill: C.cus })) +
	["€95", "€79", "€40"].map((v, i) => g("f" + i, { x: 620, y: rowY("tO", i) + 12, o: 0 }, mono(0, 0, v, { fill: C.ord }))).join("") +
	g("sumA", { x: 620, y: 1337, s: 0 }, mono(0, 0, "€135", { size: 46, fill: C.ord })) + g("sumB", { x: 620, y: 1407, s: 0 }, mono(0, 0, "€79", { size: 46, fill: C.ord }));

// ---- 4  A transaction: three writes inside one frame.
const checkMark = `<path d="M-17 1L-5 14L18 -13" fill="none" stroke="${C.ink}" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>`;
const cross = `<path d="M-14 -14L14 14M14 -14L-14 14" fill="none" stroke="${C.ink}" stroke-width="9" stroke-linecap="round"/>`;
const steps4 = [["Reduce the stock", "keyboards: 12", "keyboards: 11"], ["Create the order", "no order yet", "order 1042, €95"], ["Record the payment", "no payment yet", "payment failed"]];
const four = g("tx", { o: 0 }, box(60, 230, 960, 990, { fill: "none", line: C.key, r: 34 }) + mono(100, 306, "BEGIN", { size: 44, fill: C.key })) +
	steps4.map(([name, a, b], i) => g("st" + i, { x: 100, y: 350 + i * 240, o: 0 }, box(0, 0, 880, 210) +
		`<circle cx="90" cy="105" r="38" fill="none" stroke="${C.line}" stroke-width="7"/>` +
		g("ok" + i, { x: 90, y: 105, s: 0 }, `<circle r="42" fill="${i === 2 ? C.bad : C.ord}"/>` + (i === 2 ? cross : checkMark)) +
		text(170, 88, name, { size: 50 }) + g(`a${i}`, { x: 170, y: 150 }, mono(0, 0, a, { size: 40, fill: C.dim })) + g(`b${i}`, { x: 170, y: 150, sy: 0 }, mono(0, 0, b, { size: 40, fill: i === 2 ? C.bad : C.ord })))).join("") +
	g("commit", { o: 0 }, mono(100, 1150, "COMMIT", { size: 44, fill: C.dim })) + g("rollback", { x: 540, y: 1135, s: 0 }, mono(-440, 15, "ROLLBACK", { size: 44, fill: C.bad }) + text(-200, 15, "nothing was saved", { size: 42 })) +
	tag("u0", 191, 1330, "payments", { size: 42 }) + tag("u1", 477, 1330, "bookings", { size: 42 }) + tag("u2", 776, 1330, "inventory", { size: 42 });

// ---- 5  The same order as one document.
const json = (lines, size = 33, step = 50) => lines.map(([s, color = C.dim], i) => mono(36 + (s.length - s.trimStart().length) * size * 0.6, 58 + i * step, s.trim(), { size, fill: color })).join("");
const gap = (n) => Array(n).fill([""]);
const mail = (id, y, n) => g(id, { x: 540, y, o: 0 }, box(-480, -115, 960, 230) + mono(-440, -42, `_id: ${n}`, { size: 40, fill: C.ord }) + mono(-440, 18, "email:", { size: 40, fill: C.dim }) +
	g(id + "a", { x: -280, y: 18 }, mono(0, 0, '"ada@mail.com"', { size: 40, fill: C.cus })) + g(id + "b", { x: -280, y: 18, sy: 0 }, mono(0, 0, '"ada@new.com"', { size: 40, fill: C.key })) +
	tag(id + "t", 360, 2, "old", { fill: C.bad, color: C.ink, size: 40 }));
const five = tag("mongo", 174, 235, "MongoDB", { size: 40 }) +
	g("doc", { x: 60, y: 300, o: 0 }, box(0, 0, 960, 650) + json([["{"], ...gap(10), ["}"]])) +
	g("docRing", { x: 60, y: 300, o: 0 }, box(0, 0, 960, 650, { fill: "none", line: C.key, width: 6 })) +
	g("dO", { x: 60, y: 300, o: 0 }, json([...gap(1), ["  _id: 1042,", C.ord], ...gap(8), ["  total: 95", C.ord]])) +
	g("dC", { x: 60, y: 300, o: 0 }, json([...gap(2), ["  customer: {", C.cus], ['    name: "Ada",', C.cus], ['    email: "ada@mail.com"', C.cus], ["  },", C.cus]])) +
	g("dI", { x: 60, y: 300, o: 0 }, json([...gap(6), ["  items: [", C.item], ['    {product: "Keyboard", qty: 1, price: 79},', C.item], ['    {product: "Cable", qty: 2, price: 8}', C.item], ["  ],", C.item]], 32.2)) +
	g("find", { x: 540, y: 1060, o: 0 }, box(-480, -55, 960, 110) + mono(-444, 13, "db.orders.findOne({ _id: 1042 })")) + tag("read1", 890, 1060, "1 read", { fill: C.key, color: C.ink, size: 36 }) +
	g("doc2", { x: 60, y: 1150, o: 0 }, box(0, 0, 960, 290) + json([["{"], ["  _id: 1043,", C.ord], ['  customer: {name: "Ben", …},', C.cus], ['  gift_note: "Happy birthday!"', C.key], ["}"]], 33, 49)) +
	mail("m0", 420, 1042) + mail("m1", 680, 1044) + mail("m2", 940, 1051);

// ---- 6  Four kinds, one row each.
const kinds = [["Document", "MongoDB, Firestore", "content, catalogues"], ["Key-value", "Redis, DynamoDB", "sessions, caches"], ["Wide-column", "Cassandra, ScyllaDB", "messages, sensor data"], ["Graph", "Neo4j, Neptune", "recommendations, fraud"]];
const nodes = [[95, 75], [190, 160], [95, 215], [290, 80], [305, 215]], hops = [[0, 1], [1, 3], [1, 2], [3, 4]];
const art6 = [
	[0, 1, 2].map((i) => box(95 + i * 34, 50 + i * 26, 130, 140, { r: 14, line: C.nosql, fill: C.ink })).join("") + mono(228, 192, "{ }", { size: 42, at: "middle", fill: C.nosql }),
	box(30, 105, 130, 70, { r: 14, fill: C.key }) + mono(95, 152, "s:81", { at: "middle", fill: C.ink }) + box(222, 85, 138, 110, { r: 14, line: C.nosql, fill: C.ink }) + mono(291, 152, "user 7", { size: 32, at: "middle" }) + g("kvWire", { v: 0 }, wire("M168 140H212")),
	[0, 1, 2].map((i) => box(40 + i * 110, 140, 96, 96, { r: 14, line: C.nosql, fill: C.ink }) + `<path d="M${58 + i * 110} 172h60M${58 + i * 110} 204h60" stroke="${C.line}" stroke-width="8" stroke-linecap="round"/>`).join("") + `<g id="rain">${Array(12).fill(`<circle r="8" fill="${C.key}"/>`).join("")}</g>`,
	hops.map(([a, b]) => `<path d="M${nodes[a]}L${nodes[b]}" stroke="${C.line}" stroke-width="6"/>`).join("") + g("hop", { v: 0 }, wire(`M${nodes[0]}L${nodes[1]}L${nodes[3]}L${nodes[4]}`, C.key, 8)) + nodes.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="24" fill="${C.ink}" stroke="${C.nosql}" stroke-width="6"/>`).join(""),
];
const six = kinds.map(([name, dbs, use], i) => g("kind" + i, { x: 60, y: 205 + i * 304 + 24, o: 0 }, box(0, 0, 960, 284) + art6[i] +
	text(415, 92, name, { size: 54 }) + g("dbs" + i, { o: 0 }, text(415, 156, dbs, { size: 42, fill: C.nosql, cls: "soft" })) + g("use" + i, { o: 0 }, text(415, 216, use, { size: 42, fill: C.dim, cls: "soft" })))).join("");

// ---- 7  Many machines. Each square is one order, numbered by its customer.
const who = [5, 6, 7, 8], hue = { 5: C.cus, 6: C.item, 7: C.ord, 8: C.nosql };
const mx = (i) => 180 + i * 240;
const seven = g("big", { x: 540, y: 560, s: 0 }, box(-250, -250, 500, 420, { line: C.line, width: 7 }) + text(0, 140, "one machine", { size: 42, fill: C.dim, at: "middle" })) +
	g("bigRing", { x: 540, y: 560, o: 0 }, box(-250, -250, 500, 420, { fill: "none", line: C.bad, width: 8 })) + tag("full", 540, 800, "full", { fill: C.bad, color: C.ink, size: 42 }) +
	g("routes", { v: 0 }, who.map((_, i) => wire(`M540 410V560Q540 600 ${i < 2 ? 500 : 580} 600H${mx(i) + (i < 2 ? 40 : -40)}Q${mx(i)} 600 ${mx(i)} 640V760`, C.line)).join("")) +
	g("toOne", { v: 0 }, wire(`M540 410V560Q540 600 580 600H${mx(2) - 40}Q${mx(2)} 600 ${mx(2)} 640V760`, C.key, 9)) +
	g("toAll", { v: 0 }, who.map((_, i) => wire(`M540 410V560Q540 600 ${i < 2 ? 500 : 580} 600H${mx(i) + (i < 2 ? 40 : -40)}Q${mx(i)} 600 ${mx(i)} 640V760`, C.bad, 9)).join("")) +
	who.map((_, i) => g("mac" + i, { x: mx(i), y: 930, s: 0 }, box(-105, -165, 210, 330, { line: C.line, width: 6 }))).join("") +
	who.map((_, i) => g("lit" + i, { x: mx(i), y: 930, o: 0 }, box(-105, -165, 210, 330, { fill: "none", line: i === 2 ? C.key : C.bad, width: 8 }))).join("") + g("litX", { x: mx(2), y: 930, o: 0 }, box(-105, -165, 210, 330, { fill: "none", line: C.bad, width: 8 })) +
	[...Array(12)].map((_, i) => g("ch" + i, { x: 540, y: 240, s: 0 }, box(-38, -38, 76, 76, { r: 14, fill: hue[who[(i * 7 + 2) % 4]] }) + text(0, 16, String(who[(i * 7 + 2) % 4]), { size: 46, fill: C.ink, at: "middle" }))).join("") +
	tag("keyTag", 540, 330, "key: customer_id", { fill: C.key, color: C.ink, size: 46 }) +
	["orders of customer 7", "all orders with a cable"].map((q, i) => g("q" + i, { x: 540, y: 345, s: 0 }, box(-370, -60, 740, 120, { line: i ? C.bad : C.key }) + text(0, 17, q, { size: 50, at: "middle" }))).join("") +
	tag("n1", 540, 1210, "1 machine answers", { fill: C.key, color: C.ink, size: 48 }) + tag("n4", 540, 1210, "4 machines search", { fill: C.bad, color: C.ink, size: 48 }) +
	g("sCus", { x: mx(0), y: 930, o: 0 }, text(0, 12, "customers", { size: 36, fill: C.cus, at: "middle" })) + g("sOrd", { x: mx(3), y: 930, o: 0 }, text(0, 12, "orders", { size: 38, fill: C.ord, at: "middle" })) +
	g("net", { v: 0 }, wire(`M${mx(0)} 755V560Q${mx(0)} 520 ${mx(0) + 40} 520H${mx(3) - 40}Q${mx(3)} 520 ${mx(3)} 560V755`, C.key, 7)) + `<circle id="ping" r="17" fill="${C.text}"/>` +
	g("netT", { x: 540, y: 455, o: 0 }, text(0, 0, "JOIN over the network", { size: 50, at: "middle" }));

// ---- 8  Choosing.
const point = (id, x, y, words, color) => g(id, { x: x - 30, y, o: 0 }, `<circle cx="8" cy="-15" r="9" fill="${color}"/>` + text(44, 0, words, { size: 46, cls: "soft" }));
const store = (id, x, name, what, color) => g(id, { x, y: 1310, s: 0 }, box(-165, -70, 330, 140, { line: color }) + text(0, -6, name, { size: 46, at: "middle" }) + text(0, 44, what, { size: 36, fill: C.dim, at: "middle", cls: "soft" }));
const eight = ["all orders of one customer?", "who spent the most?", "the last 50 messages?"].map((q, i) => tag("ask" + i, 540, 440 + i * 170, q, { size: 56 })).join("") +
	g("cS", { x: 60, y: 234, o: 0 }, box(0, 0, 960, 390, { line: C.cus }) + text(44, 88, "SQL", { size: 64, fill: C.cus })) +
	point("p0", 110, 415, "Your data is connected", C.cus) + point("p1", 110, 487, "You need strict rules", C.cus) + point("p2", 110, 559, "You can't predict every question", C.cus) + tag("dflt", 760, 300, "default: Postgres", { fill: C.cus, color: C.ink, size: 40 }) +
	g("cN", { x: 60, y: 664, o: 0 }, box(0, 0, 960, 320, { line: C.nosql }) + text(44, 88, "NoSQL", { size: 64, fill: C.nosql })) +
	point("p3", 110, 845, "One known way to read the data", C.nosql) + point("p4", 110, 917, "Tables handle its size or shape badly", C.nosql) + tag("pick", 745, 730, "pick the one built for it", { fill: C.nosql, color: C.ink, size: 40, w: 500 }) +
	g("wB", { v: 0 }, wire("M455 1150H300Q260 1150 260 1190V1240", C.line) + wire("M625 1150H780Q820 1150 820 1190V1240", C.line)) +
	g("app", { x: 540, y: 1150, s: 0 }, box(-130, -50, 260, 100, { fill: C.text }) + text(0, 17, "your app", { size: 48, fill: C.ink, at: "middle" })) + store("dbP", 260, "Postgres", "orders, payments", C.cus) + store("dbR", 820, "Redis", "sessions, cache", C.nosql);

export const svg = `<g id="cam"><rect x="-600" y="-600" width="2300" height="2700" fill="${C.ink}"/>
	<g id="title"><rect id="kindBox" x="60" y="96" width="0" height="66" rx="16"/><text id="kindText" y="143" font-size="42" fill="${C.ink}" text-anchor="middle"></text><text id="head" y="146" font-size="56" fill="${C.text}"></text></g>
	${one}${shapes}${two}${three}${four}${five}${six}${seven}${eight}</g>`;

// ---- Movement: [when, who, values, seconds, easing]. "when" is a spoken word's mark, optionally +/- seconds.
const m = [];
const add = (when, ids, values, seconds = 0.45, ease = "out") => [ids].flat().forEach((id) => m.push([when, id, values, seconds, ease]));
const pop = (when, id) => add(when, id, { s: 1 }, 0.4, "back");
const show = (when, ids) => add(when, ids, { o: 1 }, 0.35);
const hide = (when, ids) => add(when, ids, { o: 0 }, 0.3);
const shut = (when, ids) => add(when, ids, { s: 0 }, 0.22, "in");
const flip = (when, a, b) => (add(when, a, { sy: 0 }, 0.14, "in"), add(when + "+0.14", b, { sy: 1 }, 0.35, "back"));
const pieces = Object.keys(receipt);
// 1
for (const [mark, ids] of [["who", ["rCus"]], ["prod", ["rI1", "rI2"]], ["tot", ["rTot"]]]) for (const id of ids) add(mark, id, { o: 1, y: R1 + receipt[id] + 10 }, 0.5);
for (const id of pieces) add("store-0.3", id, { y: R2 + receipt[id] + 20 }, 0.8, "both");
add("store+0.3", "fork", { v: 1 }, 0.7, "both"); pop("sql", "gSql"); pop("nosql", "gNo");
for (const id of ["gSql", "gNo"]) { add("shape", id, { s: 1.12 }, 0.25); add("shape+0.35", id, { s: 1 }, 0.4); }
// 2
shut("pg-1.3", ["gSql", "gNo"]); hide("pg-1.4", "fork");
for (const id of pieces) add("pg-1.2", id, { y: R3 + receipt[id] }, 0.9, "both");
pop("pg", "pg"); pop("my", "my"); pop("lite", "lite");
hide("tables", "recBox");
const land = (when, id, x, y, row) => { add(when, id, { x, y, s: 0.75 }, 0.6, "both"); add(when + "+0.45", id, { o: 0 }, 0.2); show(when + "+0.4", row); };
show("cust-0.35", "tC"); land("cust-0.1", "rCus", 400, rowY("tC", 0), "tCr0");
show("orders-0.3", "tO"); land("orders-0.1", "rOrd", 330, rowY("tO", 0), "tOr0"); land("orders-0.1", "rTot", 500, rowY("tO", 0), "tOr0");
show("items-0.3", "tI"); land("items-0.1", "rI1", 450, rowY("tI", 0), "tIr0"); land("items+0.1", "rI2", 450, rowY("tI", 1), "tIr1");
show("once-0.2", "onceRing"); hide("keys-0.5", "onceRing");
show("keys-0.2", ["k1c", "k2c"]); add("keys", "k1", { v: 1 }, 0.6, "both"); add("keys+0.4", "k2", { v: 1 }, 0.6, "both");
// 3
hide("checks+0.5", ["tI", "k2", "k2c"]); shut("bad-1.3", ["pg", "my", "lite"]);
show("bad-1.6", "ins"); hide("bad-0.6", ["k1", "k1c"]); show("bad", "insRing"); add("bad+0.2", "k3", { v: 1 }, 1.1, "both"); pop("bad+1.2", "no99");
for (const [s, x] of [[0, 78], [0.07, 46], [0.14, 70], [0.21, 60]]) add("reject+" + s, ["ins", "insRing"], { x }, 0.07, "line");
pop("reject", "err"); add("reject", "ins", { o: 0.45 }, 0.3);
hide("join-0.55", ["ins", "insRing", "k3"]); shut("join-0.55", ["err", "no99"]);
show("join-0.1", "jHead");
for (let i = 0; i < 3; i++) { show(`join+${i * 0.18}`, "j" + i); add(`join+${i * 0.18 + 0.15}`, "j" + i, { x: 800, y: rowY("tO", i) + 12 }, 0.8, "both"); }
show("new-0.4", "sql"); show("spend-0.9", "res");
for (const [i, y] of [[0, 1337], [2, 1337], [1, 1407]]) { const at = `spend+${[0, 0.45, 0.22][i] - 0.4}`; add(at, "f" + i, { o: 1 }, 0.05); add(at, "f" + i, { x: 620, y }, 0.65, "both"); add(at + "+0.6", "f" + i, { o: 0 }, 0.15); }
pop("spend+0.35", "sumA"); pop("spend+0.65", "sumB");
// 4
hide("tx-1", ["tC", "tO", "jHead", "j0", "j1", "j2", "sql", "res"]); shut("tx-1", ["sumA", "sumB"]);
show("tx-0.4", ["tx", "commit"]); for (let i = 0; i < 3; i++) show(`tx+${i * 0.15 - 0.2}`, "st" + i);
for (const i of [0, 1]) { pop("t" + (i + 1) + "+0.35", "ok" + i); flip("t" + (i + 1) + "+0.3", "a" + i, "b" + i); }
pop("fail-0.1", "ok2"); flip("fail-0.1", "a2", "b2");
for (const [i, s] of [[1, 0], [0, 0.3]]) { shut("undo+" + s, "ok" + i); flip("undo+" + s, "b" + i, "a" + i); }
hide("undo-0.2", "commit"); pop("undo+0.5", "rollback");
for (let i = 0; i < 3; i++) pop(`uses+${[0, 0.6, 1.35][i]}`, "u" + i);
// 5
hide("doc-0.6", ["tx", "st0", "st1", "st2"]); shut("doc-0.6", ["rollback", "u0", "u1", "u2"]);
show("doc-0.2", "doc"); pop("mongo", "mongo");
for (const [at, id, x] of [["doc+0.3", "dC", -100], ["mongo-0.1", "dI", 220], ["together-0.2", "dO", -100]]) { add("doc-0.3", id, { x }, 0.01); add(at, id, { x: 60, o: 1 }, 0.6); }
show("read-0.3", "find"); show("read", "docRing"); pop("read", "read1"); hide("read+1.6", "docRing");
show("extra-0.6", "doc2");
hide("copies-0.5", ["doc", "dO", "dC", "dI", "doc2", "find"]); shut("copies-0.5", ["read1", "mongo"]);
for (let i = 0; i < 3; i++) show(`copies+${i * 0.2 - 0.1}`, "m" + i);
flip("change", "m0a", "m0b"); pop("change+0.5", "m1t"); pop("change+0.65", "m2t");
for (const i of [1, 2]) { const at = `every+${(i - 1) * 0.45}`; flip(at, `m${i}a`, `m${i}b`); shut(at, `m${i}t`); }
// 6
hide("family-0.8", ["m0", "m1", "m2"]);
const kind = (at, i) => add(at, "kind" + i, { o: 1, y: 205 + i * 304 }, 0.5);
kind("family-0.4", 0); show("family", ["dbs0", "use0"]);
kind("kv-0.2", 1); show("redis", "dbs1"); add("redis+0.6", "kvWire", { v: 1 }, 0.5, "both"); show("sess", "use1");
kind("wide-0.2", 2); show("cass", "dbs2"); show("writes+2.2", "use2");
kind("graph-0.2", 3); show("neo", "dbs3"); add("rels", "hop", { v: 1 }, 1.4, "both"); show("rels+1", "use3");
// 7
hide("joins-1", ["kind0", "kind1", "kind2", "kind3"]);
pop("joins-0.5", "big");
for (let i = 0; i < 12; i++) { const at = `joins+${i * 0.17 - 0.1}`; add(at, "ch" + i, { s: 1 }, 0.3, "back"); add(at, "ch" + i, { x: 540 + ((i % 4) - 1.5) * 108, y: 395 + Math.floor(i / 4) * 112 - 10 }, 0.45); }
show("scale+0.5", "bigRing"); pop("scale+0.5", "full");
shut("split-0.4", ["big", "full"]); hide("split-0.4", "bigRing");
for (let i = 0; i < 4; i++) pop(`split+${i * 0.07 - 0.2}`, "mac" + i);
const place = {};
for (let i = 0; i < 12; i++) { const k = (i * 7 + 2) % 4, n = (place[k] = (place[k] ?? -1) + 1); add(`split+${0.1 + i * 0.06}`, "ch" + i, { x: mx(k), y: 832 + n * 98 }, 0.7, "both"); }
pop("key", "keyTag"); shut("one-1.5", "keyTag"); pop("one-1.3", "q0"); add("one-1.2", "routes", { v: 1 }, 0.4);
add("one-0.2", "toOne", { v: 1 }, 0.5, "both"); show("one+0.2", "lit2"); pop("one+0.4", "n1");
shut("other-0.5", ["q0", "n1"]); hide("other-0.5", ["lit2", "toOne"]); pop("other-0.2", "q1");
add("all-0.2", "toAll", { v: 1 }, 0.5, "both"); show("all+0.2", ["lit0", "lit1", "litX", "lit3"]); pop("all+0.4", "n4");
shut("sqltoo-0.2", ["q1", "n4"]); hide("sqltoo-0.2", ["lit0", "lit1", "litX", "lit3", "toAll", "routes"]); for (let i = 0; i < 12; i++) shut("sqltoo-0.1", "ch" + i);
shut("sqltoo+0.1", ["mac1", "mac2"]); show("sqltoo+0.5", ["sCus", "sOrd"]); add("sqltoo+1.3", "net", { v: 1 }, 0.9, "both"); show("sqltoo+1.5", "netT");
// 8
hide("start-0.9", ["sCus", "sOrd", "net", "netT"]); shut("start-0.9", ["mac0", "mac3"]);
for (let i = 0; i < 3; i++) { pop(`start+${i * 0.5 - 0.2}`, "ask" + i); shut("conn-1.1", "ask" + i); }
show("conn-0.8", "cS"); show("conn-0.6", "cN");
for (const [mark, id] of [["conn-0.2", "p0"], ["rules-0.2", "p1"], ["predict-0.4", "p2"], ["known-0.2", "p3"], ["badly-0.9", "p4"]]) add(mark, id, { o: 1, x: 110 }, 0.45);
pop("def", "dflt"); pop("built-0.1", "pick");
pop("both-1", "app"); add("both-0.7", "wB", { v: 1 }, 0.5); pop("both-0.3", "dbP"); pop("both", "dbR");
export const moves = m;

// ---- What plain moving cannot do: headings, lines that draw themselves, falling writes, the slow round trip.
const heads = [["", "One order, two shapes"], ["SQL", "Facts in tables"], ["SQL", "Checks and joins"], ["SQL", "All or nothing"], ["NoSQL", "Documents"], ["NoSQL", "Four kinds"], ["NoSQL", "Many machines"], ["", "How to choose"]];
export function draw(now, before, $, t) {
	const i = timeline.scenes.findLastIndex((s) => s.start <= t), kind = t > timeline.marks.sqltoo - 0.2 && i === 6 ? "SQL" : heads[i][0], head = heads[i][1], w = kind ? kind.length * 30 + 48 : 0;
	$("kindBox").setAttribute("width", w);
	$("kindBox").setAttribute("fill", kind === "SQL" ? C.cus : C.nosql);
	$("kindText").setAttribute("x", 60 + w / 2);
	$("kindText").textContent = kind;
	$("head").setAttribute("x", 60 + w + (w && 28));
	$("head").textContent = head;
	for (const [id, v] of Object.entries(now)) if ("v" in v) for (const p of $(id).querySelectorAll(".draw")) {
		p.style.strokeDashoffset = 1 - v.v;
		p.style.opacity = v.v < 0.01 ? 0 : 1;
	}
	const wet = t - timeline.marks.writes;
	[...$("rain").children].forEach((c, n) => {
		const k = (wet * 1.3 + n / 12) % 1;
		c.setAttribute("cx", 88 + (n % 3) * 110);
		c.setAttribute("cy", 20 + k * 118);
		c.style.opacity = wet < 0 ? 0 : Math.min(1, (1 - k) * 5, k * 5);
	});
	const line = $("net").querySelector("path"), trip = now.net.v === 1 ? t - timeline.marks.sqltoo - 2.2 : -1;
	const at = line.getPointAtLength(line.getTotalLength() * (1 - Math.abs(1 - ((Math.max(0, trip) / 1.1) % 2))));
	$("ping").setAttribute("cx", at.x);
	$("ping").setAttribute("cy", at.y);
	$("ping").style.opacity = trip > 0 ? (now.net.o ?? 1) : 0;
}

export const check = {
	ask: "Your chat app keeps messages in Cassandra, split by channel_id. Opening a channel is fast. Now support wants every message one user sent, in all channels. What happens?",
	options: [
		["There is no fast path: it would have to search every machine", true, "Right. user_id isn't the key, so Cassandra can't tell which machine to ask. The usual fix is a second table, split by user_id, written together with the first. You pay with a copy."],
		["It's just as fast, because every message has a user_id", false, "Not yet. Having the field isn't enough. Only the key tells Cassandra which machine holds the data, and this key is channel_id. So every machine would have to search."],
		["Cassandra joins the messages with a users table", false, "Cassandra has no joins. And a join wouldn't help here: user_id still isn't the key, so every machine would have to search."],
	],
};
