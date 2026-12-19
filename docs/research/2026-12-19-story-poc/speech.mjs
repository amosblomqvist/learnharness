// Words of a narration: what is shown, what is said aloud, and when each one is spoken.
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";

// "mia@x.io" and "lower(email)" need help to be read aloud.
// The aligner can't place digits, so numbers are spelled out. The caption still shows the digits.
const small = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" "), tens = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const spell = (n) => {
	if (n < 20) return small[n];
	if (n < 100) return tens[Math.floor(n / 10) - 2] + (n % 10 ? " " + small[n % 10] : "");
	for (const [size, name] of [[1e12, "trillion"], [1e9, "billion"], [1e6, "million"], [1e3, "thousand"], [100, "hundred"]])
		if (n >= size) return `${spell(Math.floor(n / size))} ${name}${n % size ? " " + spell(n % size) : ""}`;
};
const number = (_, whole, part, percent) => (whole.length > 15 ? [...whole].map((d) => small[d]).join(" ") : spell(Number(whole.replaceAll(",", "")))) + (part ? " point " + [...part].map((d) => small[d]).join(" ") : "") + (percent ? " percent" : "");
const aloud = (w) => w.replace(/(?<![\w.])(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(%)?(?![\w.]*\w)/g, number).replace(/\$([a-z][a-z ]*)/, "$1 dollars").replace(/@/g, " at ").replace(/(\w)\.(?=\w)/g, "$1 dot ");

export function parse(say, spoken = {}) {
	return say.trim().split(/\s+/).map((raw) => {
		const [, mark, text] = raw.match(/^(?:\{(\w+)\})?(.+)$/);
		const bare = text.replace(/[^\w']/g, "");
		return { mark, text, speak: spoken[bare] ? text.replace(bare, spoken[bare]) : aloud(text) };
	});
}

// Puts the aligner's words back onto ours; one of ours can be several spoken ones ("SQL" is "sequel", "x.io" is "x dot io").
export function times(words, found) {
	const want = words.reduce((n, w) => n + w.speak.split(" ").length, 0);
	if (found.length !== want) throw Error(`${found.length} timed words for ${want} spoken: ${found.map((w) => w.word)}`);
	let k = 0;
	return words.map((w) => {
		const first = found[k], last = found[(k += w.speak.split(" ").length) - 1];
		return { mark: w.mark, text: w.text, start: first.startSeconds, end: last.endSeconds };
	});
}

// Borrows the aligner T3 Code already installed on this machine.
export async function loadAligner() {
	const t3 = join(homedir(), ".local/share/t3-phonon/t3code"), speech = join(homedir(), ".t3/userdata/speech");
	const { bindAudioCpp } = await import(join(t3, "packages/audio-cpp/src/bindings.ts"));
	const koffi = createRequire(join(t3, "node_modules/.pnpm/koffi@3.3.6/node_modules/koffi/package.json"))("koffi");
	return bindAudioCpp(koffi, join(speech, "runtime/audio-cpp-t3-2026.11.30-linux-x64/libs/libaudiocpp.so"))
		.loadAligner(join(speech, "models/mms-forced-aligner-q4_k.gguf"), { backend: process.env.ALIGN ?? "vulkan", threads: 6 });
}
