/**
 * The surfaces that hardcoded dark (light-mode wave, 2026-10-29): each now
 * reads the active palette or the rendered mode.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { MERMAID_FONT_SIZE, PELE_RENDER_OPTIONS, renderMermaid } from "../components/mermaid-render.ts";

describe("chat diagrams (pele)", () => {
	it("pins base fontSize, disabled external links/images, Temml trust/XSS safety, and house --pele-* tokens", () => {
		assert.equal(PELE_RENDER_OPTIONS.fontSize, MERMAID_FONT_SIZE);
		assert.equal(PELE_RENDER_OPTIONS.images, false);
		assert.equal(PELE_RENDER_OPTIONS.links, false);
		const inlineMath = renderMermaid('flowchart LR\nA["$$x^2$$"]');
		assert.equal(inlineMath.error, null);
		assert.ok(inlineMath.svg?.includes('xmlns="http://www.w3.org/1998/Math/MathML"'), "emits XML-namespaced MathML");
		assert.ok(!inlineMath.svg?.includes('display="block"'), "labels stay inline (displayMode: false)");
		// Temml's real isTrusted gates: \includegraphics and \style (both succeed if trust: true).
		const blockedImg = renderMermaid('flowchart LR\nA["$$\\includegraphics{https://example.invalid/x.png}$$"]');
		assert.equal(blockedImg.error, null);
		assert.ok(!blockedImg.svg?.includes("<img"), "trust: false rejects \\includegraphics");
		assert.ok(!blockedImg.svg?.includes('class="pele-math"'), "untrusted \\includegraphics falls back cleanly");
		const blockedStyle = renderMermaid('flowchart LR\nA["$$\\style{color:red}{x}$$"]');
		assert.equal(blockedStyle.error, null);
		assert.ok(!blockedStyle.svg?.includes('class="pele-math"'), "trust: false rejects \\style");
		const xssAttempt = renderMermaid('flowchart LR\nA["$$\\text{</math><script>alert(1)</script>}$$"]');
		assert.equal(xssAttempt.error, null);
		assert.ok(!xssAttempt.svg?.includes("<script"), "script tag inside \\text is escaped");
		const css = readFileSync("app/globals.css", "utf8");
		assert.ok(css.includes("--pele-font: var(--font-prose);"), "globals.css binds --pele-font to reading font");
		assert.ok(css.includes(".pele-math math {"), "globals.css scopes MathML rules under .pele-math");
		assert.ok(css.includes("[data-streamdown=\"mermaid\"] svg.pele {"), "globals.css scales svg.pele to its em holder");
		for (const token of ["--pele-bg:", "--pele-fg:", "--pele-line:", "--pele-surface:", "--pele-border:", "--pele-accent:"]) {
			assert.ok(css.includes(token), `globals.css defines ${token}`);
		}
	});
});
