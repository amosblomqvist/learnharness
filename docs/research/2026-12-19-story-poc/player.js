// The film player. Draws the story at any moment t; the player and the MP4 both call render(t), so they always match.
addMoves(moves);
addWords(timeline.words);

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
