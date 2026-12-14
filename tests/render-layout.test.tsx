/**
 * First paint follows the theme end to end: the record and the theme
 * files on a temp LH_DATA_DIR → readThemeBoot → renderIndexHtml (what the
 * Hono server serves: index.html with the theme class + color variables on
 * <html> and the boot JSON for the client). And the status chrome speaks
 * the theme's tokens.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-layout-theme-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { readThemeBoot, writeSettingsRecord, themeStore } = await import("../src/server/index.ts");
const { renderIndexHtml } = await import("../src/http/spa.ts");
const { AnsweredCard } = await import("../components/answered-card.tsx");

after(() => fs.rmSync(TMP_DATA, { recursive: true, force: true }));

const TEMPLATE = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");

/** The index.html the server answers with: the <html> tag and the boot script. */
function html(): string {
	return renderIndexHtml(TEMPLATE, readThemeBoot());
}

describe("first paint follows the theme", () => {
	it("Rosé Pine Dawn renders light with its colors on <html>", () => {
		writeSettingsRecord({ version: 1, appearance: { theme: "rose-pine-dawn" } });
		const out = html();
		assert.match(out, /<html lang="en" class="light"/);
		assert.match(out, /--background:#faf4ed/);
		assert.match(out, /--foreground:#575279/);
	});

	it("an imported theme paints from its file; overrides paint over it", () => {
		themeStore.writeTheme("my-paper", {
			name: "My Paper",
			mode: "light",
			colors: {
				background: "#fdfdfd",
				surface: "#ffffff",
				border: "#dddddd",
				text: "#222222",
				textMuted: "#666666",
				accent: "#3366ff",
				bold: "#222222",
				italic: "#222222",
				code: "#aa5500",
				error: "#cc0000",
				success: "#008800",
				warning: "#aa7700",
			},
		});
		writeSettingsRecord({ version: 1, appearance: { theme: "my-paper", colors: { warning: "#123456" } } });
		const out = html();
		assert.match(out, /<html lang="en" class="light"/);
		assert.match(out, /--lh-accent:#3366ff/);
		assert.match(out, /--lh-warning:#123456/);
	});

	it("the boot JSON carries the appearance delta and the active theme for the client", () => {
		writeSettingsRecord({ version: 1, appearance: { theme: "rose-pine-dawn" } });
		const out = html();
		const boot = JSON.parse(/<script id="lh-boot" type="application\/json">(.*?)<\/script>/s.exec(out)![1]!);
		assert.equal(boot.appearance.theme, "rose-pine-dawn");
		assert.equal(boot.theme.mode, "light");
		assert.ok(out.indexOf("lh-boot") < out.indexOf("</head>"));
	});

	it("a theme name cannot break out of the boot script", () => {
		const out = renderIndexHtml(TEMPLATE, { appearance: undefined, theme: { ...readThemeBoot().theme, name: "</script><b>x" }, vars: {} });
		assert.doesNotMatch(out, /<\/script><b>x/);
	});

	it("no record = the Default dark theme", () => {
		fs.rmSync(path.join(TMP_DATA, "settings.json"), { force: true });
		const out = html();
		assert.match(out, /<html lang="en" class="dark"/);
		assert.match(out, /--background:#141414/);
	});
});

describe("status chrome speaks the theme tokens", () => {
	it("an answered quiz's correct chip uses the success token", () => {
		const out = renderToStaticMarkup(
			<AnsweredCard
				answer={{
					kind: "quiz",
					questionText: "2+2?",
					options: [
						{ index: 1, label: "4" },
						{ index: 2, label: "5" },
					],
					answers: [{ index: 1, label: "4", value: "a" }],
					correct: true,
					correctIndices: [1],
					dontKnow: false,
					answeredAt: "synthetic",
				}}
			/>,
		);
		assert.match(
			out,
			/data-slot="status-badge"[^>]*color:var\(--lh-success\);background-color:color-mix\(in oklab, var\(--lh-success\) 15%, transparent\)/,
		);
		assert.doesNotMatch(out, /green-500/);
	});
});
