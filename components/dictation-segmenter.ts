/** Cuts a live 16 kHz PCM stream into segments for Whisper: at a pause
 *  once a segment is long enough, or at a hard maximum. Segments with no
 *  speech in them are dropped (Whisper invents words in silence). */

export type SegmenterOptions = {
	sampleRate: number;
	/** Frame RMS (0..1) below which a frame counts as silence. */
	silenceRms: number;
	/** Frame RMS a segment must reach somewhere to count as speech. */
	speechRms: number;
	/** Silence needed to cut, once the segment is at least minMs long. */
	pauseMs: number;
	minMs: number;
	maxMs: number;
};

export const DEFAULT_SEGMENTER: SegmenterOptions = { sampleRate: 16000, silenceRms: 0.012, speechRms: 0.03, pauseMs: 700, minMs: 3000, maxMs: 25000 };

export function frameRms(frame: Int16Array): number {
	let sum = 0;
	for (let i = 0; i < frame.length; i++) { const s = frame[i]! / 32768; sum += s * s; }
	return frame.length ? Math.sqrt(sum / frame.length) : 0;
}

export class Segmenter {
	private frames: Int16Array[] = [];
	private samples = 0;
	private silentSamples = 0;
	private loudest = 0;
	constructor(private opts: SegmenterOptions = DEFAULT_SEGMENTER) {}

	/** Add a frame; returns a finished segment when this frame ends one. */
	push(frame: Int16Array): Int16Array | null {
		const rms = frameRms(frame);
		this.frames.push(frame);
		this.samples += frame.length;
		this.loudest = Math.max(this.loudest, rms);
		this.silentSamples = rms < this.opts.silenceRms ? this.silentSamples + frame.length : 0;
		const ms = (n: number) => (n / this.opts.sampleRate) * 1000;
		const paused = ms(this.samples) >= this.opts.minMs && ms(this.silentSamples) >= this.opts.pauseMs;
		if (paused || ms(this.samples) >= this.opts.maxMs) return this.take();
		return null;
	}

	/** Whatever is left (the tail at stop). */
	flush(): Int16Array | null {
		return this.take();
	}

	private take(): Int16Array | null {
		const speech = this.loudest >= this.opts.speechRms;
		const out = new Int16Array(this.samples);
		let at = 0;
		for (const f of this.frames) { out.set(f, at); at += f.length; }
		this.frames = [];
		this.samples = 0;
		this.silentSamples = 0;
		this.loudest = 0;
		return speech && out.length > 0 ? out : null;
	}
}
