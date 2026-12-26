/**
 * Disk cache tests for PDF triage info and per-page Markdown
 * (`src/agent/subagents/pdf-cache.ts` + `openPdfReadSession` integration).
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { PATHS } from "../config.ts";
import {
	computePdfCacheKey,
	DEFAULT_PDF_CACHE_MAX_ENTRIES,
	DEFAULT_PDF_CACHE_MAX_ENTRY_BYTES,
	DEFAULT_PDF_CACHE_MAX_TOTAL_BYTES,
	defaultPdfCacheDir,
	getActivePdfCacheLockCount,
	mergePdfCacheEntry,
	parseCachedPdfEntry,
	PDF_CACHE_VERSION,
	readPdfCacheEntry,
	writeCacheFileAtomic,
} from "../src/agent/subagents/pdf-cache.ts";
import {
	openPdfReadSession,
	pdfExtract,
	pdfInfo,
	pdfSearch,
	type PdfInfo,
	type PdfTaskLoader,
} from "../src/agent/subagents/pdf-ops.ts";
import { tinyPdf } from "./helpers/tiny-pdf.ts";

const FIXTURE = path.join(import.meta.dirname, "fixtures", "sample-3page.pdf");
const GARBAGE = path.join(import.meta.dirname, "fixtures", "not-a-pdf.txt");

function makeTempDir(prefix: string): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function spyLoadTask(): Promise<{
	loadTask: PdfTaskLoader;
	getOpens: () => number;
	getDestroys: () => number;
	getPageCalls: () => number[];
}> {
	const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
	let opens = 0;
	let destroys = 0;
	const pageCalls: number[] = [];
	const loadTask: PdfTaskLoader = (data) => {
		opens++;
		const real = pdfjs.getDocument({ data, verbosity: 0 });
		return {
			promise: real.promise.then((doc) => {
				const origGetPage = doc.getPage.bind(doc);
				doc.getPage = ((n: number) => {
					pageCalls.push(n);
					return origGetPage(n);
				}) as typeof doc.getPage;
				return doc;
			}),
			destroy: async () => {
				destroys++;
				await real.destroy();
			},
		};
	};
	return {
		loadTask,
		getOpens: () => opens,
		getDestroys: () => destroys,
		getPageCalls: () => pageCalls,
	};
}

function makeSampleInfo(filePath: string, pageCount = 2): PdfInfo {
	return {
		path: filePath,
		page_count: pageCount,
		mean_text_length: 120,
		pages: Array.from({ length: pageCount }, (_, idx) => ({
			page: idx + 1,
			text_length: 120,
			image_count: 0,
			math_density: 0,
		})),
	};
}

function createDirSymlink(targetDir: string, linkPath: string): void {
	fs.symlinkSync(targetDir, linkPath, process.platform === "win32" ? "junction" : "dir");
}

/** Create an OS symlink at `linkPath`. Uses a file symlink when permitted,
 *  falling back to a directory junction on unprivileged Windows so `lstat().isSymbolicLink()`
 *  is genuinely true on every platform without mocks. */
function createSymlinkAtCachePath(scratchDir: string, linkPath: string): { kind: "file" | "junction"; targetPath: string } {
	const targetFile = path.join(scratchDir, "symlink-target.json");
	fs.writeFileSync(targetFile, JSON.stringify({ sentinel: true }), "utf8");
	try {
		fs.symlinkSync(targetFile, linkPath, "file");
		return { kind: "file", targetPath: targetFile };
	} catch (error) {
		if (process.platform === "win32" && (error as NodeJS.ErrnoException).code === "EPERM") {
			const targetDir = path.join(scratchDir, "symlink-target-dir");
			fs.mkdirSync(targetDir, { recursive: true });
			fs.symlinkSync(targetDir, linkPath, "junction");
			return { kind: "junction", targetPath: targetDir };
		}
		throw error;
	}
}

describe("pdf-cache — schema, key, atomic write, and defaults", () => {
	it("exposes PATHS.pdfCache and resolves env overrides (LH_PDF_CACHE_DIR > LH_DATA_DIR > PATHS.pdfCache)", () => {
		assert.equal(PATHS.pdfCache, path.join(PATHS.data, "cache", "pdf"));
		assert.equal(DEFAULT_PDF_CACHE_MAX_ENTRIES, 64);
		assert.equal(DEFAULT_PDF_CACHE_MAX_TOTAL_BYTES, 100 * 1024 * 1024);
		assert.equal(DEFAULT_PDF_CACHE_MAX_ENTRY_BYTES, 20 * 1024 * 1024);

		const prevCache = process.env.LH_PDF_CACHE_DIR;
		const prevData = process.env.LH_DATA_DIR;
		try {
			delete process.env.LH_PDF_CACHE_DIR;
			delete process.env.LH_DATA_DIR;
			assert.equal(defaultPdfCacheDir(), PATHS.pdfCache);

			const fakeData = path.join(os.tmpdir(), "lh-data-env-probe");
			process.env.LH_DATA_DIR = fakeData;
			assert.equal(defaultPdfCacheDir(), path.join(path.resolve(fakeData), "cache", "pdf"));

			const fakeCache = path.join(os.tmpdir(), "lh-cache-env-probe");
			process.env.LH_PDF_CACHE_DIR = fakeCache;
			assert.equal(defaultPdfCacheDir(), path.resolve(fakeCache));
		} finally {
			if (prevCache === undefined) delete process.env.LH_PDF_CACHE_DIR;
			else process.env.LH_PDF_CACHE_DIR = prevCache;
			if (prevData === undefined) delete process.env.LH_DATA_DIR;
			else process.env.LH_DATA_DIR = prevData;
		}
	});

	it("parseCachedPdfEntry validates strict schema and rejects malformed or wrong-version records", () => {
		const validInfo = makeSampleInfo("/tmp/sample.pdf", 2);
		const parsed = parseCachedPdfEntry({
			version: PDF_CACHE_VERSION,
			info: validInfo,
			pages: { "1": "Page one", "2": "Page two" },
		});
		assert.ok(parsed);
		assert.equal(parsed.version, PDF_CACHE_VERSION);
		assert.deepEqual(parsed.info, validInfo);
		assert.deepEqual(parsed.pages, { "1": "Page one", "2": "Page two" });

		// Pages-only record is valid
		const pagesOnly = parseCachedPdfEntry({ version: PDF_CACHE_VERSION, pages: { "1": "Only text" } });
		assert.ok(pagesOnly);
		assert.equal(pagesOnly.info, undefined);
		assert.equal(pagesOnly.pages["1"], "Only text");

		const badInputs: unknown[] = [
			null,
			[],
			"string",
			{ version: PDF_CACHE_VERSION + 1, pages: {} },
			{ version: "1", pages: {} },
			{ version: PDF_CACHE_VERSION, pages: null },
			{ version: PDF_CACHE_VERSION, pages: [] },
			{ version: PDF_CACHE_VERSION, pages: { "0": "zero-indexed" } },
			{ version: PDF_CACHE_VERSION, pages: { "01": "leading-zero" } },
			{ version: PDF_CACHE_VERSION, pages: { "1": 123 } },
			{ version: PDF_CACHE_VERSION, info: null, pages: {} },
			{ version: PDF_CACHE_VERSION, info: { ...validInfo, page_count: 0, pages: [] }, pages: {} },
			{ version: PDF_CACHE_VERSION, info: { ...validInfo, page_count: 3 }, pages: {} },
			{ version: PDF_CACHE_VERSION, info: validInfo, pages: { "3": "out-of-range page" } },
			{
				version: PDF_CACHE_VERSION,
				info: {
					...validInfo,
					pages: [
						{ ...validInfo.pages[0]!, text_length: -1 },
						validInfo.pages[1]!,
					],
				},
				pages: {},
			},
			{
				version: PDF_CACHE_VERSION,
				info: {
					...validInfo,
					pages: [
						{ ...validInfo.pages[0]!, math_density: 1.5 },
						validInfo.pages[1]!,
					],
				},
				pages: {},
			},
			{
				version: PDF_CACHE_VERSION,
				info: {
					...validInfo,
					pages: [
						{ ...validInfo.pages[0]!, image_count: -1 },
						validInfo.pages[1]!,
					],
				},
				pages: {},
			},
		];
		for (const bad of badInputs) {
			assert.equal(parseCachedPdfEntry(bad), null, `expected rejection for ${JSON.stringify(bad)}`);
		}
	});

	it("writeCacheFileAtomic retries transient sharing violations and never falls back to in-place overwrite", async () => {
		const dir = makeTempDir("lh-pdf-atomic-");
		try {
			const target = path.join(dir, "0123456789abcdef0123456789abcdef.json");
			fs.writeFileSync(target, '{"original":true}', "utf8");

			// Transient EBUSY + EPERM -> succeeds on 3rd attempt
			let attempts = 0;
			await writeCacheFileAtomic(target, '{"updated":1}', {
				retryTimeoutMs: 250,
				rename: async (oldPath, newPath) => {
					attempts++;
					if (attempts === 1) {
						const err = new Error("busy") as NodeJS.ErrnoException;
						err.code = "EBUSY";
						throw err;
					}
					if (attempts === 2) {
						const err = new Error("perm") as NodeJS.ErrnoException;
						err.code = "EPERM";
						throw err;
					}
					await fsp.rename(oldPath, newPath);
				},
			});
			assert.equal(attempts, 3);
			assert.equal(fs.readFileSync(target, "utf8"), '{"updated":1}');
			assert.deepEqual(fs.readdirSync(dir), ["0123456789abcdef0123456789abcdef.json"]);

			// Persistent EACCES past retry window -> rejects, keeps previous bytes intact, removes temp
			let failAttempts = 0;
			await assert.rejects(
				() =>
					writeCacheFileAtomic(target, '{"corrupt_inplace_forbidden":true}', {
						retryTimeoutMs: 30,
						rename: async () => {
							failAttempts++;
							const err = new Error("access denied") as NodeJS.ErrnoException;
							err.code = "EACCES";
							throw err;
						},
					}),
				(err: unknown) => (err as NodeJS.ErrnoException).code === "EACCES",
			);
			assert.ok(failAttempts >= 2, `expected retries before failure, got ${failAttempts}`);
			assert.equal(fs.readFileSync(target, "utf8"), '{"updated":1}', "original bytes untouched — no in-place fallback");
			assert.deepEqual(fs.readdirSync(dir), ["0123456789abcdef0123456789abcdef.json"], "temp file cleaned up");
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("pdf-cache — openPdfReadSession integration, hit/miss, concurrency, LRU, and safety", () => {
	it("serves full cache hit with 0 opens / 0 getPage, fresh PdfInfo clone with caller path, and no-op close", async () => {
		const cacheDir = makeTempDir("lh-pdf-hit-");
		try {
			// Cold run populates info + all pages
			const spy1 = await spyLoadTask();
			const s1 = await openPdfReadSession(FIXTURE, { cacheDir, loadTask: spy1.loadTask });
			let coldInfo: PdfInfo;
			let coldExtract: string;
			try {
				coldInfo = await s1.info();
				coldExtract = await s1.extract("all");
			} finally {
				await s1.close();
			}
			assert.equal(spy1.getOpens(), 1);
			assert.equal(spy1.getDestroys(), 1);

			// Verify flat filename /^[0-9a-f]{32}\.json$/
			const files = fs.readdirSync(cacheDir);
			assert.equal(files.length, 1);
			assert.match(files[0]!, /^[0-9a-f]{32}\.json$/);

			// Warm hit: 0 opens, 0 getPage, 0 destroys
			const spy2 = await spyLoadTask();
			const s2 = await openPdfReadSession(FIXTURE, { cacheDir, loadTask: spy2.loadTask });
			try {
				assert.equal(s2.numPages, 3);
				assert.equal(spy2.getOpens(), 0, "hit must not open PDF");
				const info1 = await s2.info();
				const info2 = await s2.info();
				assert.strictEqual(info1, info2, "within-session info() preserves cached reference");
				assert.deepEqual(info1, coldInfo);
				assert.equal(await s2.extract("all"), coldExtract);
				const search = await s2.search("force", { literal: true });
				assert.equal(search.hits.length, 1);
				assert.equal(search.hits[0]!.page, 2);
				assert.equal(spy2.getOpens(), 0);
				assert.equal(spy2.getPageCalls().length, 0);

				// Mutate returned PdfInfo to prove later sessions get a fresh clone
				info1.pages[0]!.text_length = 999999;
			} finally {
				await s2.close();
			}
			assert.equal(spy2.getDestroys(), 0, "never-opened HIT session close() is a no-op");

			// Session 3 opened via relative path gets fresh clone with caller's filePath
			const relFixture = path.relative(process.cwd(), FIXTURE);
			const spy3 = await spyLoadTask();
			const s3 = await openPdfReadSession(relFixture, { cacheDir, loadTask: spy3.loadTask });
			try {
				const info3 = await s3.info();
				assert.equal(info3.path, relFixture);
				assert.equal(info3.pages[0]!.text_length, coldInfo.pages[0]!.text_length);
				assert.equal(spy3.getOpens(), 0);
			} finally {
				await s3.close();
			}
		} finally {
			fs.rmSync(cacheDir, { recursive: true, force: true });
		}
	});

	it("incrementally merges pages across sessions and lazily opens only for missing pages", async () => {
		const cacheDir = makeTempDir("lh-pdf-inc-");
		try {
			// Session 1: info + page 1
			const spy1 = await spyLoadTask();
			const s1 = await openPdfReadSession(FIXTURE, { cacheDir, loadTask: spy1.loadTask });
			try {
				await s1.info();
				const p1 = await s1.extract("1");
				assert.match(p1, /Calculus/);
			} finally {
				await s1.close();
			}
			assert.equal(spy1.getOpens(), 1);

			// Session 2: page 1 hits without opening; page 2 lazily opens and fetches only page 2
			const spy2 = await spyLoadTask();
			const s2 = await openPdfReadSession(FIXTURE, { cacheDir, loadTask: spy2.loadTask });
			try {
				assert.equal(spy2.getOpens(), 0);
				assert.match(await s2.extract("1"), /Calculus/);
				assert.equal(spy2.getOpens(), 0);
				assert.equal(spy2.getPageCalls().length, 0);

				assert.match(await s2.extract("2"), /force/i);
				assert.equal(spy2.getOpens(), 1, "lazy ensureDoc opened on missing page 2");
				assert.ok(spy2.getPageCalls().includes(2));
				assert.ok(!spy2.getPageCalls().includes(1), "cached page 1 not re-read");
				assert.ok(!spy2.getPageCalls().includes(3), "unrequested page 3 not read");
			} finally {
				await s2.close();
			}
			assert.equal(spy2.getDestroys(), 1);

			// Session 3: pages 1-2 hit without open; search lazily converts only page 3
			const spy3 = await spyLoadTask();
			const s3 = await openPdfReadSession(FIXTURE, { cacheDir, loadTask: spy3.loadTask });
			try {
				assert.match(await s3.extract("1-2"), /Calculus/);
				assert.equal(spy3.getOpens(), 0);

				const search = await s3.search("Chemistry", { literal: true });
				assert.equal(search.hits.length, 1);
				assert.equal(search.hits[0]!.page, 3);
				assert.equal(spy3.getOpens(), 1);
				assert.ok(spy3.getPageCalls().includes(3));
				assert.ok(!spy3.getPageCalls().includes(1));
				assert.ok(!spy3.getPageCalls().includes(2));
			} finally {
				await s3.close();
			}
			assert.equal(spy3.getDestroys(), 1);

			// Session 4: full search now hits 100% from cache
			const spy4 = await spyLoadTask();
			const s4 = await openPdfReadSession(FIXTURE, { cacheDir, loadTask: spy4.loadTask });
			try {
				const search = await s4.search("Chemistry", { literal: true });
				assert.equal(search.hits.length, 1);
				assert.equal(spy4.getOpens(), 0);
				assert.equal(spy4.getPageCalls().length, 0);
			} finally {
				await s4.close();
			}
		} finally {
			fs.rmSync(cacheDir, { recursive: true, force: true });
		}
	});

	it("batches ensurePages([1,2,3]) into a single disk write per operation (not O(N^2))", async () => {
		const cacheDir = makeTempDir("lh-pdf-batch-");
		const origRename = fsp.rename;
		let renameCount = 0;
		fsp.rename = (async (...args: Parameters<typeof origRename>) => {
			renameCount++;
			return origRename(...args);
		}) as typeof fsp.rename;
		try {
			const s = await openPdfReadSession(FIXTURE, { cacheDir });
			try {
				renameCount = 0;
				await s.info();
				assert.equal(renameCount, 1, "info() persists exactly once");

				renameCount = 0;
				await s.extract("1-3");
				assert.equal(renameCount, 1, "extract('1-3') persists all 3 pages in 1 batch write");

				renameCount = 0;
				await s.extract("1-3");
				assert.equal(renameCount, 0, "cached extract performs 0 disk writes");
			} finally {
				await s.close();
			}
		} finally {
			fsp.rename = origRename;
			fs.rmSync(cacheDir, { recursive: true, force: true });
		}
	});

	it("serializes concurrent writers without lost updates and cleans up per-key locks", async () => {
		const cacheDir = makeTempDir("lh-pdf-concurrent-");
		try {
			const [resA, resB] = await Promise.all([
				(async () => {
					const s = await openPdfReadSession(FIXTURE, { cacheDir });
					try {
						const info = await s.info();
						const p1 = await s.extract("1");
						return { info, p1 };
					} finally {
						await s.close();
					}
				})(),
				(async () => {
					const s = await openPdfReadSession(FIXTURE, { cacheDir });
					try {
						const p2 = await s.extract("2");
						const p3 = await s.extract("3");
						return { p2, p3 };
					} finally {
						await s.close();
					}
				})(),
			]);
			assert.equal(resA.info.page_count, 3);
			assert.match(resA.p1, /Calculus/);
			assert.match(resB.p2, /force/i);
			assert.match(resB.p3, /Chemistry/);

			const key = await computePdfCacheKey(FIXTURE);
			assert.ok(key);
			const entry = await readPdfCacheEntry(cacheDir, key);
			assert.ok(entry?.info, "info preserved across concurrent writers");
			assert.ok(entry?.pages["1"], "page 1 preserved");
			assert.ok(entry?.pages["2"], "page 2 preserved");
			assert.ok(entry?.pages["3"], "page 3 preserved");

			// Direct concurrent merges on the same key also preserve every patch
			const synthKey = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
			const results = await Promise.all([
				mergePdfCacheEntry(cacheDir, synthKey, { info: makeSampleInfo("/tmp/s.pdf", 4) }),
				mergePdfCacheEntry(cacheDir, synthKey, { pages: { "1": "one" } }),
				mergePdfCacheEntry(cacheDir, synthKey, { pages: { "2": "two" } }),
				mergePdfCacheEntry(cacheDir, synthKey, { pages: { "3": "three" } }),
				mergePdfCacheEntry(cacheDir, synthKey, { pages: { "4": "four" } }),
			]);
			assert.ok(results.every(Boolean));
			const merged = await readPdfCacheEntry(cacheDir, synthKey);
			assert.ok(merged?.info);
			assert.deepEqual(merged?.pages, { "1": "one", "2": "two", "3": "three", "4": "four" });
			assert.equal(getActivePdfCacheLockCount(), 0, "W3: lock map must clean up to 0 after completion");
		} finally {
			fs.rmSync(cacheDir, { recursive: true, force: true });
		}
	});

	it("invalidates cache when mtime or file size changes", async () => {
		const scratch = makeTempDir("lh-pdf-inval-");
		const cacheDir = path.join(scratch, "cache");
		const pdfPath = path.join(scratch, "doc.pdf");
		fs.writeFileSync(pdfPath, tinyPdf([{ runs: [{ text: "Alpha version one", x: 72, y: 700 }] }]));
		try {
			// Populate cache
			const spy1 = await spyLoadTask();
			const info1 = await pdfInfo(pdfPath, { cacheDir, loadTask: spy1.loadTask });
			assert.equal(spy1.getOpens(), 1);
			assert.equal(info1.page_count, 1);

			// Confirm hit before modification
			const spyHit = await spyLoadTask();
			await pdfInfo(pdfPath, { cacheDir, loadTask: spyHit.loadTask });
			assert.equal(spyHit.getOpens(), 0);

			// Bump mtime without changing bytes -> MISS
			const origStat = fs.statSync(pdfPath);
			const bumpedMtime = new Date(origStat.mtimeMs + 5_000);
			fs.utimesSync(pdfPath, bumpedMtime, bumpedMtime);
			const spyMtime = await spyLoadTask();
			await pdfInfo(pdfPath, { cacheDir, loadTask: spyMtime.loadTask });
			assert.equal(spyMtime.getOpens(), 1, "modified mtime invalidates cache");

			// Change file size (even restoring bumped mtime) -> MISS and new text returned
			fs.writeFileSync(pdfPath, tinyPdf([
				{ runs: [{ text: "Beta expanded content with extra words", x: 72, y: 700 }] },
				{ runs: [{ text: "Second page added", x: 72, y: 700 }] },
			]));
			fs.utimesSync(pdfPath, bumpedMtime, bumpedMtime);
			const spySize = await spyLoadTask();
			const info2 = await pdfInfo(pdfPath, { cacheDir, loadTask: spySize.loadTask });
			assert.equal(spySize.getOpens(), 1, "modified size invalidates cache");
			assert.equal(info2.page_count, 2);
		} finally {
			fs.rmSync(scratch, { recursive: true, force: true });
		}
	});

	it("self-heals truncated JSON and wrong version via unlink + live fallback, while refusing to follow or delete symlinks", async () => {
		const scratch = makeTempDir("lh-pdf-heal-");
		const cacheDir = path.join(scratch, "cache");
		fs.mkdirSync(cacheDir, { recursive: true });
		try {
			const key = await computePdfCacheKey(FIXTURE);
			assert.ok(key);
			const cacheFile = path.join(cacheDir, `${key}.json`);

			// 1. Truncated JSON -> readPdfCacheEntry unlinks it and returns null
			fs.writeFileSync(cacheFile, '{"version": 1, "pages": {', "utf8");
			assert.equal(await readPdfCacheEntry(cacheDir, key), null);
			assert.equal(fs.existsSync(cacheFile), false, "truncated cache file unlinked");

			// 2. Wrong version -> openPdfReadSession falls back to live pdfjs and heals cache
			fs.writeFileSync(cacheFile, JSON.stringify({ version: 999, pages: {} }), "utf8");
			const spyBadVer = await spyLoadTask();
			const info = await pdfInfo(FIXTURE, { cacheDir, loadTask: spyBadVer.loadTask });
			assert.equal(spyBadVer.getOpens(), 1);
			assert.equal(info.page_count, 3);
			const healed = await readPdfCacheEntry(cacheDir, key);
			assert.equal(healed?.version, PDF_CACHE_VERSION);
			assert.equal(healed?.info?.page_count, 3);

			// 3. Symlinked cacheDir -> refused on read & write; real dir untouched; live fallback works
			const realTargetDir = path.join(scratch, "real-dir");
			fs.mkdirSync(realTargetDir, { recursive: true });
			const symlinkCacheDir = path.join(scratch, "symlink-cache-dir");
			createDirSymlink(realTargetDir, symlinkCacheDir);

			assert.equal(await readPdfCacheEntry(symlinkCacheDir, key), null);
			assert.equal(await mergePdfCacheEntry(symlinkCacheDir, key, { info }), false);
			// Trailing slash must also be normalized before lstat (POSIX trailing-slash lstat safety)
			assert.equal(await readPdfCacheEntry(`${symlinkCacheDir}${path.sep}`, key), null);
			assert.equal(await mergePdfCacheEntry(`${symlinkCacheDir}${path.sep}`, key, { info }), false);
			assert.deepEqual(fs.readdirSync(realTargetDir), [], "nothing written through symlinked cacheDir");
			assert.ok(fs.lstatSync(symlinkCacheDir).isSymbolicLink(), "symlinked cacheDir not deleted");

			const spySymDir = await spyLoadTask();
			const liveInfo = await pdfInfo(FIXTURE, { cacheDir: symlinkCacheDir, loadTask: spySymDir.loadTask });
			assert.equal(spySymDir.getOpens(), 1);
			assert.equal(liveInfo.page_count, 3);
			assert.deepEqual(fs.readdirSync(realTargetDir), []);

			// 4. Symlink at cache entry path -> never followed, never deleted, live fallback succeeds
			const fileSymCacheDir = path.join(scratch, "file-sym-cache");
			fs.mkdirSync(fileSymCacheDir, { recursive: true });
			const symCacheFile = path.join(fileSymCacheDir, `${key}.json`);
			const symInfo = createSymlinkAtCachePath(scratch, symCacheFile);

			assert.equal(await readPdfCacheEntry(fileSymCacheDir, key), null);
			assert.ok(fs.lstatSync(symCacheFile).isSymbolicLink(), "cache entry symlink must NOT be unlinked on read");
			assert.equal(await mergePdfCacheEntry(fileSymCacheDir, key, { info }), false);
			assert.ok(fs.lstatSync(symCacheFile).isSymbolicLink(), "cache entry symlink must NOT be overwritten on write");
			if (symInfo.kind === "file") {
				assert.equal(fs.readFileSync(symInfo.targetPath, "utf8"), JSON.stringify({ sentinel: true }));
			}

			const spySymFile = await spyLoadTask();
			const liveFromSymFile = await pdfInfo(FIXTURE, { cacheDir: fileSymCacheDir, loadTask: spySymFile.loadTask });
			assert.equal(spySymFile.getOpens(), 1);
			assert.equal(liveFromSymFile.page_count, 3);
			assert.ok(fs.lstatSync(symCacheFile).isSymbolicLink(), "cache entry symlink still untouched after live fallback");
		} finally {
			fs.rmSync(scratch, { recursive: true, force: true });
		}
	});

	it("enforces maxEntryBytes using UTF-8 Buffer.byteLength (not JS string length)", async () => {
		const cacheDir = makeTempDir("lh-pdf-utf8-");
		try {
			const key = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
			// U+2211 (N-ARY SUMMATION) is 1 UTF-16 code unit but 3 UTF-8 bytes
			const mathText = "\u2211".repeat(200);
			const payloadJson = JSON.stringify({ version: PDF_CACHE_VERSION, pages: { "1": mathText } });
			const cap = 450;
			assert.ok(payloadJson.length < cap, `sanity: JS length (${payloadJson.length}) < cap (${cap})`);
			assert.ok(Buffer.byteLength(payloadJson, "utf8") > cap, `sanity: UTF-8 bytes (${Buffer.byteLength(payloadJson, "utf8")}) > cap (${cap})`);

			const written = await mergePdfCacheEntry(cacheDir, key, { pages: { "1": mathText } }, { maxEntryBytes: cap });
			assert.equal(written, false, "entry exceeding UTF-8 byte cap must be skipped");
			assert.deepEqual(fs.readdirSync(cacheDir), [], "no cache file written when over maxEntryBytes");

			// Session still succeeds non-fatally when entry cap is tiny
			const spy = await spyLoadTask();
			const info = await pdfInfo(FIXTURE, { cacheDir, loadTask: spy.loadTask, cacheLimits: { maxEntryBytes: 32 } });
			assert.equal(info.page_count, 3);
			assert.deepEqual(fs.readdirSync(cacheDir), []);
		} finally {
			fs.rmSync(cacheDir, { recursive: true, force: true });
		}
	});

	it("evicts LRU entries by mtimeMs (count and total bytes) while leaving non-cache and temp files untouched", async () => {
		const cacheDir = makeTempDir("lh-pdf-lru-");
		try {
			// Place non-cache and temp files that MUST remain untouched
			const keepTxt = path.join(cacheDir, "keep-me.txt");
			const otherJson = path.join(cacheDir, "not-a-hash.json");
			const tempFile = path.join(cacheDir, "11111111111111111111111111111111.json.tmp-leftover");
			fs.writeFileSync(keepTxt, "untouched", "utf8");
			fs.writeFileSync(otherJson, '{"other":true}', "utf8");
			fs.writeFileSync(tempFile, "partial", "utf8");

			const keyA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
			const keyB = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
			const keyC = "cccccccccccccccccccccccccccccccc";
			const keyD = "dddddddddddddddddddddddddddddddd";

			await mergePdfCacheEntry(cacheDir, keyA, { pages: { "1": "A".repeat(120) } }, { maxEntries: 10 });
			await mergePdfCacheEntry(cacheDir, keyB, { pages: { "1": "B".repeat(120) } }, { maxEntries: 10 });

			// Set deterministic older mtimes: A oldest, B slightly newer
			const tA = new Date(Date.now() - 60_000);
			const tB = new Date(Date.now() - 30_000);
			fs.utimesSync(path.join(cacheDir, `${keyA}.json`), tA, tA);
			fs.utimesSync(path.join(cacheDir, `${keyB}.json`), tB, tB);

			// Read A -> cache hit touches A's mtimeMs so B becomes the least-recently-used entry
			const hitA = await readPdfCacheEntry(cacheDir, keyA);
			assert.ok(hitA);
			assert.ok(
				fs.statSync(path.join(cacheDir, `${keyA}.json`)).mtimeMs > fs.statSync(path.join(cacheDir, `${keyB}.json`)).mtimeMs,
				"cache hit updates mtimeMs",
			);

			// Write C with maxEntries = 2 -> B (LRU) evicted, A & C survive
			await mergePdfCacheEntry(cacheDir, keyC, { pages: { "1": "C".repeat(120) } }, { maxEntries: 2 });
			assert.equal(fs.existsSync(path.join(cacheDir, `${keyB}.json`)), false, "LRU entry B evicted");
			assert.equal(fs.existsSync(path.join(cacheDir, `${keyA}.json`)), true, "recently-hit entry A kept");
			assert.equal(fs.existsSync(path.join(cacheDir, `${keyC}.json`)), true, "new entry C kept");

			// Now test maxTotalBytes eviction
			const sizeA = fs.statSync(path.join(cacheDir, `${keyA}.json`)).size;
			const sizeC = fs.statSync(path.join(cacheDir, `${keyC}.json`)).size;
			const tOlder = new Date(Date.now() - 20_000);
			const tMid = new Date(Date.now() - 10_000);
			fs.utimesSync(path.join(cacheDir, `${keyA}.json`), tOlder, tOlder);
			fs.utimesSync(path.join(cacheDir, `${keyC}.json`), tMid, tMid);

			// Cap total bytes so only C + D (or just D) can fit, forcing A out
			await mergePdfCacheEntry(
				cacheDir,
				keyD,
				{ pages: { "1": "D".repeat(120) } },
				{ maxEntries: 10, maxTotalBytes: sizeC + sizeA + 20 },
			);
			assert.equal(fs.existsSync(path.join(cacheDir, `${keyA}.json`)), false, "oldest entry A evicted by maxTotalBytes");
			assert.equal(fs.existsSync(path.join(cacheDir, `${keyD}.json`)), true, "newly written entry D kept");

			// Non-cache and temp files are completely untouched
			assert.equal(fs.readFileSync(keepTxt, "utf8"), "untouched");
			assert.equal(fs.readFileSync(otherJson, "utf8"), '{"other":true}');
			assert.equal(fs.readFileSync(tempFile, "utf8"), "partial");
		} finally {
			fs.rmSync(cacheDir, { recursive: true, force: true });
		}
	});

	it("does not write cache on AbortSignal abort, auto-disables disk cache for injected loadTask without cacheDir, and keeps eager corrupt-PDF rejection", async () => {
		const cacheDir = makeTempDir("lh-pdf-abort-");
		const prevEnv = process.env.LH_PDF_CACHE_DIR;
		try {
			// 1. Pre-aborted signal -> rejects, 0 cache writes
			const preAborted = new AbortController();
			preAborted.abort(new DOMException("cancelled", "AbortError"));
			await assert.rejects(() => openPdfReadSession(FIXTURE, { cacheDir, signal: preAborted.signal }), { name: "AbortError" });
			assert.deepEqual(fs.readdirSync(cacheDir), []);

			// 2. Abort mid-extract -> rejects, 0 cache writes
			const midController = new AbortController();
			const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
			const abortingLoader: PdfTaskLoader = (data) => {
				const real = pdfjs.getDocument({ data, verbosity: 0 });
				return {
					promise: real.promise.then((doc) => {
						const origGetPage = doc.getPage.bind(doc);
						doc.getPage = ((n: number) => {
							if (n === 2) midController.abort(new DOMException("mid-extract abort", "AbortError"));
							return origGetPage(n);
						}) as typeof doc.getPage;
						return doc;
					}),
					destroy: () => real.destroy(),
				};
			};
			const sAbort = await openPdfReadSession(FIXTURE, { cacheDir, signal: midController.signal, loadTask: abortingLoader });
			try {
				await assert.rejects(() => sAbort.extract("1-3"), { name: "AbortError" });
			} finally {
				await sAbort.close();
			}
			assert.deepEqual(fs.readdirSync(cacheDir), [], "aborted operation must not persist cache");

			// 3. loadTask without explicit cacheDir auto-disables disk cache even when LH_PDF_CACHE_DIR is set
			process.env.LH_PDF_CACHE_DIR = cacheDir;
			const spyA = await spyLoadTask();
			await pdfInfo(FIXTURE, { loadTask: spyA.loadTask });
			assert.equal(spyA.getOpens(), 1);
			assert.deepEqual(fs.readdirSync(cacheDir), [], "loadTask auto-disables disk cache when cacheDir is omitted");

			// 4. cacheDir: null explicitly disables disk cache even when LH_PDF_CACHE_DIR is set
			await pdfExtract(FIXTURE, "1", { cacheDir: null });
			assert.deepEqual(fs.readdirSync(cacheDir), [], "cacheDir: null disables disk cache");

			// 5. Corrupt PDF on cache miss still rejects eagerly in openPdfReadSession
			await assert.rejects(() => openPdfReadSession(GARBAGE, { cacheDir }));
			assert.deepEqual(fs.readdirSync(cacheDir), []);

			// 6. Default env-based caching works when LH_PDF_CACHE_DIR is explicitly set and loadTask is not injected
			const searchRes = await pdfSearch(FIXTURE, "force", { literal: true });
			assert.equal(searchRes.hits.length, 1);
			assert.equal(fs.readdirSync(cacheDir).length, 1, "explicit LH_PDF_CACHE_DIR populated");
		} finally {
			if (prevEnv === undefined) delete process.env.LH_PDF_CACHE_DIR;
			else process.env.LH_PDF_CACHE_DIR = prevEnv;
			fs.rmSync(cacheDir, { recursive: true, force: true });
		}
	});

	it("disables default disk cache under NODE_ENV=test / NODE_TEST_CONTEXT unless cacheDir or LH_PDF_CACHE_DIR is explicitly set", async () => {
		const dataDir = makeTempDir("lh-pdf-test-iso-");
		const prevCacheEnv = process.env.LH_PDF_CACHE_DIR;
		const prevDataEnv = process.env.LH_DATA_DIR;
		try {
			delete process.env.LH_PDF_CACHE_DIR;
			process.env.LH_DATA_DIR = dataDir;

			const info = await pdfInfo(FIXTURE);
			assert.equal(info.page_count, 3);
			const defaultSubdir = path.join(dataDir, "cache", "pdf");
			const written = fs.existsSync(defaultSubdir) ? fs.readdirSync(defaultSubdir) : [];
			assert.deepEqual(written, [], "test runner must not write to LH_DATA_DIR/cache/pdf without explicit cacheDir or LH_PDF_CACHE_DIR");
		} finally {
			if (prevCacheEnv === undefined) delete process.env.LH_PDF_CACHE_DIR;
			else process.env.LH_PDF_CACHE_DIR = prevCacheEnv;
			if (prevDataEnv === undefined) delete process.env.LH_DATA_DIR;
			else process.env.LH_DATA_DIR = prevDataEnv;
			fs.rmSync(dataDir, { recursive: true, force: true });
		}
	});
});
