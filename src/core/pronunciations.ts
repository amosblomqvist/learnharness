import type { VideoScript } from "./videos.ts";

/**
 * Pronunciations for video narration (Kokoro). Kokoro guesses unknown words
 * and gets many mathematicians' names wrong ("Lipschitz" → "lip-skits",
 * "Wiener" → "weener"). Each entry is the sound in Kokoro's own phoneme
 * letters (misaki: A = "ay", I = "eye", O = "oh", W = "ow", Y = "oy"),
 * checked one by one against Kokoro on 2026-11-29. Names Kokoro already
 * says right (Hessian, Euler, Gauss, Jacobian, Bernoulli…) are left out.
 * The narration step marks each word as `[Word](/sound/)`; captions keep the spelling.
 */
export const BUILTIN_PHONEMES: Readonly<Record<string, string>> = {
	Banach: "bˈɑnɑk",
	"Bézier": "bˈɛziˌA",
	Cauchy: "kOʃˈi",
	Cholesky: "kəlˈɛski",
	Dirichlet: "dˌiɹiʃlˈA",
	"Erdős": "ˈɛɹdɪʃ",
	Fourier: "fˈʊɹiˌA",
	"Fréchet": "fɹAʃˈA",
	Frobenius: "fɹObˈAniəs",
	Huygens: "hˈYɡənz",
	Kronecker: "kɹˈOnɛkəɹ",
	Lagrange: "ləɡɹˈɑnʤ",
	Lagrangian: "ləɡɹˈɑnʤiən",
	Lebesgue: "ləbˈɛɡ",
	Legendre: "ləʒˈɑndɹə",
	Lipschitz: "lˈɪpʃɪts",
	Lyapunov: "liˈɑpunɑf",
	Navier: "nævjˈA",
	Noether: "nˈɜɹtəɹ",
	Poisson: "pwɑsˈɔn",
	ReLU: "ɹˈAlu",
	Riemann: "ɹˈimɑn",
	Viterbi: "vɪtˈɜɹbi",
	Wasserstein: "vˈɑsəɹʃtˌIn",
	Wiener: "vˈinəɹ",
	tanh: "tˈænʧ",
};

const CUE = /\{[A-Z0-9_]+\}/g;
const hasWord = (text: string, word: string) => new RegExp(`(?<![\\p{L}\\p{N}])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "u").test(text);

/** What the narration step needs: checked sounds for built-in words the script
 *  uses, and the writer's respellings for the rest (built-ins win). */
export function pronunciationsFor(script: Pick<VideoScript, "scenes" | "pronunciations">): { phonemes: Record<string, string>; respell: Record<string, string> } {
	const text = script.scenes.flatMap((s) => s.segments.map((g) => g.text.replace(CUE, " "))).join(" ");
	const phonemes: Record<string, string> = {};
	for (const [word, sound] of Object.entries(BUILTIN_PHONEMES)) if (hasWord(text, word)) phonemes[word] = sound;
	const respell: Record<string, string> = {};
	for (const p of script.pronunciations ?? []) {
		const word = p.word.trim();
		if (word && !phonemes[word] && p.sayLike.trim() && hasWord(text, word)) respell[word] = p.sayLike.trim();
	}
	return { phonemes, respell };
}
