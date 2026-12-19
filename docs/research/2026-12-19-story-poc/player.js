// Draws the story at any moment t. The player and the MP4 both call render(t), so they always match.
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
const steps = moves.map(([at, who, values, seconds, kind]) => {
	if (!base[who]) throw Error("Nobody is called " + who);
	return { at: when(at), who, values, seconds, kind };
}).sort((a, b) => a.at - b.at);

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
let sentence = [];
for (const w of timeline.words) {
	sentence.push(w);
	if (/[.?!]$/.test(w.text)) (split(sentence), (sentence = []));
}
let shownLine;
function caption(t) {
	// A part's first line shows as soon as the part starts, so a jump never lands on the old caption. Audio rounds a jump down a hair, hence the 0.01.
	const line = lines.findLast(([w], i) => (w.scene === lines[i - 1]?.[0].scene ? w.start - 0.15 : timeline.scenes[w.scene].start) <= t + 0.01);
	if (line !== shownLine) {
		shownLine = line;
		$("caption").replaceChildren(...line.flatMap((w) => [Object.assign(document.createElement("span"), { textContent: w.text }), " "]));
	}
	for (const [i, el] of [...$("caption").children].entries())
		el.className = t < line[i].start ? "" : t < (line[i + 1]?.start ?? line[i].end) ? "now" : "said";
}

function render(t) {
	const now = state(t), before = state(Math.max(0, t - 0.04));
	const { x, y, s } = now.cam, w = 540 / s, h = 740 / s;
	const cx = Math.min(1080 - w, Math.max(w, x)), cy = Math.min(1480 - h, Math.max(h, y));
	for (const [id, v] of Object.entries(now)) {
		const el = $(id);
		el.setAttribute("transform", id === "cam" ? `translate(540 740) scale(${s}) translate(${-cx} ${-cy})`
			: `translate(${v.x ?? 0} ${v.y ?? 0}) rotate(${v.r ?? 0}) scale(${(v.s ?? 1) * (v.sx ?? 1)} ${(v.s ?? 1) * (v.sy ?? 1)})`);
		el.style.opacity = v.o ?? 1;
	}
	draw(now, before, $, t);
	caption(t);
	const scenes = timeline.scenes;
	[...$("parts").children].forEach((b, i) => {
		const end = scenes[i + 1]?.start ?? timeline.duration;
		b.firstChild.style.transform = `scaleX(${Math.min(1, Math.max(0, (t - scenes[i].start) / (end - scenes[i].start)))})`;
	});
}

$("parts").append(...timeline.scenes.map((s, i) => {
	const b = document.createElement("button");
	b.append(document.createElement("i"));
	b.setAttribute("aria-label", `Go to part ${i + 1}`);
	b.onclick = () => seek(s.start);
	return b;
}));

const audio = $("voice"), card = $("check");
let ended = false;
function seek(t) {
	audio.currentTime = Math.max(0, Math.min(timeline.duration - 0.05, t));
	ended = false;
	card.hidden = true;
	render(audio.currentTime);
}
const toggle = () => {
	if (ended) seek(0);
	audio.paused ? audio.play() : audio.pause();
};
audio.onplay = audio.onpause = () => {
	document.body.classList.toggle("playing", !audio.paused);
	$("play").setAttribute("aria-label", audio.paused ? "Play" : "Pause");
};
audio.onended = () => ((ended = true), (card.hidden = !check));
$("stage").onclick = $("play").onclick = toggle;
$("again").onclick = () => (seek(0), audio.play());
const jump = (d) => {
	const i = timeline.scenes.findLastIndex((s) => s.start <= audio.currentTime + 0.01);
	const back = d < 0 && audio.currentTime - timeline.scenes[i].start > 1.5;
	seek(timeline.scenes[Math.max(0, Math.min(timeline.scenes.length - 1, back ? i : i + d))].start);
};
$("prev").onclick = () => jump(-1);
$("next").onclick = () => jump(1);
$("speed").onclick = () => {
	const all = [1, 1.25, 1.5, 2];
	audio.playbackRate = all[(all.indexOf(audio.playbackRate) + 1) % all.length];
	$("speed").textContent = audio.playbackRate + "×";
};
addEventListener("keydown", (e) => {
	if (e.target.closest("button") && (e.key === " " || e.key === "Enter")) return;
	if (e.key === " ") (e.preventDefault(), toggle());
	if (e.key === "ArrowLeft") jump(-1);
	if (e.key === "ArrowRight") jump(1);
});
if (check) $("ask").textContent = check.ask;
if (check) $("options").append(...check.options.map(([text, right, why]) => {
	const b = document.createElement("button");
	b.textContent = text;
	b.onclick = () => {
		for (const other of $("options").children) other.className = "";
		b.className = right ? "right" : "wrong";
		$("why").textContent = why;
	};
	return b;
}));
const tick = () => {
	if (!audio.paused) render(audio.currentTime);
	requestAnimationFrame(tick);
};
render(0);
if (!document.body.classList.contains("film")) tick();
Object.assign(window, { render });
