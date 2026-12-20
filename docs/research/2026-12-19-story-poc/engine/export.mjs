// node engine/export.mjs <story address or id> [file.mp4]   Turns a story the engine still has into an MP4.
// The sound and word times are the ones already made, and only frames that differ from the one before are photographed.
import { execFile, spawn } from "node:child_process";
import { globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const dir = join(import.meta.dirname, ".."), repo = join(dir, "../../.."), engine = process.env.ENGINE ?? "http://127.0.0.1:8796/";
const id = process.argv[2]?.split("#").at(-1), fps = 30, browsers = Number(process.env.BROWSERS ?? 8);
if (!/^[\w-]{36}$/.test(id ?? "")) throw Error("Which story? node engine/export.mjs <address or id> [file.mp4]");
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
const tmp = mkdtempSync(join(tmpdir(), "story-"));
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

// 2. The film page, drawn by the same code as the live one.
const read = (f) => readFileSync(join(dir, f), "utf8"), font = (f) => readFileSync(join(repo, `node_modules/@fontsource-variable/${f}/files/${f}-latin-wght-normal.woff2`), "base64");
const code = `const timeline=${JSON.stringify(timeline)};\nconst story=${JSON.stringify(got.map((g) => g.scene)).replaceAll("</", "<\\/")};\n` + read("icons.js") + read("parts.js") + read("stage.js") + read("player.js") + `
// Which frames differ from the one before: something is moving, or the caption goes on.
window.fresh = (total, fps) => {
	const list = [], busy = new Uint8Array(total + 1);
	for (const { at, seconds } of steps) busy.fill(1, Math.max(0, Math.floor(at * fps)), Math.min(total, Math.ceil((at + seconds) * fps) + 2));
	for (const { think } of timeline.scenes) if (think) busy.fill(1, Math.floor(think[0] * fps), Math.min(total, Math.ceil(think[1] * fps) + 2));
	let before;
	for (let f = 0; f < total; f++) {
		caption(f / fps);
		const now = $("caption").innerHTML;
		if (!f || busy[f] || now !== before) list.push(f);
		before = now;
	}
	return list;
};`;
const fill = { TITLE: "Story", ABOUT: "", FONT: font("geist"), MONO: font("geist-mono"), CSS: read("parts.css"), SVG: "", AUDIO: "", CODE: code };
const film = join(tmp, "film.html");
writeFileSync(film, read("player.html").replace(/\/\*(TITLE|ABOUT|FONT|MONO|CSS|SVG|AUDIO|CODE)\*\//g, (_, k) => fill[k]).replace("<body>", '<body class="film">'));

const puppeteer = createRequire(join(repo, "package.json"))("puppeteer-core");
// Playwright's small headless browser takes a picture in two thirds of the time. Without it, the normal one works too.
const small = globSync(join(homedir(), ".cache/ms-playwright/chromium_headless_shell-*/*/chrome-headless-shell")).sort().at(-1);
const chrome = process.env.CHROME ?? small ?? "/usr/bin/chromium";
const open = async () => {
	// One browser each: tabs of one window wait for each other to be in front.
	const browser = await (puppeteer.default ?? puppeteer).launch({ executablePath: chrome, headless: chrome.includes("headless-shell") ? "shell" : true, args: ["--hide-scrollbars"] }), tab = await browser.newPage();
	tab.on("pageerror", (e) => { throw e; });
	await tab.setViewport({ width: 1080, height: 1920 });
	await tab.goto("file://" + film);
	await tab.evaluate(() => document.fonts.ready);
	return { browser, tab };
};
const first = await open(), total = Math.floor(timeline.duration * fps);
const fresh = await first.tab.evaluate((n, f) => window.fresh(n, f), total, fps);
console.log(at(), fresh.length, "of", total, "frames differ");

// 3. Pictures go to the encoder while the next ones are still being taken. Each is sent once, with the moment it
// appears, as a Matroska stream: the simplest format ffmpeg reads from a pipe that has a time for every picture.
const size = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n) | (1n << 56n)); return b; };
const box = (name, ...inside) => { const body = Buffer.concat(inside.map((x) => (typeof x === "string" ? Buffer.from(x) : typeof x === "number" ? number(x) : x))); return Buffer.concat([Buffer.from(name, "hex"), size(body.length), body]); };
const number = (n) => { const b = Buffer.alloc(6); b.writeUIntBE(n, 0, 6); return b; };
const endless = (name) => Buffer.from(name + "01ffffffffffffff", "hex");
const head = Buffer.concat([box("1a45dfa3", box("4282", "matroska"), box("4287", 4), box("4285", 2)), endless("18538067"), box("1549a966", box("2ad7b1", 1000000)),
	box("1654ae6b", box("ae", box("d7", 1), box("73c5", 1), box("83", 1), box("86", "V_MJPEG"), box("e0", box("b0", 1080), box("ba", 1920))))]);
const picture = (frame, jpeg) => box("1f43b675", box("e7", Math.round((frame * 1000) / fps)), box("a3", Buffer.from([0x81, 0, 0, 0x80]), jpeg));
const film264 = join(tmp, "film.mp4");
const encoder = spawn("ffmpeg", ["-loglevel", "error", "-y", "-f", "matroska", "-i", "-", "-fps_mode", "vfr", "-video_track_timescale", "30000", "-c:v", "libx264", "-crf", "20", "-preset", "veryfast", "-tune", "animation", "-pix_fmt", "yuv420p", film264], { stdio: ["pipe", "ignore", "inherit"] });
const encoded = new Promise((ok, no) => encoder.on("exit", (c, signal) => (c === 0 ? ok() : no(Error(`stopped with ${signal ?? c}`)))));
const shots = new Map(), arrived = new Map();
let next = 0, written = 0;
const shoot = async ({ browser, tab }) => {
	while (next < fresh.length) {
		// Not too far ahead of the encoder, or the pictures fill the memory.
		while (next - written > 400) await new Promise((r) => setTimeout(r, 20));
		const n = next++;
		if (n >= fresh.length) break;
		await tab.evaluate((t) => window.render(t), fresh[n] / fps);
		shots.set(n, await tab.screenshot({ type: "jpeg", quality: 92, optimizeForSpeed: true }));
		arrived.get(n)?.();
	}
	await browser.close();
};
const shooting = Promise.all([shoot(first), ...Array.from({ length: browsers - 1 }, async () => shoot(await open()))]);
// If a browser or the encoder stops, say why and leave nothing behind.
const fail = (what) => (e) => (console.error(`${what}: ${e?.message ?? e}`), rmSync(tmp, { recursive: true, force: true }), process.exit(1));
shooting.catch(fail("A browser stopped"));
encoded.catch(fail("Encoding"));
encoder.stdin.on("error", () => {});
const sound = new Promise((ok, no) => execFile("ffmpeg", ["-loglevel", "error", "-y", ...sounds.flatMap((s) => ["-i", s]), "-filter_complex",
	sounds.map((_, i) => `[${i}]aresample=48000,adelay=${Math.round(timeline.scenes[i].start * 1000)}:all=1[a${i}]`).join(";") + ";" + sounds.map((_, i) => `[a${i}]`).join("") + `amix=${sounds.length}:normalize=0:duration=longest,loudnorm=I=-16:TP=-1.5,apad=whole_dur=${timeline.duration}`,
	"-ar", "48000", "-ac", "1", "-c:a", "aac", "-b:a", "96k", join(tmp, "sound.m4a")], (e) => (e ? no(e) : ok())));
const give = async (bytes) => encoder.stdin.write(bytes) || new Promise((r) => encoder.stdin.once("drain", r));
await give(head);
for (let n = 0; n < fresh.length; n++) {
	if (!shots.has(n)) await Promise.race([new Promise((r) => arrived.set(n, r)), shooting.then(() => {})]);
	const shot = Buffer.from(shots.get(n));
	await give(picture(fresh[n], shot));
	if (n === fresh.length - 1 && fresh[n] < total - 1) await give(picture(total - 1, shot));
	shots.delete(n);
	arrived.delete(n);
	written = n + 1;
}
console.log(at(), "pictures taken");
encoder.stdin.end();
await Promise.all([encoded, sound, shooting]);
await new Promise((ok, no) => execFile("ffmpeg", ["-loglevel", "error", "-y", "-i", film264, "-i", join(tmp, "sound.m4a"), "-c", "copy", "-movflags", "+faststart", out], (e) => (e ? no(e) : ok())));
if (process.env.KEEP) console.log(tmp); else rmSync(tmp, { recursive: true, force: true });
console.log(at(), out);
