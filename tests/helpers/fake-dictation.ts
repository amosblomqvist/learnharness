/**
 * Dictation test doubles for on-device Whisper (plan 6). A "run" is born
 * when the hook builds its audio worklet. `final(text)` speaks: one loud
 * frame goes through the worklet, and the text waits to be returned by the
 * next /api/dictation/transcribe request (the tail segment sent at stop).
 * Like Deepgram's flush after CloseStream, a transcribe request stays open
 * until the test calls `end()`, and then returns every final spoken so far
 * (including ones spoken after Stop). `open()` does nothing.
 */
export class FakeRun {
	static all: FakeRun[] = [];
	/** The language of the latest start (sent with the warm-up request). */
	static startLanguage: string | null = null;
	texts: string[] = [];
	languages: string[] = [];
	readonly startLanguage = FakeRun.startLanguage;
	sent: unknown[] = [];
	readyState = 1;
	constructor(readonly worklet: FakeWorklet) { FakeRun.all.push(this); }
	get language() { return this.languages.at(-1) ?? this.startLanguage; }
	ended = false;
	private waiters: (() => void)[] = [];
	open() {}
	end() { this.ended = true; for (const w of this.waiters.splice(0)) w(); }
	close() {}
	/** Resolves once the test ends the run. */
	whenEnded(): Promise<void> { return this.ended ? Promise.resolve() : new Promise((resolve) => this.waiters.push(resolve)); }
	final(text: string) {
		this.texts.push(text);
		const frame = Int16Array.from({ length: 2048 }, (_, i) => Math.round(0.3 * 32767 * Math.sin(i / 5)));
		this.worklet.port.onmessage?.({ data: { type: "audio", buffer: frame.buffer } });
	}
}

export class FakeWorklet {
	port: { onmessage?: (event: { data: unknown }) => void } = {};
	run = new FakeRun(this);
	connect() {}
	disconnect() {}
}

/** Answers the dictation routes; undefined for anything else. */
export function dictationFetch(url: string): Response | Promise<Response> | undefined {
	if (url.startsWith("/api/dictation/status")) {
		FakeRun.startLanguage = new URL(url, "http://x").searchParams.get("language");
		return Response.json({ model: "Whisper Large v3 Turbo", state: "idle" });
	}
	if (url.startsWith("/api/dictation/transcribe")) {
		const language = new URL(url, "http://x").searchParams.get("language") ?? "";
		const run = FakeRun.all.find((r) => r.texts.length > 0 && !r.ended) ?? FakeRun.all.find((r) => r.texts.length > 0);
		if (!run) return Response.json({ text: "" });
		run.languages.push(language);
		return run.whenEnded().then(() => Response.json({ text: run.texts.splice(0).join(" ") }));
	}
	return undefined;
}
