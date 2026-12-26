import assert from "node:assert/strict";
import { test } from "node:test";
import { escapeSequenceSemicolons, renderMermaid } from "../components/mermaid-render.ts";

const HEAD = "sequenceDiagram\n  participant K as kubelet\n  participant A as API\n";

test("a semicolon in message, note or block text renders as text", () => {
	for (const body of [
		"  K->>K: containerd: скачать образ, запустить; CNI: выдать IP",
		"  Note over K: раз; два",
		"  alt раз; два\n  K->>A: x\n  end",
	]) {
		const { svg, error } = renderMermaid(HEAD + body);
		assert.equal(error, null, body);
		assert.match(svg!, /;/);
	}
	assert.match(renderMermaid(`${HEAD}  K->>K: запустить; CNI: выдать IP`).svg!, /выдать IP/);
});

test("real separators and entities survive beside an escaped semicolon", () => {
	assert.equal(
		escapeSequenceSemicolons(`${HEAD}  K->>A: один; A->>K: два\n  K->>A: a #lt; b;\n  K->>K: раз; два`),
		`${HEAD}  K->>A: один; A->>K: два\n  K->>A: a #lt; b;\n  K->>K: раз#59; два`,
	);
});

test("charts without such a semicolon keep their original error", () => {
	assert.equal(escapeSequenceSemicolons('flowchart LR\n  A["a; b"] --> B'), null);
	const broken = `${HEAD}  K->>K: раз; два\n  K ??? A`;
	assert.match(renderMermaid(broken).error!, /line 4/);
	assert.equal(renderMermaid(broken).svg, null);
});
