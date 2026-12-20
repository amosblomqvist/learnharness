// node engine/server.mjs   Ask a question, watch the story while the rest of it is still being made. Local only: put a private proxy in front for a phone.
import { execFile } from "node:child_process";
import { createReadStream, readFileSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { openSound } from "./sound.mjs";
import { ask, dropBadMoves, problems, repair, stop, tidy } from "./write.mjs";

const dir = join(import.meta.dirname, ".."), home = join(dir, ".build"), port = Number(process.env.PORT ?? 8796);
const read = (f) => readFileSync(join(dir, f), "utf8"), font = (f) => readFileSync(join(dir, `../../../node_modules/@fontsource-variable/${f}/files/${f}-latin-wght-normal.woff2`), "base64");
const page = () => {
	const fill = { TITLE: "Stories", ABOUT: "", FONT: font("geist"), MONO: font("geist-mono"), CSS: read("parts.css") + read("engine/live.css"), SVG: "", AUDIO: "", CODE: read("engine/live-start.js") + read("icons.js") + read("parts.js") + read("stage.js") + read("engine/live.js") };
	return read("player.html").replace(/\/\*(TITLE|ABOUT|FONT|MONO|CSS|SVG|AUDIO|CODE)\*\//g, (_, k) => fill[k]).replace("</main>", read("engine/ask.html") + "</main>");
};

rmSync(join(home, "live"), { recursive: true, force: true });
const sound = await openSound(home), stories = new Map();

async function make(story) {
	const t0 = performance.now(), at = () => +((performance.now() - t0) / 1000).toFixed(2);
	const send = (type, data) => {
		story.events.push({ type, data });
		for (const r of story.watching) write(r, story, story.events.length - 1);
	};
	let line = "", early, count = 0, queue = Promise.resolve(), stage = Promise.resolve();
	let owed; // a stage whose own scene could not be sent: the next scene brings it
	const lengths = [], report = { topic: story.topic, scenes: [], repaired: 0 };
	// The plan comes before the scenes. It isn't shown, only logged: it tells what the story was meant to do.
	const planned = (raw) => {
		try { report.plan = JSON.parse(raw).plan; } catch {}
		report.planned = at();
		send("planned", {});
	};
	const finish = (raw, voice, n) => {
		const wrote = at();
		let heard;
		// A scene can only be checked against what the scenes before it left on screen.
		const stageBefore = stage, checked = stage.then(async (on) => {
			let scene, bad;
			try {
				scene = tidy(JSON.parse(raw), on);
				bad = problems(scene, on);
				if (bad.length && bad.every((b) => b.startsWith("move "))) {
					console.log(`scene ${n + 1}: ${bad.join("; ")}`);
					dropBadMoves(scene, on);
					bad = problems(scene, on);
				}
			} catch {
				bad = ["it is not valid JSON"];
			}
			if (bad.length) {
				console.log(`scene ${n + 1} is broken: ${bad.join("; ")}\n${raw}`);
				report.repaired++;
				scene = await repair(story.topic, raw, bad, on);
			}
			return scene;
		});
		stage = checked.then(async (scene) => (scene.parts ? scene : stageBefore), () => stageBefore);
		const ready = (async () => {
			const scene = await checked;
			// What was spoken early still counts if the words stayed the same.
			const spoken = voice?.say === scene.say ? voice.started : sound.begin(scene.say);
			spoken.sound.then((s) => ((heard = at()), (lengths[n] = s.length / 24000 + (scene.wait ?? 0))), () => {});
			// Seconds left until the viewer gets here, if they watch at normal speed.
			// The first scene is waited for anyway, so it gets the check too.
			const left = () => (n ? (report.scenes[0]?.ready ?? at()) + lengths.slice(0, n).reduce((a, b) => a + b, 0) - at() : 6);
			return { scene, ...(await sound.finish(spoken, `${story.id}-${n}`, left, scene.wait)) };
		})();
		ready.catch(() => {});
		queue = queue.then(async () => {
			try {
				const { scene, words, length, file, lost } = await ready;
				if (scene.parts) owed = undefined;
				else if (owed) (({ parts: scene.parts, hidden: scene.hidden } = owed), (owed = undefined));
				story.files.push(file);
				report.scenes.push({ said: voice?.at, wrote, spoken: heard, ready: at(), seconds: +length.toFixed(1), wait: scene.wait, stage: Boolean(scene.parts), lost });
				send("scene", { scene, words, length, audio: `audio/${story.id}/${story.files.length - 1}` });
			} catch (e) {
				console.log(`scene ${n + 1} left out: ${e.message}`);
				owed = await checked.then((s) => (s.parts ? s : owed), () => owed);
			}
		});
	};
	try {
		for await (const text of ask("Explain: " + story.topic)) {
			line += text;
			for (let i; (i = line.indexOf("\n")) >= 0; line = line.slice(i + 1), early = undefined) if (/^\s*\{\s*"plan"/.test(line)) planned(line.slice(0, i)); else if (line.slice(0, i).trim()) finish(process.env.BREAK === String(count + 1) ? line.slice(0, i).replace('"moves"', '"moves') : line.slice(0, i), early, count++);
			// The narration comes before the drawing, so the voice can start while the model still writes.
			const say = !early && line.match(/"say"\s*:\s*("(?:[^"\\]|\\.)*")/)?.[1];
			if (say) { const s = JSON.parse(say).replace(/\{(\w+)\}\s+/g, "{$1}"); early = { say: s, at: at(), started: sound.begin(s) }; early.started.sound.catch(() => {}); }
		}
		if (line.trim()) finish(line, early, count++);
		await queue;
		if (!story.files.length) throw Error("No scene could be made");
		report.all = at();
		console.log(JSON.stringify(report));
		send("done", { seconds: report.all, repaired: report.repaired });
	} catch (e) {
		console.log("failed:", e.message);
		send("failed", { message: e.message });
	}
	story.over = true;
}

// An MP4 of a story, made by export.mjs. One at a time, so two don't fight over the graphics card.
let filming = Promise.resolve(), filmer;
const filmFile = (story) => join(home, "live", story.id + ".mp4");
function film(story) {
	const t0 = performance.now();
	story.film = "making";
	filming = filming.then(() => new Promise((done) => {
		filmer = execFile(process.execPath, [join(import.meta.dirname, "export.mjs"), story.id, filmFile(story)], { env: { ...process.env, ENGINE: `http://127.0.0.1:${port}/` } }, (e, _, trouble) => {
			console.log(e ? `video failed: ${trouble || e.message}` : `video of ${story.id} ready after ${((performance.now() - t0) / 1000).toFixed(1)} s`);
			story.film = e ? "failed" : "ready";
			if (!stories.has(story.id)) rmSync(filmFile(story), { force: true });
			done();
		});
	}));
}
const filmName = (story) => (story.topic.split("\n")[0].toLowerCase().match(/[a-z0-9]+/g) ?? ["story"]).join("-").slice(0, 60).replace(/-$/, "") + ".mp4";

const write = (r, story, i) => r.write(`id: ${i}\nevent: ${story.events[i].type}\ndata: ${JSON.stringify(story.events[i].data)}\n\n`);
const server = createServer(async (q, r) => {
	const [, what, id, n] = q.url.split("?")[0].split("/"), story = stories.get(id);
	const say = (code, body, type = "application/json") => r.writeHead(code, { "content-type": type, "cache-control": "no-store" }).end(body);
	if (what === "favicon.ico") return r.writeHead(204).end();
	if (q.method === "GET" && !what) return say(200, page(), "text/html; charset=utf-8");
	if (q.method === "POST" && what === "story") {
		// Only our own page may ask: another site open in the same browser can't send this type without permission.
		if (q.headers["content-type"] !== "application/json") return say(415, "{}");
		let body = "";
		for await (const c of q) if ((body += c).length > 8000) return say(413, "{}");
		let topic; // May carry facts under the question, for what the model can't know yet.
		try { topic = String(JSON.parse(body).topic ?? "").trim().slice(0, 6000); } catch {}
		if (!topic) return say(400, '{"message":"Write what to explain"}');
		if ([...stories.values()].filter((s) => !s.over).length >= 2) return say(429, '{"message":"Two stories are already being made. Try again in a moment."}');
		const made = { id: randomUUID(), topic, events: [], files: [], watching: new Set(), over: false };
		stories.set(made.id, made);
		if (stories.size > 30) { const old = stories.values().next().value; [...old.files, filmFile(old)].forEach((f) => rmSync(f, { force: true })); stories.delete(old.id); }
		make(made);
		return say(200, JSON.stringify({ id: made.id }));
	}
	if (q.method === "GET" && what === "events" && story) {
		r.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" });
		// A phone that lost the connection picks up after the last scene it got.
		for (let i = Number(q.headers["last-event-id"] ?? -1) + 1; i < story.events.length; i++) write(r, story, i);
		story.watching.add(r);
		const beat = setInterval(() => r.write(": still here\n\n"), 15000);
		return q.on("close", () => (clearInterval(beat), story.watching.delete(r)));
	}
	if (what === "film" && story) {
		if (q.method === "POST") {
			if (q.headers["content-type"] !== "application/json") return say(415, "{}");
			if (!story.over) return say(409, "{}");
			if (!story.film || story.film === "failed") film(story);
		} else if (n === "file") {
			if (story.film !== "ready") return say(404, "{}");
			return createReadStream(filmFile(story)).pipe(r.writeHead(200, { "content-type": "video/mp4", "content-length": statSync(filmFile(story)).size, "content-disposition": `attachment; filename="${filmName(story)}"` }));
		}
		return say(200, JSON.stringify({ state: story.film }));
	}
	if (q.method === "GET" && what === "audio" && story?.files[n]) return createReadStream(story.files[n]).pipe(r.writeHead(200, { "content-type": "audio/mp4", "cache-control": "max-age=3600" }));
	say(404, "{}");
});
server.listen(port, "127.0.0.1", () => console.log(`Stories on http://127.0.0.1:${port}`));
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => (filmer?.kill(), sound.close(), stop(), process.exit(0)));
