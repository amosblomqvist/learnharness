// node check.mjs <story.json>...   Draws every scene without a voice and reports text that leaves the canvas or runs into other text.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join } from "node:path";

const dir = import.meta.dirname, repo = join(dir, "../../.."), read = (f) => readFileSync(join(dir, f), "utf8"), out = join(dir, ".build/check");
const font = (f) => readFileSync(join(repo, `node_modules/@fontsource-variable/${f}/files/${f}-latin-wght-normal.woff2`), "base64");
const puppeteer = createRequire(join(repo, "package.json"))("puppeteer-core");
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const browser = await (puppeteer.default ?? puppeteer).launch({ executablePath: process.env.CHROME ?? "/usr/bin/chromium", args: ["--hide-scrollbars"] });
const tab = await browser.newPage();
let failed, scenesSeen = 0, problems = 0, smallest = 99;
tab.on("pageerror", (e) => (failed = e.message));
await tab.setViewport({ width: 360, height: 640 });
for (const file of process.argv.slice(2)) {
	const story = JSON.parse(readFileSync(file, "utf8")), scenes = story.scenes?.[0].parts ? story.scenes : story.full;
	const timeline = { scenes: [], words: [], marks: {} };
	let t = 0.5;
	scenes.forEach((s, scene) => {
		timeline.scenes.push({ start: scene ? t : 0, voice: t });
		for (const raw of s.say.split(/\s+/)) {
			const [, mark, text] = raw.match(/^(?:\{(\w+)\})?(.+)$/);
			if (mark) timeline.marks[`s${scene}${mark}`] = t;
			timeline.words.push({ text, scene, start: t, end: (t += 0.35) });
		}
	});
	timeline.duration = t;
	const parts = { TITLE: "", ABOUT: "", FONT: font("geist"), MONO: font("geist-mono"), CSS: read("parts.css"), SVG: "", AUDIO: "",
		CODE: `const timeline=${JSON.stringify(timeline)},story=${JSON.stringify(scenes)};\n` + read("icons.js") + read("parts.js") + read("stage.js") + read("player.js") };
	const page = join(out, "page.html");
	writeFileSync(page, read("player.html").replace(/\/\*(TITLE|ABOUT|FONT|MONO|CSS|SVG|AUDIO|CODE)\*\//g, (_, k) => parts[k]).replace("<body>", '<body class="film">'));
	failed = undefined;
	await tab.goto("file://" + page);
	await tab.evaluate(() => document.fonts.ready);
	if (failed ??= await tab.evaluate(() => (window.render ? undefined : "no render"))) { console.log(basename(file), "DID NOT DRAW:", failed); problems++; continue; }
	for (const [i, s] of scenes.entries()) {
		scenesSeen++;
		const found = new Set(), marks = Object.entries(timeline.marks).filter(([m]) => s.moves.some((x) => m === `s${i}${x[0]}`)).map(([, at]) => at);
		for (const at of [timeline.scenes[i].start + 0.2, ...marks.map((m) => m + 0.6), (timeline.scenes[i + 1]?.start ?? t) - 0.45]) {
			const r = await tab.evaluate((at) => {
				window.render(at);
				const svg = document.querySelector("#stage svg"), k = 1080 / svg.getBoundingClientRect().width, bad = [], seen = [];
				let small = 99;
				for (const el of svg.querySelectorAll("text")) {
					if (!el.textContent || !el.checkVisibility()) continue;
					let o = 1;
					for (let p = el; p !== svg; p = p.parentNode) o *= p.style.opacity || 1;
					if (o < 0.5) continue;
					const b = el.getBoundingClientRect(), z = el.getCTM().a * k * el.getAttribute("font-size"), box = { x: b.left * k, r: b.right * k, y: (b.top + b.height * 0.22) * k, b: (b.bottom - b.height * 0.22) * k, s: el.textContent.trim() };
					if (!box.s) continue;
					small = Math.min(small, z);
					if (box.x < 80 || box.r > 1000 || box.y < 100 || box.b > 1460) bad.push("off the canvas: " + box.s);
					for (const c of seen) if (box.x < c.r && c.x < box.r && box.y < c.b && c.y < box.b) bad.push(`overlap: ${c.s} / ${box.s}`);
					seen.push(box);
				}
				return { bad, small, empty: seen.length < 2 };
			}, at);
			r.bad.forEach((b) => found.add(b));
			if (r.empty) found.add("nothing on screen");
			smallest = Math.min(smallest, r.small);
		}
		problems += found.size > 0;
		for (const f of found) console.log(basename(file, ".json"), "scene", i + 1, f);
		await tab.screenshot({ path: join(out, `${basename(file, ".json")}-${i + 1}.png`) });
	}
}
await browser.close();
console.log(`${scenesSeen} scenes drawn, ${problems} with problems, smallest text ${smallest.toFixed(0)} of 1080`);
