/** Learner responses to refresher offers: refreshers.jsonl under the data
 *  root, append-only. Schedules are derived (core/refreshers.ts), not stored. */

import { REFRESHER_RESPONSES_FILE } from "../../config.ts";
import type { RefresherResponseStore } from "../core/ports.ts";
import { parseRefresherResponse } from "../core/refreshers.ts";
import { appendJsonlLine, readJsonlLines } from "./jsonl.ts";

export const refresherResponseStore: RefresherResponseStore = {
	append: (response) => appendJsonlLine(REFRESHER_RESPONSES_FILE, response),
	read: () => readJsonlLines(REFRESHER_RESPONSES_FILE).flatMap((line) => parseRefresherResponse(line) ?? []),
};
