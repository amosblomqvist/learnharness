import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";
import { srtToVtt, videoFileResponse, reviewFrames } from "../src/server/video-files.ts";
import { videoDeps } from "../src/server/videos.ts";
import { newVideoId, projectPaths, writeVideo } from "../src/store/videos.ts";
import { POST as createRoute } from "../app/api/videos/route.ts";

const original = { ...videoDeps };
afterEach(() => { Object.assign(videoDeps, original); });

function fixture() {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "jlt-video-files-"));
	videoDeps.root = () => root;
	const id = newVideoId();
	const p = projectPaths(id, "gd", root);
	fs.mkdirSync(p.final, { recursive: true });
	fs.mkdirSync(p.review, { recursive: true });
	const mp4 = path.join(p.final, "gd_captioned.mp4");
	fs.writeFileSync(mp4, Buffer.alloc(1000, 7));
	fs.writeFileSync(path.join(p.final, "gd.srt"), "1\n00:00:01,500 --> 00:00:03,000\nHello there.\n");
	fs.writeFileSync(path.join(p.review, "Scene1_Why_seg_01.png"), "png");
	writeVideo({
		version: 1, id, title: "GD", kind: "full", createdAt: "", updatedAt: "", status: "ready", step: "captions", steps: {}, usage: {},
		settings: { kind: "full", sources: [], minutes: 5, voice: "am_puck", review: false, concept: "" },
		script: { title: "GD", slug: "gd", check: "", claims: [], scenes: [] },
		outputs: { captioned: mp4, srt: path.join(p.final, "gd.srt") },
	}, root);
	return { id };
}

test("the player can seek: a Range request gets 206 and exactly those bytes", async () => {
	const { id } = fixture();
	const r = await videoFileResponse(id, "gd_captioned.mp4", "bytes=0-99");
	assert.equal(r.status, 206);
	assert.equal(r.headers.get("content-range"), "bytes 0-99/1000");
	assert.equal(r.headers.get("content-type"), "video/mp4");
	assert.equal((await r.arrayBuffer()).byteLength, 100);
	const whole = await videoFileResponse(id, "gd_captioned.mp4", null);
	assert.equal(whole.status, 200);
	assert.equal(whole.headers.get("accept-ranges"), "bytes");
});

test("only the video's own outputs and review frames are served", async () => {
	const { id } = fixture();
	assert.equal((await videoFileResponse(id, "../video.json", null)).status, 404);
	assert.equal((await videoFileResponse(id, "video.json", null)).status, 404);
	assert.equal((await videoFileResponse(id, "review__Scene1_Why_seg_01.png", null)).status, 200);
	assert.equal((await videoFileResponse(id, "review__..%2Fx.png", null)).status, 404);
	assert.deepEqual(reviewFrames(id), ["review__Scene1_Why_seg_01.png"]);
});

test("captions also come as WebVTT for the player's track", async () => {
	assert.equal(srtToVtt("1\n00:00:01,500 --> 00:00:03,000\nHi.\n"), "WEBVTT\n\n1\n00:00:01.500 --> 00:00:03.000\nHi.\n");
	const { id } = fixture();
	const r = await videoFileResponse(id, "gd.vtt", null);
	assert.equal(r.status, 200);
	assert.match(await r.text(), /^WEBVTT\n\n1\n00:00:01\.500 --> 00:00:03\.000/);
});

test("creating a video with nothing to make it from is refused with a reason", async () => {
	const res = await createRoute(new Request("http://x/api/videos", { method: "POST", body: JSON.stringify({ kind: "full", sources: [] }) }));
	assert.equal(res.status, 400);
	assert.match(((await res.json()) as { error: string }).error, /lesson, some claims or notes/);
});

test("an output outside the video's folder is never served", async () => {
	const { id } = fixture();
	const { readVideo, writeVideo } = await import("../src/store/videos.ts");
	const r = readVideo(id, videoDeps.root())!;
	const outside = path.join(os.tmpdir(), `secret-${process.pid}.txt`);
	fs.writeFileSync(outside, "secret");
	writeVideo({ ...r, outputs: { ...r.outputs, video: outside } }, videoDeps.root());
	assert.equal((await videoFileResponse(id, path.basename(outside), null)).status, 404);
	const link = path.join(videoDeps.root(), id, "final", "gd_link.mp4");
	fs.symlinkSync(outside, link);
	writeVideo({ ...r, outputs: { ...r.outputs, video: link } }, videoDeps.root());
	assert.equal((await videoFileResponse(id, "gd_link.mp4", null)).status, 404, "links are not followed");
});
