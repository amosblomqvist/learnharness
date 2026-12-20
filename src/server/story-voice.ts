/**
 * The voice: one lh-voice helper process, started when a scene first needs speaking and ended when it has
 * been idle for a while and at shutdown. It speaks one scene at a time. One JSON line goes in, one comes
 * out, in order (the protocol is in .agent/missions/stories/MISSION.md).
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { ROOT } from "../../config.ts";
import type { WordTime } from "../core/story-speech.ts";

/** The folder with the voice program and its libraries: LH_STORY_VOICE_DIR, the app's voice folder, or the repo's cache.
 *  Null where the build has no voice program: stories do not exist there. */
export function storyVoiceDir(): string | null {
	const found = [process.env.LH_STORY_VOICE_DIR, path.join(ROOT, "voice"), path.join(ROOT, ".cache", "story-voice")].find(
		(dir) => dir && fs.existsSync(path.join(dir, "lh-voice")),
	);
	return found ?? null;
}

export interface SpokenScene {
	seconds: number;
	/** One per spoken word; null while the word-timing model is not loaded. */
	words: WordTime[] | null;
}
export interface Voice {
	/** Speaks the words into `file` (WAV). Rejects when aborted before the helper took it.
	 *  `first` goes ahead of everything that waits: a scene spoken again is the one the learner needs next. */
	speak(words: string[], file: string, signal?: AbortSignal, first?: boolean): Promise<SpokenScene>;
	close(): void;
}

export interface VoiceOptions {
	/** The program folder. */
	dir: string;
	/** Where the downloaded voice files are. */
	models: string;
	idleMs?: number;
	silenceMs?: number;
	/** Tests start a fake helper here. */
	launch?: (dir: string, args: string[]) => ChildProcessWithoutNullStreams;
}

interface Job {
	line: object;
	done: (reply: Record<string, any>) => void;
	fail: (error: Error) => void;
	signal?: AbortSignal;
}

export function createVoice(options: VoiceOptions): Voice {
	const idleMs = options.idleMs ?? 5 * 60_000;
	const launch =
		options.launch ??
		((dir, args) =>
			spawn(path.join(dir, "lh-voice"), args, { stdio: ["pipe", "pipe", "inherit"] }) as unknown as ChildProcessWithoutNullStreams);
	let proc: ChildProcessWithoutNullStreams | undefined;
	let ready: Promise<void> | undefined;
	let current: Job | undefined;
	let waiting: Job[] = [];
	let idle: ReturnType<typeof setTimeout> | undefined;
	let deadline: ReturnType<typeof setTimeout> | undefined;
	let count = 0;

	/** A helper that stays silent this long is ended, which fails what it was asked; the next scene starts a new one. */
	const expectReply = (p: ChildProcessWithoutNullStreams) => {
		clearTimeout(deadline);
		deadline = setTimeout(() => p.kill("SIGKILL"), options.silenceMs ?? 120_000);
		deadline.unref();
	};
	const stop = () => {
		clearTimeout(idle);
		clearTimeout(deadline);
		const p = proc;
		proc = ready = undefined;
		if (!p) return;
		p.stdin.end();
		// A helper that does not end by itself is killed.
		const kill = setTimeout(() => p.kill(), 3000);
		kill.unref();
		p.once("exit", () => clearTimeout(kill));
	};
	const lost = (why: string) => {
		const jobs = [...(current ? [current] : []), ...waiting];
		current = undefined;
		waiting = [];
		for (const job of jobs) job.fail(new Error(why));
	};
	const start = () => {
		const p = launch(options.dir, ["--models", options.models]);
		proc = p;
		expectReply(p);
		ready = new Promise<void>((resolve, reject) => {
			const fail = (why: string) => {
				reject(new Error(why));
				// One that was already replaced takes nothing with it.
				if (proc !== p) return;
				clearTimeout(deadline);
				proc = ready = undefined;
				lost(why);
			};
			p.once("error", (e) => fail(`The voice did not start: ${e.message}`));
			p.once("exit", (code) => fail(`The voice stopped (code ${code})`));
			createInterface({ input: p.stdout }).on("line", (text) => {
				let reply: Record<string, any>;
				try {
					reply = JSON.parse(text);
				} catch {
					return;
				}
				if (proc !== p) return;
				clearTimeout(deadline);
				if (reply.ready) return resolve();
				const job = current;
				current = undefined;
				job?.done(reply);
				next();
			});
		});
		ready.catch(() => {});
	};
	const next = () => {
		if (current || !proc) return;
		while (waiting.length && waiting[0]!.signal?.aborted) waiting.shift()!.fail(new Error("stopped"));
		const job = waiting.shift();
		if (!job) {
			clearTimeout(idle);
			idle = setTimeout(stop, idleMs);
			idle.unref();
			return;
		}
		clearTimeout(idle);
		current = job;
		expectReply(proc);
		proc.stdin.write(JSON.stringify(job.line) + "\n");
	};
	const ask = async (line: object, signal?: AbortSignal, first?: boolean): Promise<Record<string, any>> => {
		if (signal?.aborted) throw new Error("stopped");
		if (!proc) start();
		await ready;
		return new Promise((done, fail) => {
			waiting[first ? "unshift" : "push"]({ line, done, fail, signal });
			next();
		});
	};

	process.once("exit", () => proc?.kill());
	return {
		async speak(words, file, signal, first) {
			const id = String(++count);
			const reply = await ask({ id, words, file }, signal, first);
			if (reply.error) throw new Error(String(reply.error));
			return { seconds: Number(reply.seconds), words: Array.isArray(reply.words) ? (reply.words as WordTime[]) : null };
		},
		close: () => (lost("The voice was closed"), stop()),
	};
}
