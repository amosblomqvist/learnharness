/**
 * Narration pacing (video_utils/pace.py): the factor that lands a narration on
 * 150 words a minute, and the time map that keeps cues on their words.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";

const root = path.join(import.meta.dirname, "..", "python");

/** Runs `expr` in Python with video_utils.pace imported; -B: no bytecode caches in the repo. */
function py(expr: string): unknown {
	const code = `import sys, json; sys.path.insert(0, ${JSON.stringify(root)}); from video_utils.pace import pace_factor, map_time; print(json.dumps(${expr}))`;
	const r = spawnSync("python3", ["-B", "-I", "-c", code], { encoding: "utf8" });
	assert.equal(r.status, 0, r.stderr);
	return JSON.parse(r.stdout);
}

test("pace: one factor lands the narration on 150 WPM; pauses keep their length; clamped 0.80–1.25", () => {
	assert.equal(py("round(pace_factor(145, 50, 10), 3)"), 1.042); // 50 / (145×60/150 − 10)
	assert.equal(py("pace_factor(150, 50, 10)"), 1.0); // already 150
	assert.equal(py("pace_factor(100, 60, 0)"), 1.25); // raw 1.5
	assert.equal(py("pace_factor(300, 60, 0)"), 0.8); // raw 0.5
	assert.equal(py("pace_factor(0, 0, 5)"), 1.0); // nothing to pace
	const s = "[{'start': 0, 'end': 4}, {'start': 4.25, 'end': 8}]";
	assert.deepEqual(py(`[round(map_time(t, ${s}, 2), 3) for t in (2, 4.25, 8, 8.4)]`), [1, 2.25, 4.125, 4.525]);
});
