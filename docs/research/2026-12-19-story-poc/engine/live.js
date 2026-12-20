// The live player: each scene has its own sound, and is added to the story when it arrives.
const voice = $("voice"), silence = URL.createObjectURL(new Blob([Uint8Array.from(atob("UklGRvQHAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YdAHAAA="), (c) => c.charCodeAt()), new Uint8Array(2000).fill(128)], { type: "audio/wav" }));
const download = async (url, tries = 6) => {
	try {
		const r = await fetch(url);
		if (r.ok) return await r.blob();
	} catch {}
	if (tries < 2) throw Error("The sound did not arrive");
	await new Promise((r) => setTimeout(r, 1000)); // a phone on the move loses its connection now and then
	return download(url, tries - 1);
};
// A phone would lock itself during the wait or the story.
let awake;
const stayAwake = async () => {
	if (document.hidden || document.body.classList.contains("asking") || (awake && !awake.released)) return;
	awake = await navigator.wakeLock?.request("screen").catch(() => {});
};
document.addEventListener("visibilitychange", stayAwake);
let run = 0, current, source, sounds, now, t, playing, waiting, over, speed = 1, asked, started, readyIn;

function clear() {
	run++;
	source?.close();
	sounds?.forEach(URL.revokeObjectURL);
	for (const list of [timeline.scenes, timeline.words, story, moves, steps, lines, painted, stages]) list.length = 0;
	stage = undefined;
	timeline.marks = {};
	timeline.duration = 0;
	for (const k of Object.keys(base)) if (k !== "cam") delete base[k];
	$("cam").replaceChildren();
	$("parts").replaceChildren();
	$("caption").replaceChildren();
	shownLine = undefined;
	sounds = [];
	now = t = 0;
	playing = waiting = over = false;
	started = readyIn = undefined;
	$("save").hidden = true;
	show();
}

function add({ scene, words, length }, sound) {
	const i = story.length, start = timeline.duration;
	timeline.scenes.push({ start, voice: start, think: scene.wait && [start + length - scene.wait, start + length] });
	for (const w of words) {
		if (w.mark) timeline.marks[`s${i}${w.mark}`] ??= start + w.start;
		timeline.words.push({ text: w.text, scene: i, start: start + w.start, end: start + w.end });
	}
	timeline.duration += length;
	story.push(scene);
	sounds.push(sound);
	addScene(scene, i);
	addMoves(moves.splice(0));
	addWords(timeline.words.filter((w) => w.scene === i));
	const b = document.createElement("button");
	b.append(document.createElement("i"));
	b.setAttribute("aria-label", `Go to part ${i + 1}`);
	b.onclick = () => go(i);
	$("parts").append(b);
	if (waiting) go(i, true);
}

function render() {
	if (!story.length) return;
	const all = state(t);
	for (const [id, v] of Object.entries(all)) {
		const el = $(id);
		if (id !== "cam") el.setAttribute("transform", `translate(${v.x ?? 0} ${v.y ?? 0}) scale(${(v.s ?? 1) * (v.sx ?? 1)} ${v.s ?? 1})`);
		el.style.opacity = v.o ?? 1;
	}
	draw(all, null, $);
	caption(t);
	[...$("parts").children].forEach((b, i) => {
		const { start } = timeline.scenes[i], end = timeline.scenes[i + 1]?.start ?? timeline.duration;
		b.firstChild.style.transform = `scaleX(${Math.min(1, Math.max(0, (t - start) / (end - start)))})`;
	});
}

function show() {
	document.body.classList.toggle("playing", playing);
	document.body.classList.toggle("waiting", waiting && story.length > 0);
	$("play").setAttribute("aria-label", playing ? "Pause" : "Play");
	$("status").hidden = story.length > 0 || document.body.classList.contains("asking");
}

async function play() {
	playing = true;
	over = waiting = false;
	show();
	voice.playbackRate = speed;
	try {
		await voice.play();
		started ??= (performance.now() - asked) / 1000;
	} catch (e) {
		if (e.name !== "AbortError") (playing = false), show(); // the phone wants a tap first; the play button is right there
	}
}
function go(i, start = playing) {
	now = i;
	t = timeline.scenes[i].start;
	over = waiting = false;
	voice.src = sounds[i];
	voice.defaultPlaybackRate = speed;
	render();
	if (start) play();
}
function next() {
	if (now + 1 < story.length) return go(now + 1, true);
	if (!readyIn) return (waiting = true), show(); // the next scene is still being made
	playing = false;
	over = true;
	show();
	ask(true);
}
voice.onended = () => playing && sounds[now] === voice.src && next();
const toggle = () => {
	if (!story.length) return;
	if (over) return go(0, true);
	if (!playing) return play();
	playing = false;
	voice.pause();
	show();
};
$("stage").onclick = $("play").onclick = toggle;
$("next").onclick = () => now + 1 < story.length && go(now + 1);
$("prev").onclick = () => story.length && go(voice.currentTime > 1.5 ? now : Math.max(0, now - 1));
$("speed").onclick = () => {
	const all = [1, 1.25, 1.5, 2];
	voice.playbackRate = voice.defaultPlaybackRate = speed = all[(all.indexOf(speed) + 1) % all.length];
	$("speed").textContent = speed + "×";
};

function ask(after) {
	awake?.release();
	awake = undefined;
	document.body.classList.add("asking");
	$("question").hidden = false;
	$("new").hidden = true;
	$("question").querySelector("button").disabled = false;
	if (after) {
		$("topic").value = "";
		$("question").querySelector("label").textContent = "What next?";
	}
	$("note").textContent = started && readyIn ? `Last story: started after ${started.toFixed(1)} s, all of it ready after ${readyIn.toFixed(1)} s, ${Math.round(timeline.duration)} s long.` : "";
	show();
}
$("new").onclick = () => {
	playing = false;
	voice.pause();
	ask(true);
};
$("topic").onkeydown = (e) => {
	if (e.key === "Enter" && !e.shiftKey) (e.preventDefault(), $("question").requestSubmit());
};
$("question").onsubmit = async (e) => {
	e.preventDefault();
	const topic = $("topic").value.trim() || $("topic").placeholder, button = $("question").querySelector("button");
	asked = performance.now();
	// Phones only allow sound that a tap started, so the tap starts a silent one and the story takes over.
	voice.src = silence;
	voice.play().catch(() => {});
	button.disabled = true;
	const reply = await fetch("story", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ topic }) }).then(async (r) => ({ ok: r.ok, ...(await r.json()) }), () => ({ message: "Brick did not answer." }));
	if (!reply.ok) return (button.disabled = false), ($("note").textContent = reply.message ?? "That did not work. Try again.");
	$("topic").blur();
	follow(reply.id);
};
// Plays a story of the server, also one that someone else asked for. Its address can be sent around.
function follow(id) {
	history.replaceState(null, "", "#" + id);
	document.body.classList.remove("asking");
	$("question").hidden = true;
	$("new").hidden = false;
	$("status").textContent = "Planning the story, about 30 seconds";
	clear();
	waiting = playing = true;
	show();
	const mine = run;
	current = id;
	stayAwake();
	let order = Promise.resolve();
	source = new EventSource(`events/${id}`);
	source.addEventListener("scene", (e) => {
		const scene = JSON.parse(e.data), sound = download(scene.audio);
		sound.catch(() => {});
		order = order.then(async () => {
			const url = URL.createObjectURL(await sound);
			if (mine === run) add(scene, url), show();
		}).catch(() => {});
	});
	source.addEventListener("planned", () => mine === run && ($("status").textContent = "Writing the first scene…"));
	source.addEventListener("done", () => {
		source.close();
		order = order.then(() => {
			if (mine !== run) return;
			readyIn = (performance.now() - (asked ?? 0)) / 1000;
			saving();
			$("save").hidden = !story.length;
			if (waiting && story.length) next();
		});
	});
	source.addEventListener("failed", (e) => {
		source.close();
		if (mine !== run) return;
		ask();
		$("note").textContent = `That story did not work: ${JSON.parse(e.data).message}`;
	});
	// A story the server no longer has.
	source.onerror = () => source.readyState === EventSource.CLOSED && mine === run && !story.length && (ask(), ($("note").textContent = "That story is gone. Ask for it again."));
}

// The computer makes the video, the phone only downloads it. A finished one stays there, so a second tap downloads it at once.
const saving = (short = "Save", full = "Save video", busy = false) => (($("save").textContent = short), $("save").setAttribute("aria-label", full), ($("save").disabled = busy));
$("save").onclick = async () => {
	const mine = run, film = `film/${current}`, from = performance.now();
	const state = (how) => fetch(film, how).then((r) => r.json()).then((r) => r.state, () => undefined); // no answer: ask again
	saving("0 s", "Making video…", true);
	let now = await state({ method: "POST", headers: { "content-type": "application/json" } });
	for (let lost = 0; now !== "ready" && now !== "failed" && lost < 10; now = await state()) {
		lost = now ? 0 : lost + 1;
		await new Promise((r) => setTimeout(r, 1000));
		if (mine !== run) return;
		const s = `${Math.round((performance.now() - from) / 1000)} s`;
		saving(s, `Making video… ${s}`, true);
	}
	if (mine !== run) return;
	if (now !== "ready") return saving("Retry", "No video. Try again");
	saving("Saved", "Download video again");
	Object.assign(document.createElement("a"), { href: film + "/file", download: "" }).click();
};

const frame = () => {
	if (playing && !waiting && story.length && sounds[now] === voice.src) (t = Math.min(timeline.scenes[now].start + voice.currentTime, timeline.scenes[now + 1]?.start ?? timeline.duration)), render();
	requestAnimationFrame(frame);
};
clear();
ask();
frame();
if (location.hash.length > 1) follow(location.hash.slice(1));
