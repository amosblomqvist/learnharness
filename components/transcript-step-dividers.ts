export type TranscriptPartDisplay = "plain-tool" | "visible" | "hidden" | "step" | "side-entry" | "teach";

/** Step anchors have no visual weight. Find the nearest rendered content on
 * either side, with phase and side entries counting as visible content. The
 * live tail cannot decide until content arrives; do not paint a provisional rule. */
export function transcriptStepDividers(parts: readonly TranscriptPartDisplay[], liveTail: boolean): ReadonlySet<number> {
	const dividers = new Set<number>();
	let afterPlain = false;
	const waiting: number[] = [];
	const resolve = (beforePlain: boolean) => {
		if (!afterPlain || !beforePlain) {
			for (const index of waiting) dividers.add(index);
		}
		waiting.length = 0;
		afterPlain = beforePlain;
	};
	for (const [index, part] of parts.entries()) {
		switch (part) {
			case "hidden": break;
			case "step":
				if (index > 0) waiting.push(index);
				break;
			case "side-entry":
				if (index > 0) dividers.add(index);
				resolve(false);
				break;
			case "plain-tool": resolve(true); break;
			case "teach":
			case "visible": resolve(false); break;
		}
	}
	if (!liveTail) resolve(false);
	return dividers;
}
