/** One model the local Hex app offers; independent of the selected
 * dictation engine (mirrors local-stt.ts). */
export interface HexModelInfo {
	id: string;
	name: string;
	installed: boolean;
	languages: readonly string[];
	supportsLanguageDetection: boolean;
}

/** The local Hex app's reachability and models, as the browser sees it. */
export type HexSttStatus =
	| { state: "not-running" }
	| { state: "unreachable" }
	| { state: "incompatible"; apiVersion: string }
	| { state: "ready"; models: readonly HexModelInfo[] };
