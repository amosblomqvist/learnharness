/** A hinge reading as the host saves it, for the hinge, transcript, pipeline and tools tests. Synthetic data only: a
 * text of seven sentences, with questions on 博物馆, 菜单, 卖完, 羊肉面 and 香菜. */
const t0 = 1_763_200_000_000;

/** Every word of the text with its pinyin and meaning; a token with no pinyin is punctuation. */
const MEAN: Record<string, [string, string]> = {
  "上周": ["shàngzhōu", "last week"], "我": ["wǒ", "I; me"], "和": ["hé", "and; with"], "朋友": ["péngyou", "friend"], "去": ["qù", "to go"],
  "了": ["le", "completed-action marker"], "上海": ["Shànghǎi", "Shanghai"], "我们": ["wǒmen", "we; us"], "参观": ["cānguān", "to visit; tour"],
  "博物馆": ["bówùguǎn", "museum"], "博物館": ["bówùguǎn", "museum"], "然后": ["ránhòu", "then"], "吃": ["chī", "to eat"], "面": ["miàn", "noodles"],
  "看": ["kàn", "to look at; watch"], "一下": ["yíxià", "a little; briefly"], "菜单": ["càidān", "menu"], "牛肉面": ["niúròumiàn", "beef noodles"],
  "卖完": ["mài wán", "sold out"], "要": ["yào", "to want; would like"], "两": ["liǎng", "two"], "碗": ["wǎn", "bowl (measure word)"],
  "羊肉面": ["yángròumiàn", "lamb noodles"], "羊肉": ["yángròu", "lamb"],"不要": ["bú yào", "do not want"], "香菜": ["xiāngcài", "cilantro"], "后来": ["hòulái", "later; afterwards"],
  "电影": ["diànyǐng", "film"],
};
export type Token = { w: string; pronunciation?: string; meaning?: string };
/** One sentence from its words split by spaces. */
export const sentence = (words: string): Token[] => words.split(" ").map(w => (MEAN[w] ? { w, pronunciation: MEAN[w]![0], meaning: MEAN[w]![1] } : { w }));

export const HINGE_TEXT: Token[][] = [
  "上周 我 和 朋友 去 了 上海 。", "我们 参观 了 博物馆 。", "然后 我们 去 吃 面 。", "我们 看 了 一下 菜单 。", "牛肉面 卖完 了 。",
  "我 要 了 两 碗 羊肉面 ， 不要 香菜 。", "后来 我们 去 看 了 电影 。",
].map(sentence);

const option = (label: string, stands_for?: string) => (stands_for ? { label, stands_for } : { label });
export const HINGE_QUESTIONS = [
  { sentence: 2, question: "What place did they visit in Shanghai before they went for noodles?", options: [option("A shop", "商店"), option("A museum"), option("A bridge"), option("A tea house")], correctAnswer: "A museum" },
  { sentence: 4, question: "At the noodle place, what did they look at?", options: [option("The menu"), option("The bill", "买单"), option("A film"), option("The road")], correctAnswer: "The menu" },
  { sentence: 5, question: "Why did they not get beef noodles?", options: [option("They were too spicy"), option("They were sold out"), option("They cost too much")], correctAnswer: "They were sold out" },
  { sentence: 6, question: "What did he order?", options: [option("Two bowls of beef noodles"), option("Two bowls of lamb noodles"), option("Two bowls of rice")], correctAnswer: "Two bowls of lamb noodles" },
  { sentence: 6, question: "What did he ask them to leave out?", options: [option("Chili"), option("Rice"), option("Cilantro"), option("Tea")], correctAnswer: "Cilantro" },
];

/** The hinge reading on these five target entries, in question order. */
export const hingePayload = (target: object[]) => ({ target, language: "zh", text: HINGE_TEXT, questions: HINGE_QUESTIONS });

/** The pose of hinge reading `n` (problem `hp<n>`, call `ht<n>`) and its acknowledgment. */
export function hingePose(n: number, payload: object, ts = t0) {
  const input = { statement: "Read the text and answer the questions.", mode: "recall", modelSolution: "1 A museum (博物馆); 2 The menu (菜单); 3 sold out (卖完); 4 lamb noodles (羊肉面); 5 cilantro (香菜)", payload };
  return [
    { id: `ha${n}`, role: "assistant", content: [{ type: "toolCall", id: `ht${n}`, name: "hinge_reading", arguments: input }], stopReason: "toolUse", timestamp: ts },
    { id: `hr${n}`, role: "toolResult", toolCallId: `ht${n}`, toolName: "hinge_reading", content: [], isError: false, timestamp: ts,
      details: { pluginProblem: { protocolVersion: 1, problemId: `hp${n}`, pluginId: "language-learning", typeId: "hinge_reading", label: "Read and answer", contractVersion: 1, input } } },
  ];
}

/** One submission on hinge reading `n`, message `id`, with its processing result when given. */
export function hingeSubmit(id: string, n: number, submission: object, processing?: object, thinking = "", ts = t0) {
  const envelope = { kind: "plugin-problem-submission", problemId: `hp${n}`, pluginId: "language-learning", typeId: "hinge_reading", contractVersion: 1, submission, thinking,
    ...(processing ? { processing: { result: processing } } : {}), submittedAt: "2026-11-18T00:00:00Z" };
  return { id, role: "custom", customType: "plugin-problem-submission", content: JSON.stringify(envelope), display: true, details: envelope, timestamp: ts };
}

/** The tutor's conclude of hinge reading `n` and its result. */
export function hingeConclude(n: number, outcome = "solved", ts = t0) {
  return [
    { id: `hk${n}`, role: "assistant", content: [{ type: "toolCall", id: `hkc${n}`, name: "conclude", arguments: { outcome, verdict: "v", rung: null, missClass: null } }], stopReason: "toolUse", timestamp: ts },
    { id: `hkr${n}`, role: "toolResult", toolCallId: `hkc${n}`, toolName: "conclude", content: [], details: null, isError: false, timestamp: ts },
  ];
}
