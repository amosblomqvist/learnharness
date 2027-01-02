/** Offline layout check: node --import tsx scripts/smoke-callout-layout.mjs
 * Compiles the app's CSS and renders real Markdown callouts in installed Chrome. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";
import puppeteer from "puppeteer-core";

globalThis.React = React;
const { MessageResponse } = await import("../components/ai-elements/message.tsx");
const { InteractionLayersProvider } = await import("../components/interaction-layers.tsx");
const markdown = [
	"> [!IMPORTANT]\n> ## Key rule\n>\n> Core idea.\n>\n> ---",
	"> [!NOTE]\n> A note.\n>\n> ### Final heading",
];
const html = renderToStaticMarkup(React.createElement(InteractionLayersProvider, null,
	...markdown.map((children, key) => React.createElement(MessageResponse, { key, mode: "static", children }))));
const css = await postcss([tailwind({ base: process.cwd() })]).process(fs.readFileSync("app/globals.css", "utf8"), { from: path.resolve("app/globals.css") });
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-callout-layout-"));
let browser;
try {
	browser = await puppeteer.launch({
		...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" }),
		headless: true, userDataDir: path.join(scratch, "chrome"),
		args: ["--disable-background-networking", "--disable-sync", "--no-first-run"],
	});
	const page = await browser.newPage();
	await page.setRequestInterception(true);
	page.on("request", request => void request.abort());
	await page.setContent(`<style>${css.css}</style>${html}`);
	const margins = await page.$$eval('[data-testid="md-callout"]', callouts => callouts.map(callout => ({
		first: getComputedStyle(callout.firstElementChild).marginTop,
		last: getComputedStyle(callout.lastElementChild).marginBottom,
	})));
	assert.deepEqual(margins, markdown.map(() => ({ first: "0px", last: "0px" })));
	console.log("Callout layout verified:", margins);
} finally {
	await browser?.close();
	fs.rmSync(scratch, { recursive: true });
}
