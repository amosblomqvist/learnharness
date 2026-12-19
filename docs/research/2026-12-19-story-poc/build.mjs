// node build.mjs <cache|sql|index> [--video|--sheet]   Narration -> voice -> word times -> one HTML file, and the MP4 from the same drawing.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";

const name = process.argv[2];
if (!/^\w+$/.test(name ?? "")) throw Error("Which story? node build.mjs <cache|sql|index> [--video|--sheet]");
const dir = import.meta.dirname, data = join(dir, name + ".story.json");
// A story is either data for the ready-made parts, or narration with its own drawing code.
const story = existsSync(data) && JSON.parse(readFileSync(data, "utf8"));
const { title, about, voice, spoken, scenes } = story ? fromData(story) : await import(`./${name}.story.js`);
const tmp = join(dir, ".build", name), out = join(dir, name + "-story");
mkdirSync(tmp, { recursive: true });
const ff = (...a) => execFileSync("ffmpeg", ["-loglevel", "error", "-y", ...a], { maxBuffer: 1 << 30 });

function fromData({ title, about, scenes }) {
	return { title, about, voice: "michael", spoken: { SQL: "sequel", NoSQL: "no sequel" },
		// Marks are unique in a scene, so each gets its scene's number.
		scenes: scenes.map((s, i) => ({ say: s.say.replace(/\{(\w+)\}/g, `{s${i}$1}`) })) };
}
// "mia@x.io" and "lower(email)" need help to be read aloud.
const aloud = (w) => w.replace(/@/g, " at ").replace(/(\w)\.(?=\w)/g, "$1 dot ");

// 1. Words, marks and what the voice should actually say.
const parsed = scenes.map(({ say, hold = 0 }) => {
	const words = say.split(/\s+/).map((raw) => {
		const [, mark, text] = raw.match(/^(?:\{(\w+)\})?(.+)$/);
		const bare = text.replace(/[^\w']/g, "");
		return { mark, text, speak: spoken[bare] ? text.replace(bare, spoken[bare]) : aloud(text) };
	});
	return { words, hold, text: words.map((w) => w.speak).join(" ") };
});

// 2. Speak only the lines that changed.
const jobs = parsed.map((s, i) => ({ text: s.text, out: join(tmp, `${i}.wav`), note: join(tmp, `${i}.txt`) }));
const stale = jobs.filter((j) => !existsSync(j.out) || !existsSync(j.note) || readFileSync(j.note, "utf8") !== voice + j.text);
if (stale.length) {
	execFileSync("uv", ["run", "-q", join(dir, "voice.py"), voice], { input: JSON.stringify(stale), stdio: ["pipe", "inherit", "inherit"] });
	for (const j of stale) writeFileSync(j.note, voice + j.text);
}

// 3. Time every word. Borrows the aligner T3 Code already installed on this machine.
async function align(audioFile, text) {
	const kept = audioFile.replace(".wav", ".words.json");
	if (existsSync(kept)) {
		const { key, words } = JSON.parse(readFileSync(kept, "utf8"));
		if (key === voice + text) return words;
	}
	aligner ??= await loadAligner();
	const raw = ff("-i", audioFile, "-f", "f32le", "-ac", "1", "-ar", "16000", "-");
	const samples = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
	const words = aligner.align({ audio: { samples, sampleRate: 16000, channels: 1 }, text, language: "en" });
	writeFileSync(kept, JSON.stringify({ key: voice + text, words }));
	return words;
}
let aligner;
async function loadAligner() {
	const t3 = join(homedir(), ".local/share/t3-phonon/t3code"), speech = join(homedir(), ".t3/userdata/speech");
	const { bindAudioCpp } = await import(join(t3, "packages/audio-cpp/src/bindings.ts"));
	const koffi = createRequire(join(t3, "node_modules/.pnpm/koffi@3.3.6/node_modules/koffi/package.json"))("koffi");
	return bindAudioCpp(koffi, join(speech, "runtime/audio-cpp-t3-2026.11.30-linux-x64/libs/libaudiocpp.so"))
		.loadAligner(join(speech, "models/mms-forced-aligner-q4_k.gguf"), { backend: process.env.ALIGN ?? "vulkan", threads: 6 });
}
let clock = 0.5;
const timeline = { scenes: [], words: [], marks: {} };
for (const [i, s] of parsed.entries()) {
	const found = await align(jobs[i].out, s.text);
	const want = s.words.reduce((n, w) => n + w.speak.split(" ").length, 0);
	if (found.length !== want) throw Error(`Scene ${i + 1}: ${found.length} timed words for ${want} spoken: ${found.map((w) => w.word)}`);
	let k = 0;
	for (const w of s.words) {
		const first = found[k], last = found[(k += w.speak.split(" ").length) - 1];
		if (w.mark in timeline.marks) throw Error("Mark used twice: " + w.mark);
		if (w.mark) timeline.marks[w.mark] = +(clock + first.startSeconds).toFixed(3);
		timeline.words.push({ text: w.text, scene: i, start: +(clock + first.startSeconds).toFixed(3), end: +(clock + last.endSeconds).toFixed(3) });
	}
	const length = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", jobs[i].out]));
	s.at = clock;
	timeline.scenes.push({ start: i ? clock : 0, voice: clock });
	clock += length + 0.35 + s.hold;
}
aligner?.dispose();
timeline.duration = +clock.toFixed(3);
writeFileSync(join(tmp, "timeline.json"), JSON.stringify(timeline, null, 1));
console.log(`${timeline.duration.toFixed(1)}s, ${timeline.words.length} words timed`);

// 4. One self-contained page.
const track = join(tmp, "voice.m4a");
ff(...jobs.flatMap((j) => ["-i", j.out]), "-filter_complex",
	parsed.map((s, i) => `[${i}]aresample=48000,adelay=${Math.round(s.at * 1000)}:all=1[a${i}]`).join(";") + ";" +
	parsed.map((_, i) => `[a${i}]`).join("") + `amix=${parsed.length}:normalize=0:duration=longest,loudnorm=I=-16:TP=-1.5,apad=whole_dur=${timeline.duration}`,
	"-ar", "48000", "-ac", "1", "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", track);
const read = (file) => readFileSync(join(dir, file), "utf8");
const art = story ? { css: read("parts.css"), svg: "" } : await import(`./${name}.art.js`);
const repo = join(dir, "../../..");
const font = (family) => readFileSync(join(repo, `node_modules/@fontsource-variable/${family}/files/${family}-latin-wght-normal.woff2`), "base64");
const code = `const timeline=${JSON.stringify(timeline)};\n` + (story ? `const story=${JSON.stringify(story.scenes).replaceAll("</", "<\\/")};\n` + read("parts.js") : read(name + ".art.js").replace(/^export /gm, "")) + read("player.js");
const parts = { TITLE: title, ABOUT: about, FONT: font("geist"), MONO: font("geist-mono"), CSS: art.css ?? "", SVG: art.svg, AUDIO: readFileSync(track, "base64"), CODE: code };
const page = read("player.html").replace(/\/\*(TITLE|ABOUT|FONT|MONO|CSS|SVG|AUDIO|CODE)\*\//g, (_, k) => parts[k]);
writeFileSync(out + ".html", page);
console.log(name + "-story.html", (page.length / 1e6).toFixed(1) + " MB");

// 5. The film: ask the same page for every frame.
if (process.argv.includes("--video") || process.argv.includes("--sheet")) {
	const puppeteer = createRequire(join(repo, "package.json"))("puppeteer-core").default ?? createRequire(join(repo, "package.json"))("puppeteer-core");
	const sheet = !process.argv.includes("--video"), fps = sheet ? 1 : 30, total = Math.floor(timeline.duration * fps);
	const frames = join(tmp, sheet ? "sheet" : "frames");
	rmSync(frames, { recursive: true, force: true });
	mkdirSync(frames);
	const film = join(tmp, "film.html");
	writeFileSync(film, page.replace("<body>", '<body class="film">'));
	await Promise.all([...Array(8)].map(async (_, n, all) => {
		// One browser each: tabs of one window wait for each other to be in front.
		const browser = await puppeteer.launch({ executablePath: process.env.CHROME ?? "/usr/bin/chromium", args: ["--hide-scrollbars"] });
		const tab = await browser.newPage();
		tab.on("pageerror", (e) => { throw e; });
		await tab.setViewport({ width: sheet ? 360 : 1080, height: sheet ? 640 : 1920 });
		await tab.goto("file://" + film);
		await tab.evaluate(() => document.fonts.ready);
		for (let f = n; f < total; f += all.length) {
			await tab.evaluate((t) => window.render(t), f / fps);
			await tab.screenshot({ path: join(frames, String(f).padStart(5, "0") + ".jpg"), type: "jpeg", quality: 92, optimizeForSpeed: true });
		}
		await browser.close();
	}));
	if (!sheet) ff("-framerate", String(fps), "-i", join(frames, "%05d.jpg"), "-i", track, "-c:v", "libx264", "-crf", "20", "-preset", "medium", "-pix_fmt", "yuv420p", "-c:a", "copy", "-movflags", "+faststart", out + ".mp4");
	console.log(total + " frames");
}
