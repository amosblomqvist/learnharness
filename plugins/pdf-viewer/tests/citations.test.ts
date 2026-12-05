import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import {
	buildPdfCitationHref,
	collectSessionPdfs,
	expandMatchToSentenceBounds,
	extractSessionCitations,
	findBestContextPassageOnPage,
	findTextMatchOnPage,
	mergeLineHighlightRects,
	parsePdfCitationHref,
	preprocessPdfCitations,
	resolveSessionPdfPath,
	splitSearchSnippet,
} from "../src/citations.ts";
import { readFastPdfMetadata, readSafeLocalPdf } from "../src/pdf-file.ts";

describe("pdf-viewer citations & matching", () => {
	it("round-trips #pdf-cite hrefs and canonicalizes unescaped spaces/colons", () => {
		const href = buildPdfCitationHref({ file: "paper.pdf", page: 4, quote: "CARE: 95 datasets" });
		const parsed = parsePdfCitationHref(href);
		assert.deepEqual(parsed, { file: "paper.pdf", page: 4, endPage: undefined, quote: "CARE: 95 datasets" });

		const raw = "See ([paper.pdf, p. 4](#pdf-cite?file=paper.pdf&page=4&quote=CARE: 95 datasets from 36 turbines)).";
		const out = preprocessPdfCitations(raw);
		assert.match(out, /\(#pdf-cite\?file=paper\.pdf&page=4&quote=CARE%3A\+95\+datasets\+from\+36\+turbines\)/);
	});

	it("rewrites multilingual shorthand citations while protecting code and math", () => {
		const md = "Details `(p. 1)` and $x (p. 2)$ stay plain, while (S. 13, „Kernidee“) and (p. 7) become links.";
		const out = preprocessPdfCitations(md, { defaultFile: "skript.pdf", enableBarePageCitations: true });
		assert.ok(out.includes("`(p. 1)`"));
		assert.ok(out.includes("$x (p. 2)$"));
		assert.match(out, /\[S\. 13\]\(#pdf-cite\?file=skript\.pdf&page=13&quote=Kernidee\)/);
		assert.match(out, /\[p\. 7\]\(#pdf-cite\?file=skript\.pdf&page=7\)/);
	});

	it("matches across PDF.js line-break boundaries, hyphen wraps, and paraphrased quotes", () => {
		const lines = [
			"Two consequences make the rule auditable, because both are",
			"visible to an operator. Between the two",
			"thresholds the model does not dispatch automatically; trans-",
			"former models were not used here.",
		];
		const lineBreakOffsets = new Set<number>();
		let rawText = "";
		for (const line of lines) {
			rawText += line;
			lineBreakOffsets.add(rawText.length);
		}

		const wrapped = findTextMatchOnPage(rawText, "the two auditable thresholds", { lineBreakOffsets });
		assert.ok(wrapped);
		assert.equal(rawText.slice(wrapped.matchIndex, wrapped.matchIndex + wrapped.matchLength), "the twothresholds");

		const dehyph = findTextMatchOnPage(rawText, "transformer models were not used", { lineBreakOffsets });
		assert.ok(dehyph);
		assert.equal(dehyph.strategy, "normalized");

		assert.equal(findTextMatchOnPage(rawText, "quantum chromodynamics lattice gauge", { lineBreakOffsets }), null);
	});

	it("collects and resolves PDFs from native session messages", () => {
		const pdfs = collectSessionPdfs([
			{ role: "user", content: [{ type: "text", text: "Read `/study/paper.pdf` please." }] },
			{ role: "assistant", content: [{ type: "toolCall", arguments: { path: "/study/appendix.pdf" } }] },
		]);
		assert.equal(pdfs.length, 2);
		assert.equal(resolveSessionPdfPath("paper.pdf", pdfs), "/study/paper.pdf");
		assert.equal(resolveSessionPdfPath("appendix", pdfs), "/study/appendix.pdf");
	});
	it("splits pre-sliced search snippets by term rather than full-page matchIndex", () => {
		const parts = splitSearchSnippet("…acceptance Test for wind turbine condition monitoring…", "test");
		assert.deepEqual(parts, {
			before: "…acceptance ",
			match: "Test",
			after: " for wind turbine condition monitoring…",
		});
		assert.equal(splitSearchSnippet("no match here", "xyz"), null);
		assert.equal(splitSearchSnippet("some text", "   "), null);
	});

	it("matches direct quotes containing ellipses and extracts citations from send_to_user, toolCall, and sideChats", () => {
		const pageText =
			"The encoder is composed of a stack of N = 6 identical layers. Each layer has two sub-layers. " +
			"The first is a multi-head self-attention mechanism, and the second is a simple position-wise fully connected feed-forward network.";
		const ellipsisMatch = findTextMatchOnPage(
			pageText,
			"The encoder is composed ... multi-head self-attention mechanism, and the second is a simple position-wise",
		);
		assert.ok(ellipsisMatch);

		const citations = extractSessionCitations({
			messages: [
				{ role: "user", content: [{ type: "text", text: "Explain `/papers/attention.pdf`." }] },
				{
					id: "msg_1",
					role: "assistant",
					content: [
						{
							type: "toolCall",
							name: "send_to_user",
							arguments: {
								message:
									'As the paper notes: "The encoder is composed of a stack" [attention.pdf, p. 3](#pdf-cite?file=attention.pdf&page=3&quote=The+encoder+is+composed+of+a+stack).',
							},
						},
						{
							type: "toolCall",
							name: "short_answer",
							arguments: {
								prompt: "Why six layers? See [p. 3](#pdf-cite?page=3&quote=stack+of+N+%3D+6+identical+layers)",
							},
						},
					],
				},
			],
			sideChats: [
				{
					id: "side_1",
					messages: [
						{
							id: "sm_1",
							role: "assistant",
							text: "See [attention.pdf, p. 4](#pdf-cite?file=attention.pdf&page=4&quote=multi-head+self-attention+mechanism).",
						},
					],
				},
			],
		});

		assert.equal(citations.length, 3);
		assert.equal(citations[0]!.quote, "The encoder is composed of a stack");
		assert.equal(citations[1]!.file, "attention.pdf");
		assert.equal(citations[1]!.quote, "stack of N = 6 identical layers");
		assert.equal(citations[2]!.page, 4);
		assert.equal(citations[2]!.quote, "multi-head self-attention mechanism");
	});

	it("merges per-word PDF.js rects on the same visual line into continuous bars and matches paraphrased context", () => {
		// 4 separate justified word boxes on line 1 + 2 boxes on line 2 + 1 box in a second column
		const merged = mergeLineHighlightRects([
			{ pageNumber: 12, left: 70, top: 584, width: 28, height: 11 },
			{ pageNumber: 12, left: 103, top: 584, width: 34, height: 11 },
			{ pageNumber: 12, left: 144, top: 584.2, width: 52, height: 11 },
			{ pageNumber: 12, left: 202, top: 584, width: 24, height: 11 },
			// Next line
			{ pageNumber: 12, left: 70, top: 600, width: 45, height: 11 },
			{ pageNumber: 12, left: 121, top: 600, width: 50, height: 11 },
			// Far-right second column on line 1 (gap > 2.2 * height)
			{ pageNumber: 12, left: 320, top: 584, width: 40, height: 11 },
		]);
		assert.equal(merged.length, 3);
		// Line 1 merged continuously from left=70 to right=226 (width=156)
		assert.equal(merged[0]!.left, 70);
		assert.equal(merged[0]!.width, 156);
		// Far-right column stayed separate
		assert.equal(merged[1]!.left, 320);
		// Line 2 merged continuously from left=70 to right=171 (width=101)
		assert.equal(merged[2]!.left, 70);
		assert.equal(merged[2]!.width, 101);

		const pageText =
			"Jedes Unternehmen hat eine Vision. Eine Vision beschreibt den künftigen Zustand des Unternehmens, zunächst ohne Rücksicht darauf. " +
			"Die Mission hingegen beschreibt den operativen Weg in Richtung der Unternehmensvision.";
		const ctxMatch = findBestContextPassageOnPage(
			pageText,
			"Laut Skript geht es bei der Mission um den operativen Weg zur Unternehmensvision",
		);
		assert.ok(ctxMatch);
		const matchedSlice = pageText.slice(ctxMatch.matchIndex, ctxMatch.matchIndex + ctxMatch.matchLength);
		assert.ok(matchedSlice.includes("operativen Weg"));
		assert.equal(findBestContextPassageOnPage(pageText, "Quantenmechanik und Supraleitung im Labor"), null);
	});

	it("expands short quotes to full sentence bounds across glued PDF line breaks and disambiguates repeated quotes with IDF", () => {
		const lines = [
			"3.1 Vision",
			"Eine Vision beschreibt den künftigen Zustand des Unternehmens, z. B. ohne Rücksicht auf Hindernisse.",
			"Geschäftsziele konkretisieren die Vision mit einem Wert von 0.696 im Modell.",
		];
		const lineBreakOffsets = new Set<number>();
		let rawText = "";
		for (const line of lines) {
			rawText += line;
			lineBreakOffsets.add(rawText.length);
		}
		const shortHit = findTextMatchOnPage(rawText, "den künftigen Zustand des Unternehmens", { lineBreakOffsets });
		assert.ok(shortHit);
		const expanded = expandMatchToSentenceBounds(rawText, shortHit, lineBreakOffsets);
		assert.equal(
			rawText.slice(expanded.matchIndex, expanded.matchIndex + expanded.matchLength),
			"Eine Vision beschreibt den künftigen Zustand des Unternehmens, z. B. ohne Rücksicht auf Hindernisse.",
		);

		// Multi-occurrence disambiguation: pick the body paragraph matching contextHint over the heading
		const dupPage =
			"Vision und Mission\n\n" +
			"Im ersten Absatz geht es um allgemeine Prozesssteuerung im Unternehmen.\n\n" +
			"Vision und Mission bilden gemeinsam die Brücke zur langfristigen Strategie und den messbaren OKR-Zielen.";
		const chosen = findTextMatchOnPage(dupPage, "Vision und Mission", {
			contextHint: "Sie bilden gemeinsam die Brücke zur Strategie und OKR-Zielen",
		});
		assert.ok(chosen);
		assert.ok(chosen.matchIndex > 50, "Expected body occurrence instead of heading");

		// Page-level IDF weighting: repeated generic words ("Prozess", "Modell", "Unternehmen") should not hijack a match
		const idfPage =
			"Das Prozess Modell im Unternehmen steuert jeden Prozess im Modell des Unternehmens. " +
			"Im Gegensatz dazu trennt das Business Motivation Model strikt zwischen End (Zweck) und Means (Mitteln) für die Governance.";
		const idfHit = findBestContextPassageOnPage(
			idfPage,
			"Das Modell unterscheidet zwischen Governance, End und Means",
		);
		assert.ok(idfHit);
		const idfSlice = idfPage.slice(idfHit.matchIndex, idfHit.matchIndex + idfHit.matchLength);
		assert.ok(idfSlice.includes("Governance") && idfSlice.includes("Means"));
	});
});

describe("pdf-viewer safe local PDF reader", () => {
	it("reads valid PDFs and rejects non-PDFs and sensitive paths", async () => {
		const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "lhpv-test-"));
		try {
			const validPdf = path.join(tmp, "sample.pdf");
			await fs.writeFile(validPdf, Buffer.from("%PDF-1.4\n%%EOF\n"));
			const fakePdf = path.join(tmp, "fake.pdf");
			await fs.writeFile(fakePdf, "not a pdf");
			const txt = path.join(tmp, "notes.txt");
			await fs.writeFile(txt, "%PDF-1.4");

			const ok = await readSafeLocalPdf(validPdf);
			assert.equal(ok.ok, true);
			if (ok.ok) assert.equal(ok.fileName, "sample.pdf");

			const metaPdf = path.join(tmp, "paper.pdf");
			await fs.writeFile(
				metaPdf,
				Buffer.from(
					"%PDF-1.7\n1 0 obj\n<< /Title (Abnahmetest f\\374r die Zustands\\374berwachung) /Author (Lukas Fischer & Kreiter) /CreationDate (D:20260401120000Z) >>\nendobj\n%%EOF\n",
					"latin1",
				),
			);
			const fastMeta = await readFastPdfMetadata(metaPdf);
			assert.ok(fastMeta);
			assert.equal(fastMeta.title, "Abnahmetest für die Zustandsüberwachung");
			assert.equal(fastMeta.author, "Fischer");
			assert.equal(fastMeta.year, "2026");

			assert.equal((await readSafeLocalPdf(fakePdf)).ok, false);
			assert.equal((await readSafeLocalPdf(txt)).ok, false);
			assert.equal((await readSafeLocalPdf(path.join(os.homedir(), ".ssh", "id_rsa.pdf"))).ok, false);
		} finally {
			await fs.rm(tmp, { recursive: true, force: true });
		}
	});
});
