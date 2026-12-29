/** Stable option order and display letters, shared by question cards and server-side grading. */
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
export type OptionOrder = Record<string, number>;
type DisplayOptions<T> = { options: T[]; optionOrder?: OptionOrder };
export type Lettering = "assign" | { result: unknown };

/** Mulberry32 seeded by a string. This is the plugin's original shuffle; don't change its output. */
function seededRandom(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let a = h >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const dialogueOptionSeed = (questionId: string, index: number) => `${questionId}:${index}`;
export const hingeOptionSeed = (problemId: string, questionNumber: number) => `${problemId}:${questionNumber}`;

export function shuffleOptions<T>(options: readonly T[], seed: string): T[] {
  const random = seededRandom(seed);
  const out = [...options];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

function savedOptionOrder(result: unknown, count: number): OptionOrder | undefined {
  if (!result || typeof result !== "object" || !("optionOrder" in result)) return undefined;
  const order = result.optionOrder;
  if (!order || typeof order !== "object" || Array.isArray(order) || Object.keys(order).length !== count) return undefined;
  const entries = Array.from(LETTERS.slice(0, count), letter => [letter, (order as Record<string, unknown>)[letter]] as const);
  const positions = entries.map(([, position]) => position);
  if (new Set(positions).size !== count || !positions.every(position => typeof position === "number" && Number.isInteger(position) && position >= 1 && position <= count)) return undefined;
  return Object.fromEntries(entries) as OptionOrder;
}

/** Open and grading calls assign letters; answered cards use the saved map or show the old unlettered shuffle. */
export function displayOptions<T>(options: readonly T[], seed: string, lettering?: Lettering): DisplayOptions<T> {
  const count = options.length;
  if (!lettering || count === 0 || count > LETTERS.length) return { options: shuffleOptions(options, seed) };
  if (lettering !== "assign") {
    const optionOrder = savedOptionOrder(lettering.result, count);
    return optionOrder ? { options: Object.values(optionOrder).map(position => options[position - 1]!), optionOrder }
      : { options: shuffleOptions(options, seed) };
  }
  const displayed = shuffleOptions(options.map((option, index) => ({ option, position: index + 1 })), seed);
  return {
    options: displayed.map(({ option }) => option),
    optionOrder: Object.fromEntries(displayed.map(({ position }, index) => [LETTERS[index]!, position])),
  };
}

export function displayedLetter(order: OptionOrder | undefined, index: number): string | undefined {
  const letter = LETTERS[index];
  return letter && order && Object.hasOwn(order, letter) ? letter : undefined;
}

/** These are display observations, independent of validation and correctness. No pick still carries the map. */
export function optionResult<T>(options: readonly T[], seed: string | undefined, keyOf: (option: T) => string, picked?: string): { optionOrder?: OptionOrder; letter?: string } {
  if (seed === undefined || !options.length || options.length > LETTERS.length) return {};
  const displayed = displayOptions(options, seed, "assign");
  const letter = picked === undefined ? undefined : displayedLetter(displayed.optionOrder, displayed.options.findIndex(option => keyOf(option) === picked));
  return { optionOrder: displayed.optionOrder!, ...(letter === undefined ? {} : { letter }) };
}

export function optionLetterDescription(result: string, options: string): string {
  return `When single-select options are lettered, \`${result}.optionOrder\` maps each displayed letter to its one-based position in your original \`${options}\` array, and \`${result}.letter\` gives the selected answer’s displayed letter.`;
}

export const GRADED_OPTION_LETTERS = optionLetterDescription("grading.result", "payload.options");