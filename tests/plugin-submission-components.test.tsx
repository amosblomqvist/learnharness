import React from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SubmittedImages } from "../components/submitted-images.tsx";
import { ThinkingBlock } from "../components/thinking-block.tsx";
import { ThinkingCard } from "../components/practice-cards.tsx";
import { AnsweredCard } from "../components/answered-card.tsx";
import { buildAnswer, type QuestionData } from "../src/core/index.ts";

Object.assign(globalThis, { React });
const image = { type: "image" as const, data: "iVBORw0KGgo=", mimeType: "image/png" };
const qd: QuestionData = { id: "call", kind: "explain", question: "Question?", mode: "text", options: [], createdAt: "now" };
const answer = buildAnswer(qd, { text: "" });

test("submitted images use explicit bytes, prose-sized previews, and no extra toolbar", () => {
	const html = renderToStaticMarkup(<SubmittedImages images={[image]} />);
	assert.match(html, /<figure[^>]*mx-auto[^>]*w-fit/); assert.match(html, /alt="Submitted image"/); assert.match(html, /data:image\/png;base64,iVBORw0KGgo=/);
	assert.match(html, /opacity-100/); assert.match(html, /--lh-prose-size/); assert.match(html, /--lh-prose-leading/);
	assert.match(html, /max-height:calc\([^;]*\* 5\)/); assert.match(html, /max-width:min\(100%, calc\(/);
	assert.doesNotMatch(html, /60vh|download|invert/);
	assert.equal(renderToStaticMarkup(<SubmittedImages />), "");
});

test("image-only practice thinking, question thinking, reading and answer containers remain visible at full pixel opacity", () => {
	const thinking = renderToStaticMarkup(<ThinkingBlock text="" images={[image]} />);
	assert.match(thinking, /Submitted image/); assert.doesNotMatch(thinking, /text-foreground\/50[^>]*><[^>]*img/);
	assert.match(renderToStaticMarkup(<ThinkingCard data={{ text: "", problemCallId: "problem", images: [image] }} />), /Submitted image/);
	const html = renderToStaticMarkup(<AnsweredCard answer={{ ...answer, images: { answer: [image], thinking: [image], readingThinking: [image] } }} />);
	assert.match(html, /reading-thinking-block/); assert.match(html, /your-thinking/);
	assert.equal((html.match(/alt="Submitted image"/g) ?? []).length, 3);
	assert.match(renderToStaticMarkup(<ThinkingBlock text="drawing.png" />), /drawing.png/);
	assert.doesNotMatch(renderToStaticMarkup(<ThinkingBlock text="drawing.png" />), /<img/);
});
