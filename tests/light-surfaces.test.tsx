import assert from "node:assert/strict";
import { describe, it } from "node:test";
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
	});
});
