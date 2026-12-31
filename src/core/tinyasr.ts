import { BATCH_DICTATION_LANGUAGES, batchDictationLanguageHint, type DictationLanguage } from "./dictation.ts";

/** One downloadable TinyASR model. It recognizes the one language it is told
 * to; several languages can share a file. Sizes and hashes are of the files
 * at the revision pinned in src/server/local-stt/model.ts. */
export interface TinyAsrPack {
	name: string;
	languages: readonly string[];
	size: number;
	sha256: string;
}

/** The published models for languages in the app's dictation catalog. */
export const TINYASR_PACKS: readonly TinyAsrPack[] = [
	{ name: "nl-sv-no-da-is-af", languages: ["af", "da", "nl", "no", "sv"], size: 38_278_216, sha256: "f3953e13b986071c11fc333ae6d9ca973fc0a67e9364fb5203e4ac7082e8d234" },
	{ name: "ar", languages: ["ar"], size: 31_288_180, sha256: "ab77dcb6a17fd2b4b0d0ecf1534f6b1147ab28dbabcd6e5a4c4340bdd5eeb4e3" },
	{ name: "ka-hy", languages: ["hy", "ka"], size: 36_813_389, sha256: "28977ea8f4dae34968e1bc8f717dc8c34773fdbad97e5991c4fa369e22e5d73b" },
	{ name: "gu-bn-pa-si-or-as", languages: ["as", "gu", "pa"], size: 38_290_793, sha256: "5199fb8981ed019731d7baa1b078043607814b9c10ee76f0ef741a4583d9c83d" },
	{ name: "be", languages: ["be"], size: 36_771_925, sha256: "550c75a2e67f7d9a8f9a294a30d174ea3d4e6823035ce7905581f034c406f744" },
	{ name: "bn", languages: ["bn"], size: 35_834_382, sha256: "acf676cdf33b97072f83224a5af7af105f1a4d86d7e448b6a4afc5d387cba791" },
	{ name: "bg-sr-hr-bs-sl-mk", languages: ["bg", "bs", "hr", "mk", "sl", "sr"], size: 36_792_910, sha256: "5a0818f88129b4ca15a6e5684901329a056661d9b8b8025d69ac8bb242d9d189" },
	{ name: "zh", languages: ["zh"], size: 37_248_428, sha256: "533cd1ccf30fc6f4e0308dfa81f80f0323bacc51a927c1850a24e7a8e176bb59" },
	{ name: "pl-cs-sk", languages: ["cs", "pl", "sk"], size: 31_813_763, sha256: "66ecf9a7b787e9dc77e8b1eb56357e38f309101ea8c531825b34961f8da891fd" },
	{ name: "en-ru-uk", languages: ["en", "ru", "uk"], size: 33_400_935, sha256: "5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53" },
	{ name: "hu-fi-et", languages: ["et", "fi", "hu"], size: 37_774_766, sha256: "1a9748a89206e1dd0d34111d36e9c26e6ce81118da9258287601adcaaebca353" },
	{ name: "fr-de", languages: ["de", "fr"], size: 32_274_593, sha256: "bad824503ae2250abab9004e36e863746e540209e01200a2294314e185a6b226" },
	{ name: "el", languages: ["el"], size: 35_845_004, sha256: "d3f8672c1908d2bcc34c92ee33b32ea89deea0c0e94559b923d5b4a7f3cc2361" },
	{ name: "he", languages: ["he"], size: 37_799_563, sha256: "dcda824d137c690816796803af6dfccaab82beb3a1d9387e446803b12aa2d365" },
	{ name: "hi-mr-ur", languages: ["hi", "mr", "ur"], size: 31_845_582, sha256: "e3e961db0dfb0fc7508b70015280a1e7aae97d5a458840ca08b7d475e59a94ed" },
	{ name: "id-ms", languages: ["id", "ms"], size: 31_307_736, sha256: "5f4dc3a9a59b4ffbac3dfcef3cbd487c1859cb3967f38c1400e7a85230ae7eac" },
	{ name: "en-es-it-pt", languages: ["es", "it", "pt"], size: 32_201_841, sha256: "7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20" },
	{ name: "ja", languages: ["ja"], size: 38_764_152, sha256: "a45ae9ceefd835f445129186d305162ee40a2c7603b2c8bd762e4a51cbb303d7" },
	{ name: "ta-te-kn-ml", languages: ["kn", "ta", "te"], size: 38_749_394, sha256: "650a602c38c3472f0edc7aed79419fa059dc1b8887dc2e49e2333503add04853" },
	{ name: "kk-ky", languages: ["kk"], size: 37_766_858, sha256: "9af0bc3bb49824d7c5e02a9f81118b19d5d8984af75479a8ab18e8e0ccc7bd12" },
	{ name: "ko", languages: ["ko"], size: 37_771_646, sha256: "90628502ceb88b0d06f7d47a0d01f2a2c5be7ff5df940050c8a58837396a24f0" },
	{ name: "lt-lv", languages: ["lt", "lv"], size: 36_807_639, sha256: "908d833e27a77289c20ff114b9567e45836d33eb7b79af037df649906b7d6991" },
	{ name: "mn", languages: ["mn"], size: 36_715_471, sha256: "4ad0c074a4996f2e7de27a96504b5967fb53dc218b1c701c7c7b34d87f50f295" },
	{ name: "fa", languages: ["fa"], size: 35_815_690, sha256: "88dce8f9af55e337f325834222808017fe5764a35e5a8ac52375b4779808e71f" },
	{ name: "ro-sq", languages: ["ro"], size: 36_809_390, sha256: "3ded1e7a2330cf38ebabbf1521d90f91ab6f3c32fbf01be009910fc190546d91" },
	{ name: "th-lo", languages: ["th"], size: 36_804_870, sha256: "0293cfe94a3a344c308365e348570427d6436f7bcc737da961d69eedc4c2b7d8" },
	{ name: "tr-az", languages: ["tr"], size: 31_313_496, sha256: "8c24de3262e4615cb0734a32be7ebf9e48eaddf60d9a9bfd4f95d16bb0691a78" },
	{ name: "vi", languages: ["vi"], size: 36_794_068, sha256: "57435cb0ccc03aabd571b15fe550dcb5474f7abc75d4e7f541aaa7d5cf6d25fe" },
];

export function tinyAsrPack(language: DictationLanguage): TinyAsrPack | undefined {
	const code = batchDictationLanguageHint(language);
	return code && TINYASR_PACKS.find((pack) => pack.languages.includes(code));
}

/** Model id in the local speech API and the name of its download folder. */
export const tinyAsrModelId = (pack: TinyAsrPack) => `tinyasr-${pack.name}`;

/** No automatic detection: speech in any other language is left out. */
export const TINYASR_LANGUAGES = BATCH_DICTATION_LANGUAGES.filter(({ code }) => tinyAsrPack(code));
