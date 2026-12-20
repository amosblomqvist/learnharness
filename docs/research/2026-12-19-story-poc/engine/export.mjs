// node engine/export.mjs <story address or id> [file.mp4]   Turns a story the engine still has into an MP4.
// The sound and word times are the ones already made. A browser writes every frame that differs from the one before as SVG,
// and fframes draws and encodes those on the graphics card, or on the processor if that doesn't work (or with CPU=1).
import { execFile } from "node:child_process";
import { existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const dir = join(import.meta.dirname, ".."), repo = join(dir, "../../.."), engine = process.env.ENGINE ?? "http://127.0.0.1:8796/";
const id = process.argv[2]?.split("#").at(-1), fps = 30, tool = join(dir, ".build", "film"), run = promisify(execFile);
if (!/^[\w-]{36}$/.test(id ?? "")) throw Error("Which story? node engine/export.mjs <address or id> [file.mp4]");
if (!existsSync(join(tool, "story-film"))) throw Error("Run engine/setup-film.sh first");
const out = process.argv[3] ?? join(dir, ".build", "export", id + ".mp4"), t0 = performance.now(), at = () => ((performance.now() - t0) / 1000).toFixed(1) + "s";
mkdirSync(join(out, ".."), { recursive: true });

// 1. The story, as the live page gets it. If it is still being made, this waits for the rest.
const got = [];
const events = await fetch(engine + "events/" + id);
if (!events.ok) throw Error("The engine doesn't have this story any more");
let text = "", over;
const decoder = new TextDecoder();
for await (const chunk of events.body) {
	text += decoder.decode(chunk, { stream: true });
	for (let i; (i = text.indexOf("\n\n")) >= 0; text = text.slice(i + 2)) {
		const type = text.slice(0, i).match(/^event: (\w+)/m)?.[1], data = text.slice(0, i).match(/^data: (.*)/m)?.[1];
		if (type === "scene") got.push(JSON.parse(data));
		if (type === "done" || type === "failed") over = type;
	}
	if (over) break;
}
if (!got.length) throw Error("This story has no scenes");
const tmp = mkdtempSync(join(dir, ".build", "export-"));
process.on("exit", () => { if (process.env.KEEP) console.log(tmp); else rmSync(tmp, { recursive: true, force: true }); });
const sounds = await Promise.all(got.map(async ({ audio }, i) => {
	const file = join(tmp, i + ".m4a");
	writeFileSync(file, Buffer.from(await (await fetch(engine + audio)).arrayBuffer()));
	return file;
}));
const timeline = { scenes: [], words: [], marks: {}, duration: 0 };
for (const [i, { scene, words, length }] of got.entries()) {
	const start = timeline.duration;
	timeline.scenes.push({ start, voice: start, think: scene.wait ? [start + length - scene.wait, start + length] : undefined });
	for (const w of words) {
		if (w.mark) timeline.marks[`s${i}${w.mark}`] ??= start + w.start;
		timeline.words.push({ text: w.text, scene: i, start: start + w.start, end: start + w.end });
	}
	timeline.duration += length;
}
console.log(at(), got.length, "scenes,", timeline.duration.toFixed(0), "s");

// 2. The film page, drawn by the same code as the live one, and its frames as SVG.
const read = (f) => readFileSync(join(dir, f), "utf8"), font = (f) => readFileSync(join(repo, `node_modules/@fontsource-variable/${f}/files/${f}-latin-wght-normal.woff2`), "base64");
const code = `const timeline=${JSON.stringify(timeline)};\nconst story=${JSON.stringify(got.map((g) => g.scene)).replaceAll("</", "<\\/")};\n` + ["icons.js", "parts.js", "stage.js", "player.js", "engine/frames.js"].map(read).join("");
const fill = { TITLE: "Story", ABOUT: "", FONT: font("geist"), MONO: font("geist-mono"), CSS: read("parts.css"), SVG: "", AUDIO: "", CODE: code };
const film = join(tmp, "film.html");
writeFileSync(film, read("player.html").replace(/\/\*(TITLE|ABOUT|FONT|MONO|CSS|SVG|AUDIO|CODE)\*\//g, (_, k) => fill[k]).replace("<body>", '<body class="film">'));

const sound = join(tmp, "sound.m4a"), sounding = run("ffmpeg", ["-loglevel", "error", "-y", ...sounds.flatMap((s) => ["-i", s]), "-filter_complex",
	sounds.map((_, i) => `[${i}]aresample=48000,adelay=${Math.round(timeline.scenes[i].start * 1000)}:all=1[a${i}]`).join(";") + ";" + sounds.map((_, i) => `[a${i}]`).join("") + `amix=${sounds.length}:normalize=0:duration=longest,loudnorm=I=-16:TP=-1.5,apad=whole_dur=${timeline.duration}`,
	"-ar", "48000", "-ac", "1", "-c:a", "aac", "-b:a", "96k", sound]);
sounding.catch(() => {}); // reported below, where it is needed
const puppeteer = createRequire(join(repo, "package.json"))("puppeteer-core");
const chrome = process.env.CHROME ?? globSync(join(homedir(), ".cache/ms-playwright/chromium_headless_shell-*/*/chrome-headless-shell")).sort().at(-1) ?? "/usr/bin/chromium";
// Without the last option this browser rounds the width of every letter, and the words don't fit where it says they are.
const browser = await (puppeteer.default ?? puppeteer).launch({ executablePath: chrome, headless: chrome.includes("headless-shell") ? "shell" : true, args: ["--hide-scrollbars", "--font-render-hinting=none"] });
const total = Math.floor(timeline.duration * fps), list = join(tmp, "frames.tsv");
let moments;
try {
	const tab = await browser.newPage(), broken = new Promise((_, no) => tab.on("pageerror", no));
	await tab.setViewport({ width: 1080, height: 1920 });
	await Promise.race([broken, tab.goto("file://" + film)]);
	await tab.evaluate(() => document.fonts.ready);
	const frames = await Promise.race([broken, tab.evaluate((n, f) => window.frames(n, f), total, fps)]);
	writeFileSync(list, frames);
	moments = frames.split("\n").map((l) => parseInt(l));
} finally {
	await browser.close();
}
console.log(at(), moments.length, "of", total, "frames differ");

// 3. fframes draws and encodes them, one after another.
const drawn = join(tmp, "drawn.mp4"), draw = (how) => run(join(tool, "story-film"), [list, join(tool, "fonts"), drawn, how], { env: { ...process.env, TMPDIR: tmp }, maxBuffer: 1e8 });
let how = process.env.CPU ? "cpu" : "gpu";
await draw(how).catch((e) => {
	if (how === "cpu") throw e;
	console.log("The graphics card didn't work, so the processor does it:", (e.stderr || e.message).trim().split("\n").at(-1));
	return draw((how = "cpu"));
});
console.log(at(), "drawn on the", how === "gpu" ? "graphics card" : "processor");

// 4. Every picture gets its real moment, and the sound is added. Nothing is encoded again: the pictures go to ffmpeg as a
// Matroska stream, the simplest format it reads from a pipe that has a time for every picture.
const size = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n) | (1n << 56n)); return b; };
const box = (name, ...inside) => { const body = Buffer.concat(inside.map((x) => (typeof x === "string" ? Buffer.from(x) : typeof x === "number" ? number(x) : x))); return Buffer.concat([Buffer.from(name, "hex"), size(body.length), body]); };
const number = (n) => { const b = Buffer.alloc(6); b.writeUIntBE(n, 0, 6); return b; };
const endless = (name) => Buffer.from(name + "01ffffffffffffff", "hex");
const bytes = readFileSync(drawn), settings = bytes.indexOf("avcC"), avcC = bytes.subarray(settings + 4, settings - 4 + bytes.readUInt32BE(settings - 4));
const packets = (await run("ffprobe", ["-v", "error", "-select_streams", "v", "-show_entries", "packet=size,pos,flags", "-of", "csv=p=0", drawn], { maxBuffer: 1e8 })).stdout.trim().split("\n").map((l) => l.split(","));
if (packets.length !== moments.length) throw Error(`${packets.length} pictures for ${moments.length} moments`);
const ms = (frame) => Math.round((frame * 1000) / fps);
const stream = Buffer.concat([box("1a45dfa3", box("4282", "matroska"), box("4287", 4), box("4285", 2)), endless("18538067"), box("1549a966", box("2ad7b1", 1000000)),
	box("1654ae6b", box("ae", box("d7", 1), box("73c5", 1), box("83", 1), box("86", "V_MPEG4/ISO/AVC"), box("63a2", avcC), box("e0", box("b0", 1080), box("ba", 1920)))),
	...packets.map(([size, pos, flags], n) => box("1f43b675", box("e7", ms(moments[n])), box("a0", box("a1", Buffer.from([0x81, 0, 0, 0]), bytes.subarray(+pos, +pos + +size)),
		box("9b", ms(moments[n + 1] ?? total) - ms(moments[n])), ...(flags.includes("K") ? [] : [box("fb", Buffer.from([0xff]))])))) ]);
await sounding;
const joining = run("ffmpeg", ["-loglevel", "error", "-y", "-f", "matroska", "-i", "-", "-i", sound, "-c", "copy", "-video_track_timescale", "30000", "-movflags", "+faststart", out]);
joining.child.stdin.on("error", () => {}); // ffmpeg says itself why it stopped
joining.child.stdin.end(stream);
await joining;
console.log(at(), out);
