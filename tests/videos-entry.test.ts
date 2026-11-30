import assert from "node:assert/strict";
import { test } from "node:test";
import { videoRowMeta } from "../components/videos/sidebar-videos.tsx";
import { videoContinueMeta } from "../components/continue-meta.ts";
import { filterPalette, paletteItems, PALETTE_GROUPS } from "../components/palette-items.ts";
import type { VideoSummary } from "../src/core/videos.ts";

const v = (over: Partial<VideoSummary>): VideoSummary => ({ id: "vid_1", title: "Gradient descent", kind: "full", status: "ready", step: "captions", createdAt: "", updatedAt: "", ...over });

test("the sidebar's right-hand note for a video", () => {
	assert.equal(videoRowMeta(v({ status: "review" })), "script");
	assert.equal(videoRowMeta(v({ status: "queued" })), "queued");
	assert.equal(videoRowMeta(v({ status: "ready", durationSeconds: 740 })), "12:20");
	assert.equal(videoRowMeta(v({ status: "failed" })), "failed");
	assert.equal(videoRowMeta(v({ status: "making" })), "making");
});

test("Continue lines for videos; finished ones are done", () => {
	assert.equal(videoContinueMeta(v({ status: "review" })), "Script to review");
	assert.equal(videoContinueMeta(v({ status: "queued" })), "Waiting to render");
	assert.equal(videoContinueMeta(v({ status: "making", progress: "Rendering scene 4 of 6" })), "Rendering scene 4 of 6");
	assert.equal(videoContinueMeta(v({ status: "failed" })), "Needs another try");
	assert.equal(videoContinueMeta(v({ status: "ready" })), null);
});

test("⌘K: New video, and every video in a Videos group", () => {
	assert.ok(PALETTE_GROUPS.includes("Videos"));
	const items = paletteItems({ chats: [], pathname: "/", videos: [v({ status: "ready", durationSeconds: 740 })] });
	const item = items.find((i) => i.id === "video-vid_1")!;
	assert.equal(item.group, "Videos");
	assert.equal(item.meta, "12:20");
	assert.deepEqual(item.effect, { kind: "navigate", href: "/videos/vid_1" });
	assert.ok(filterPalette(items, "new video").some((i) => i.id === "new-video"));
});
