/** Words of a narration: as shown, as spoken, and when each one is spoken. */
import type { StoryWord } from "./story.ts";

export interface SpokenWord {
	mark?: string;
	/** As shown. */
	text: string;
	/** As spoken: numbers and symbols spelled out; may hold several words. */
	speak: string;
}
/** What the voice's word timer returns for one spoken word. */
export interface WordTime {
	start: number;
	end: number;
	confidence?: number;
}

// The timer can't place digits, so numbers are spelled out. The caption still shows the digits.
const SMALL =
	"zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
		" ",
	);
const TENS = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const BIG: [number, string][] = [
	[1e12, "trillion"],
	[1e9, "billion"],
	[1e6, "million"],
	[1e3, "thousand"],
	[100, "hundred"],
];
function spell(n: number): string {
	if (n < 20) return SMALL[n]!;
	if (n < 100) return TENS[Math.floor(n / 10) - 2]! + (n % 10 ? " " + SMALL[n % 10] : "");
	for (const [size, name] of BIG) if (n >= size) return `${spell(Math.floor(n / size))} ${name}${n % size ? " " + spell(n % size) : ""}`;
	return String(n);
}
const digits = (d: string) => [...d].map((c) => SMALL[Number(c)]).join(" ");
const number = (_: string, whole: string, part?: string, percent?: string) =>
	(whole.length > 15 ? digits(whole) : spell(Number(whole.replaceAll(",", "")))) +
	(part ? " point " + digits(part) : "") +
	(percent ? " percent" : "");
// "mia@x.io" and "lower(email)" need help to be read aloud.
const aloud = (w: string) =>
	w
		.replace(/(?<![\w.])(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(%)?(?![\w.]*\w)/g, number)
		.replace(/\$([a-z][a-z ]*)/, "$1 dollars")
		.replace(/@/g, " at ")
		.replace(/(\w)\.(?=\w)/g, "$1 dot ");

const ends = (w: SpokenWord) => /[.?!]$/.test(w.speak);

export function parseSay(say: string): SpokenWord[] {
	const words = say
		.trim()
		.split(/\s+/)
		.filter(Boolean)
		.map((raw) => {
			const [, mark, text] = raw.match(/^(?:\{(\w+)\})?(.+)$/)!;
			return { mark, text: text!, speak: aloud(text!) };
		});
	// The voice swallows one-word sentences, so they are said as part of the one before.
	words.forEach((w, i) => {
		if (i > 1 && ends(w) && ends(words[i - 1]!)) words[i - 1]!.speak = words[i - 1]!.speak.replace(/[.?!]$/, ",");
	});
	return words;
}

/** What goes to the voice: one entry per word it will say. */
export const spokenTokens = (words: SpokenWord[]): string[] => words.flatMap((w) => w.speak.split(" ").filter(Boolean));

/** Puts the timer's words back onto ours; one of ours can be several spoken ones ("x.io" is "x dot io").
 *  Null when the counts differ: the caller then estimates. */
export function mapTimes(words: SpokenWord[], found: WordTime[]): StoryWord[] | null {
	if (found.length !== spokenTokens(words).length) return null;
	let k = 0;
	return words.map((w) => {
		const first = found[k]!;
		const last = found[(k += w.speak.split(" ").filter(Boolean).length) - 1]!;
		return { ...(w.mark ? { mark: w.mark } : {}), text: w.text, start: first.start, end: last.end };
	});
}

/** Without word times, spread the words by length: the story goes on, only less exactly. */
export function estimateTimes(words: SpokenWord[], seconds: number): StoryWord[] {
	const all = words.reduce((n, w) => n + w.speak.length + 1, 0);
	let n = 0;
	return words.map((w) => ({
		...(w.mark ? { mark: w.mark } : {}),
		text: w.text,
		start: (n / all) * seconds,
		end: ((n += w.speak.length + 1) / all) * seconds,
	}));
}

/** Confidence (a log-probability: 0 is sure) below which a word is probably missing or badly spoken.
 *  Measured on 19 recordings with a word cut out: 18 caught, with 1 in 140 normal words flagged.
 *  It is no proof: the one word the voice dropped by itself scored -0.3. */
export const DROPPED_WORD_CONFIDENCE = -1;

/** How many words the voice seems to have left out. Speaking a scene again once, when this is not 0, hangs on it. */
export const droppedWords = (found: WordTime[] | null, threshold = DROPPED_WORD_CONFIDENCE): number =>
	found?.filter((w) => w.confidence !== undefined && w.confidence < threshold).length ?? 0;
