// What the film player and the live player share: where everything is at a moment t, and the caption.
const $ = (id) => document.getElementById(id);
const ease = {
	line: (k) => k,
	in: (k) => k * k,
	out: (k) => 1 - (1 - k) ** 3,
	both: (k) => (k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2),
	back: (k) => 1 + 2.4 * (k - 1) ** 3 + 1.4 * (k - 1) ** 2,
};
const when = (text) => {
	if (typeof text === "number") return text;
	const [, mark, plus] = text.match(/^([a-z]+\d*)(.*)$/i);
	if (!(mark in timeline.marks)) throw Error("No spoken word is marked " + mark);
	return timeline.marks[mark] + (plus.match(/[+-]*[\d.]+/g) ?? []).reduce((n, s) => n + Number(s.replace("+-", "-")), 0);
};
const steps = [];
const addMoves = (list) => {
	steps.push(...list.map(([at, who, values, seconds, kind]) => {
		if (!base[who]) throw Error("Nobody is called " + who);
		return { at: when(at), who, values, seconds, kind };
	}));
	steps.sort((a, b) => a.at - b.at);
};

function state(t) {
	const now = structuredClone(base);
	for (const { at, who, values, seconds, kind } of steps) {
		if (at > t) break;
		const k = ease[kind](Math.min(1, (t - at) / seconds));
		for (const [key, to] of Object.entries(values)) {
			const from = now[who][key] ?? { s: 1, sx: 1, sy: 1, o: 1 }[key] ?? 0;
			now[who][key] = from + (to - from) * k;
		}
	}
	return now;
}

// One sentence at a time. A long sentence splits near its middle, at a comma when there is one.
const lines = [];
const split = (words) => {
	const size = (w) => w.reduce((n, x) => n + x.text.length + 1, 0);
	if (size(words) <= 52) return lines.push(words);
	const cost = (i) => Math.abs(size(words.slice(0, i)) - size(words.slice(i))) - (/[,;]$/.test(words[i - 1].text) ? 22 : 0);
	const cut = words.map((_, i) => i).slice(1).reduce((best, i) => (cost(i) < cost(best) ? i : best));
	split(words.slice(0, cut));
	split(words.slice(cut));
};
const addWords = (words) => {
	let sentence = [];
	for (const w of words) {
		sentence.push(w);
		if (/[.?!]$/.test(w.text)) (split(sentence), (sentence = []));
	}
	if (sentence.length) split(sentence);
};
let shownLine;
function caption(t) {
	// Time to guess: a line under the question runs out.
	const guess = timeline.scenes.find((s) => s.think && s.think[0] <= t && t < s.think[1])?.think;
	$("think").style.transform = `scaleX(${guess ? 1 - (t - guess[0]) / (guess[1] - guess[0]) : 0})`;
	// A part's first line shows as soon as the part starts, so a jump never lands on the old caption. Audio rounds a jump down a hair, hence the 0.01.
	const line = lines.findLast(([w], i) => (w.scene === lines[i - 1]?.[0].scene ? w.start - 0.15 : timeline.scenes[w.scene].start) <= t + 0.01);
	if (line !== shownLine) {
		shownLine = line;
		$("caption").replaceChildren(...line.flatMap((w) => [Object.assign(document.createElement("span"), { textContent: w.text }), " "]));
	}
	for (const [i, el] of [...$("caption").children].entries())
		el.className = t < line[i].start ? "" : t < (line[i + 1]?.start ?? line[i].end) ? "now" : "said";
}
