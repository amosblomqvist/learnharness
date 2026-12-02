/**
 * Make and check a reference short (src/agent/video/references/shorts/<topic>/), the way the app
 * makes a short: narrate its script with Kokoro, run the layout check on its scene code, render it.
 *
 *   npx tsx scripts/video-reference.ts <topic> [--narrate] [--validate] [--render]
 *
 * --narrate   writes durations.json (Kokoro af_heart) into the reference folder
 * --validate  runs validate_scenes.py on the header + scene.py; exits 1 unless 0 issues
 * --render    renders at -qh, joins and captions it, and prints the captioned MP4's path
 *
 * Everything happens in a temporary project under the OS temp folder, kept between flags of one run.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { ROOT } from "../config.ts";
import { toScript, type Raw } from "../src/agent/video/writer.ts";
import { sceneHeader } from "../src/agent/video/coder.ts";
import type { VideoSettings } from "../src/core/videos.ts";
import { projectPaths } from "../src/store/videos.ts";
import { addCaptions, generateNarration, joinVideo, renderScene } from "../src/server/video-media.ts";
import { runSandboxed, toolsRoot } from "../src/server/video-sandbox.ts";
import { ownSandbox } from "../src/server/own-tools.ts";
import { videoPython } from "../src/server/video-tools.ts";

const [topic, ...flags] = process.argv.slice(2);
if (!topic || !/^[a-z0-9-]+$/.test(topic) || flags.length === 0) {
	console.error("usage: npx tsx scripts/video-reference.ts <topic> [--narrate] [--validate] [--render]");
	process.exit(2);
}
const dir = path.join(ROOT, "src", "agent", "video", "references", "shorts", topic);
const script = toScript(JSON.parse(fs.readFileSync(path.join(dir, "script.json"), "utf8")) as Raw);
const settings = { kind: "short", minutes: 1, voice: "af_heart", sources: [], review: false } as unknown as VideoSettings;
const slug = topic.replace(/-/g, "_");
const root = path.join(os.tmpdir(), "jlt-reference");
const paths = projectPaths(`ref_${slug}`.slice(0, 64), slug, root);

function stage(): void {
	fs.mkdirSync(paths.src, { recursive: true });
	fs.mkdirSync(paths.audio, { recursive: true });
	fs.copyFileSync(path.join(dir, "durations.json"), paths.durations);
	fs.writeFileSync(path.join(paths.audio, "legend.json"), JSON.stringify(script.legend ?? []));
	fs.writeFileSync(paths.sceneFile, `${sceneHeader({ toolsRoot: toolsRoot(), durations: paths.durations, kind: "short" })}${fs.readFileSync(path.join(dir, "scene.py"), "utf8").replace(/^\s+/, "")}\n`);
}

if (flags.includes("--narrate")) {
	fs.rmSync(paths.root, { recursive: true, force: true });
	await generateNarration(script, paths, settings);
	fs.copyFileSync(paths.durations, path.join(dir, "durations.json"));
	const d = JSON.parse(fs.readFileSync(paths.durations, "utf8")) as Record<string, { scene_duration?: number }>;
	for (const sc of script.scenes) console.log(`${sc.name}: ${d[sc.name]?.scene_duration ?? "?"} s`);
}

if (flags.includes("--validate")) {
	stage();
	const validator = path.join(toolsRoot(), "video_utils", "validate_scenes.py");
	const r = await runSandboxed([videoPython(), validator, paths.sceneFile], { cwd: paths.intermediate, writeDir: paths.intermediate, timeoutMs: 10 * 60_000, ...ownSandbox() });
	console.log(r.stdout);
	if (r.stderr.trim()) console.error(r.stderr.slice(-4000));
	if (!/TOTAL:\s*0\s+issues/.test(r.stdout)) process.exit(1);
}

if (flags.includes("--render")) {
	stage();
	for (const sc of script.scenes) await renderScene(sc.name, paths, settings);
	const joined = await joinVideo(script.scenes.map((s) => s.name), paths, settings);
	const cap = await addCaptions(paths, settings, { video: joined.video });
	console.log(cap.captioned);
}
