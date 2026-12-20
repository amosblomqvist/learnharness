// Text in, spoken scene out: an audio file and the time of every word. Everything stays loaded between scenes.
import { execFile, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { Worker, isMainThread, parentPort } from "node:worker_threads";
import { loadAligner, parse, times } from "../speech.mjs";

const rate = 24000, tail = 0.35;

if (!isMainThread) {
	// The aligner blocks while it works, so it gets its own thread.
	const aligner = await loadAligner();
	aligner.align({ audio: { samples: new Float32Array(16000), sampleRate: 16000, channels: 1 }, text: "ready", language: "en" });
	parentPort.postMessage({});
	parentPort.on("message", ({ samples, text }) => {
		try {
			parentPort.postMessage({ words: aligner.align({ audio: { samples, sampleRate: 16000, channels: 1 }, text, language: "en" }) });
		} catch (e) {
			parentPort.postMessage({ error: e.message });
		}
	});
}

// Jobs go in one at a time and answers come back in the same order.
const inOrder = (send) => {
	const waiting = [];
	return { ask: (job) => new Promise((done) => (waiting.push(done), send(job))), answer: (a) => waiting.shift()?.(a) };
};

export async function openSound(home, port = 8797) {
	const voiceHome = join(home, "voice"), files = join(home, "live");
	mkdirSync(files, { recursive: true });
	const engine = spawn(join(voiceHome, "build/pocket-tts"), ["--server", "--port", String(port), "--models-dir", join(voiceHome, "speech"), "--tokenizer", join(voiceHome, "speech/tokenizer.model"),
		"--voices-dir", join(voiceHome, "speech/voices"), "--temperature", "0.3", "--threads", "4"], { stdio: "ignore" });
	let gone;
	engine.on("error", (e) => (gone = e.message));
	engine.on("exit", (code) => (gone = `it stopped with code ${code}`));
	const voice = async (text) => {
		const r = await fetch(`http://127.0.0.1:${port}/v1/audio/speech`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ input: text, voice: "michael", response_format: "pcm" }), signal: AbortSignal.timeout(30000) });
		if (!r.ok) throw Error("The voice refused: " + (await r.text()));
		return new Float32Array(await r.arrayBuffer());
	};

	const worker = new Worker(new URL(import.meta.url)), align = inOrder((job) => worker.postMessage(job));
	const alignerReady = new Promise((ok, no) => (worker.once("message", () => (worker.on("message", align.answer), ok())), worker.once("error", no)));

	const ear = spawn("uv", ["run", "-q", "--no-project", "--python", "3.12", "--with", "faster-whisper", "python", join(import.meta.dirname, "listen.py")], { stdio: ["pipe", "pipe", "ignore"], env: { ...process.env, HF_HUB_OFFLINE: "1" } });
	const listen = inOrder((job) => ear.stdin.write(JSON.stringify(job) + "\n"));
	let hears = false;
	ear.stdin.on("error", () => {});
	ear.on("error", () => {});
	ear.on("exit", () => ((hears = false), console.log("The listening check stopped; stories go on without it")));
	createInterface({ input: ear.stdout }).on("line", (l) => (JSON.parse(l).ready ? (hears = true) : listen.answer(JSON.parse(l))));

	for (const end = Date.now() + 20000; ; await new Promise((r) => setTimeout(r, 50))) {
		if (gone) throw Error("The voice engine did not start: " + gone);
		if (await fetch(`http://127.0.0.1:${port}/health`).then((r) => r.ok, () => false)) break;
		if (Date.now() > end) throw Error("The voice engine did not answer in 20 seconds");
	}
	await Promise.all([voice("Ready."), alignerReady]);

	let turn = Promise.resolve(); // the voice speaks one scene at a time
	const speak = (text) => (turn = turn.catch(() => {}).then(() => voice(text)));

	const prepare = (say) => {
		const words = parse(say, { SQL: "sequel", NoSQL: "no sequel" });
		// The voice swallows one-word sentences, so they are said as part of the one before.
		const ends = (w) => /[.?!]$/.test(w.speak);
		words.forEach((w, i) => { if (i > 1 && ends(w) && ends(words[i - 1])) words[i - 1].speak = words[i - 1].speak.replace(/[.?!]$/, ","); });
		return { words, text: words.map((w) => w.speak).join(" ") };
	};

	return {
		// Starts speaking right away; finish() adds the rest once the scene's data is complete.
		begin: (say) => {
			const p = prepare(say);
			return { ...p, sound: speak(p.text) };
		},
		// left() is how many seconds remain until the scene is needed. The listening check only uses time that is left.
		async finish({ words, text, sound }, name, left, wait = 0) {
			let samples = await sound, lost = [];
			const raw = join(files, name + ".pcm"), hear = async () => {
				const limit = Math.min(8, left() - 1);
				if (!hears || limit <= 0) return [];
				writeFileSync(raw, samples);
				return (await Promise.race([listen.ask({ wav: raw, text }), new Promise((r) => setTimeout(r, limit * 1000, { lost: [] }))])).lost;
			};
			const time = async () => {
				const size = Math.floor((samples.length * 2) / 3), low = new Float32Array(size);
				for (let i = 0; i < size; i++) { const at = i * 1.5, k = Math.floor(at); low[i] = samples[k] + ((samples[k + 1] ?? 0) - samples[k]) * (at - k); }
				const { words: found, error } = await align.ask({ samples: low, text });
				if (error) throw Error(error);
				return times(words, found);
			};
			let [timed] = await Promise.all([time().catch(() => null), hear().then((l) => (lost = l))]);
			if (lost.length && left() > samples.length / rate / 3 + 1) {
				const first = samples;
				samples = await speak(text);
				const again = await hear();
				if (again.length >= lost.length) samples = first; // no better
				else ((timed = await time().catch(() => null)), (lost = again));
			}
			const length = samples.length / rate;
			// Without word times, spread the words by length: the story goes on, only less exactly.
			if (!timed) {
				const all = words.reduce((n, w) => n + w.speak.length + 1, 0);
				let n = 0;
				timed = words.map((w) => ({ mark: w.mark, text: w.text, start: (n / all) * length, end: ((n += w.speak.length + 1) / all) * length }));
			}
			const file = join(files, name + ".m4a");
			await new Promise((ok, no) => {
				const ff = execFile("ffmpeg", ["-loglevel", "error", "-y", "-f", "f32le", "-ar", String(rate), "-ac", "1", "-i", "-", "-af", `volume=1.6,alimiter=limit=0.9,apad=pad_dur=${tail + wait}`, "-c:a", "aac", "-b:a", "80k", "-movflags", "+faststart", file], (e) => (e ? no(e) : ok()));
				ff.stdin.end(Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength));
			});
			return { file, words: timed, length: length + tail + wait, lost };
		},
		close: () => (engine.kill(), ear.kill(), worker.terminate()),
	};
}
