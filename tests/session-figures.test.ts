import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	extractSessionFigures,
	referencedFigureForQuestion,
	resolveSessionFigureSelection,
	stepSessionFigureId,
	type LhViewMessage,
} from "../src/core/index.ts";

const VALID_SHA = "a".repeat(64);

describe("extractSessionFigures", () => {
	it("extracts visual steers, show_image outputs, complete mermaid fences, and learner images in order", () => {
		const messages: LhViewMessage[] = [
			{
				id: "u1",
				role: "user",
				parts: [
					{ type: "text", text: "Check my circuit" },
					{ type: "image", data: "ZmFrZQ==", mimeType: "image/png" },
				],
			},
			{
				id: "s1",
				role: "user",
				parts: [
					{
						type: "data-subagent-artifact",
						data: {
							kind: "visual",
							result: { svg: '<svg viewBox="0 0 100 60"><title>PLC Input\nSinking</title></svg>' },
							ui: { inverted: true },
						},
					},
					{
						type: "data-subagent-artifact",
						data: {
							kind: "visual",
							result: { svg: "", notes: "failed" },
						},
					},
					{
						type: "data-subagent-artifact",
						data: {
							kind: "visual",
							result: {
								svg: '<svg viewBox="0 0 100 60"></svg>',
								image: { path: "C:\\docs\\notes.pdf", snapshotId: VALID_SHA, page: 3 },
							},
							ui: { inverted: true },
						},
					},
				],
			},
			{
				id: "a1",
				role: "assistant",
				parts: [
					{
						type: "tool-show_image",
						toolCallId: "img1",
						state: "output-available",
						output: {
							snapshotId: VALID_SHA,
							mimeType: "image/jpeg",
							path: "/tmp/motor-plate.jpg",
							width: 400,
							height: 300,
							caption: "Nameplate 24V",
						},
					},
					{
						type: "tool-show_image",
						toolCallId: "img_bad",
						state: "output-available",
						output: { snapshotId: "bad", mimeType: "image/png", path: "/x.png", width: 10, height: 10 },
					},
					{
						type: "text",
						text: "Here is the loop:\n```mermaid\ngraph LR\nA --> B\n```\nAnd streaming:\n```mermaid\ngraph TD\nX -->",
					},
				],
			},
		];

		const figures = extractSessionFigures(messages);
		assert.equal(figures.length, 5);
		assert.deepEqual(
			figures.map((f) => [f.index, f.kind, f.label]),
			[
				[1, "learner-image", "Uploaded image"],
				[2, "visual", "PLC Input Sinking"],
				[3, "visual", "notes.pdf · p.3"],
				[4, "image", "Nameplate 24V"],
				[5, "mermaid", "Diagram"],
			],
		);

		assert.equal(figures[1]!.kind, "visual");
		if (figures[1]!.kind === "visual") {
			assert.equal(figures[1]!.invertible, true);
			assert.equal(figures[1]!.inverted, true);
			assert.equal(figures[1]!.messageId, "s1");
		}
		if (figures[2]!.kind === "visual") {
			assert.equal(figures[2]!.invertible, false);
			assert.equal(figures[2]!.inverted, false);
			assert.equal(figures[2]!.snapshotId, VALID_SHA);
		}
		if (figures[3]!.kind === "image") {
			assert.equal(figures[3]!.id, "image:img1");
			assert.equal(figures[3]!.mimeType, "image/jpeg");
		}
		if (figures[4]!.kind === "mermaid") {
			assert.equal(figures[4]!.chart, "graph LR\nA --> B");
		}
	});
});

describe("figure reference and selection helpers", () => {
	const sampleMessages: LhViewMessage[] = [
		{
			id: "s1",
			role: "user",
			parts: [{ type: "data-subagent-artifact", data: { kind: "visual", result: { svg: "<svg><title>Wiring</title></svg>" } } }],
		},
		{
			id: "s2",
			role: "user",
			parts: [{ type: "data-subagent-artifact", data: { kind: "visual", result: { svg: "<svg><title>PID Loop</title></svg>" } } }],
		},
	];
	const figures = extractSessionFigures(sampleMessages);

	it("matches explicit Figure/Fig/Gambar/Diagram references and ignores out-of-range numbers", () => {
		assert.equal(referencedFigureForQuestion(figures, "Look at Figure 1")?.id, figures[0]!.id);
		assert.equal(referencedFigureForQuestion(figures, "Check Fig. #2", "details")?.id, figures[1]!.id);
		assert.equal(referencedFigureForQuestion(figures, "Lihat Gambar 1 di atas")?.id, figures[0]!.id);
		assert.equal(referencedFigureForQuestion(figures, "", "See Diagram 2")?.id, figures[1]!.id);
		assert.equal(referencedFigureForQuestion(figures, "Look at Figure 99"), null);
		assert.equal(referencedFigureForQuestion(figures, "No reference here"), null);
		assert.equal(referencedFigureForQuestion([], "Figure 1"), null);
	});

	it("prioritizes manualId, then referencedId, then latest figure, dropping stale manualId", () => {
		assert.equal(
			resolveSessionFigureSelection(figures, { manualId: figures[0]!.id, referencedId: figures[1]!.id })?.id,
			figures[0]!.id,
		);
		assert.equal(
			resolveSessionFigureSelection(figures, { manualId: "stale-id", referencedId: figures[0]!.id })?.id,
			figures[0]!.id,
		);
		assert.equal(
			resolveSessionFigureSelection(figures, { manualId: null, referencedId: null })?.id,
			figures[1]!.id,
		);
		assert.equal(resolveSessionFigureSelection([], { manualId: null, referencedId: null }), null);
	});

	it("steps cyclically across multi-figure lists", () => {
		assert.equal(stepSessionFigureId(figures, figures[0]!.id, -1), figures[1]!.id);
		assert.equal(stepSessionFigureId(figures, figures[1]!.id, 1), figures[0]!.id);
		assert.equal(stepSessionFigureId(figures, figures[0]!.id, 1), figures[1]!.id);
		assert.equal(stepSessionFigureId(figures, "missing", 1), figures[0]!.id);
		assert.equal(stepSessionFigureId([], null, 1), null);
	});
});
