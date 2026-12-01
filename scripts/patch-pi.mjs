/** Patch Pi's Anthropic adapter in node_modules so a mid-output server-side model fallback continues
 * on the fallback model instead of failing the turn ("Anthropic performed an unsupported mid-output
 * model fallback", pi-ai 1.7.0). Runs as the root package's postinstall, so dev, tests and the
 * standalone build (which traces node_modules) all load the patched file.
 *
 * Every edit is a pinned exact-match replacement. An already-patched file is recognised by MARKER and
 * left alone; any other text means Pi changed, and the script fails so the upgrade gets reviewed.
 *
 *   node scripts/patch-pi.mjs            patch the installed pi-ai
 *   node scripts/patch-pi.mjs <file...>  patch the given copies (tests) */
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

export const MARKER = "[learnharness patch-pi: mid-output-fallback v1]";
export const PI_ADAPTER = path.join("node_modules", "@earendil-works", "pi-ai", "dist", "api", "anthropic-messages.js");

// Anthropic's protocol for a mid-output fallback (a `fallback` content block after output began): the
// declined partial stays on the same stream and the fallback model continues it. Only the partial's
// text is continuation context; thinking, redacted thinking and tool calls before the final fallback
// block must be omitted when the turn is echoed back. Top-level usage covers only the attempt that
// produced the message; `usage.iterations` (typed by @anthropic-ai/sdk 0.129.0, which Pi pins) lists
// each attempt, the declined one as a `message` entry billed at its own model's rates.
// The pinned texts are compared with LF line endings (as published), even if this script was checked
// out with CRLF.
const lf = text => text.replace(/\r\n/g, "\n");
export const REPLACEMENTS = [
	{
		name: "helpers",
		original: `import { splitErrorToolResultImages, transformMessages } from "./transform-messages.js";
`,
		patched: `import { splitErrorToolResultImages, transformMessages } from "./transform-messages.js";
// ${MARKER} Applied by LearnHarness scripts/patch-pi.mjs:
// continue a mid-output server-side model fallback instead of throwing.
/** Keep the declined partial's text blocks, drop the rest, and re-point open blocks to the kept ones. */
function lhDropDeclinedNonText(output, openBlocks) {
    const kept = [];
    const moved = new Map();
    for (const [index, block] of output.content.entries()) {
        if (block.type !== "text")
            continue;
        moved.set(index, kept.length);
        kept.push(block);
    }
    output.content.splice(0, output.content.length, ...kept);
    for (const [anthropicIndex, open] of [...openBlocks]) {
        const contentIndex = moved.get(open.contentIndex);
        if (contentIndex === undefined)
            openBlocks.delete(anthropicIndex);
        else
            openBlocks.set(anthropicIndex, { ...open, contentIndex });
    }
}
/** The cost model for \`responseModel\`, looked up like the message_start path does. */
function lhUsageModelFor(model, responseModel) {
    const fallbackCost = responseModel === model.id
        ? undefined
        : model.compat?.allowedFallbackModels?.find((fallback) => fallback.provider === model.provider && fallback.model === responseModel)?.cost;
    return fallbackCost ? { ...model, id: responseModel, cost: fallbackCost } : model;
}
/** Cost of the attempts that declined mid-output: their \`message\` entries in \`usage.iterations\`. */
function lhDeclinedAttemptCost(model, iterations, declinedModels) {
    const total = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
    for (const entry of iterations) {
        if (entry?.type !== "message" || !declinedModels.has(entry.model))
            continue;
        const usage = {
            input: entry.input_tokens || 0,
            output: entry.output_tokens || 0,
            cacheRead: entry.cache_read_input_tokens || 0,
            cacheWrite: entry.cache_creation_input_tokens || 0,
            cacheWrite1h: entry.cache_creation?.ephemeral_1h_input_tokens || 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        };
        const cost = calculateCost(lhUsageModelFor(model, entry.model), usage);
        total.input += cost.input;
        total.output += cost.output;
        total.cacheRead += cost.cacheRead;
        total.cacheWrite += cost.cacheWrite;
        total.total += cost.total;
    }
    return total;
}
`,
	},
	{
		name: "stream state",
		original: `            let usageModel = model;
            let inputTransformations;
`,
		patched: `            let usageModel = model;
            // [learnharness patch-pi] Whether a fallback happened after output began (every later hop is
            // then mid-output too), the models that declined, and what those attempts cost.
            let lhMidOutputFallback = false;
            const lhDeclinedModels = new Set();
            let lhDeclinedCost;
            let inputTransformations;
`,
	},
	{
		name: "fallback block",
		original: `                    if (event.content_block.type === "fallback") {
                        if (output.content.length > 0) {
                            throw new Error("Anthropic performed an unsupported mid-output model fallback");
                        }
                        continue;
                    }
`,
		patched: `                    if (event.content_block.type === "fallback") {
                        if (output.content.length > 0 || lhMidOutputFallback) {
                            // [learnharness patch-pi] Mid-output fallback: keep the text, continue on \`to\`.
                            lhMidOutputFallback = true;
                            lhDropDeclinedNonText(output, openBlocks);
                            const declinedModel = event.content_block.from?.model;
                            if (typeof declinedModel === "string")
                                lhDeclinedModels.add(declinedModel);
                            const responseModel = event.content_block.to?.model;
                            if (typeof responseModel === "string") {
                                if (responseModel !== model.id)
                                    output.responseModel = responseModel;
                                usageModel = lhUsageModelFor(model, responseModel);
                            }
                        }
                        continue;
                    }
`,
	},
	{
		name: "declined attempt cost",
		original: `                    calculateCost(usageModel, output.usage);
                    if (isOpenRouterModel(model) && event.usage) {
`,
		patched: `                    calculateCost(usageModel, output.usage);
                    // [learnharness patch-pi] Add the attempts that declined mid-output (billed separately).
                    // Only once this delta reports the served attempt's input: until then usage.input is
                    // message_start's, which counted the declined attempt, and adding it would bill it twice.
                    if (lhDeclinedModels.size > 0 && event.usage?.input_tokens != null && Array.isArray(event.usage.iterations))
                        lhDeclinedCost = lhDeclinedAttemptCost(model, event.usage.iterations, lhDeclinedModels);
                    if (lhDeclinedCost) {
                        output.usage.cost.input += lhDeclinedCost.input;
                        output.usage.cost.output += lhDeclinedCost.output;
                        output.usage.cost.cacheRead += lhDeclinedCost.cacheRead;
                        output.usage.cost.cacheWrite += lhDeclinedCost.cacheWrite;
                        output.usage.cost.total += lhDeclinedCost.total;
                    }
                    if (isOpenRouterModel(model) && event.usage) {
`,
	},
].map(r => ({ ...r, original: lf(r.original), patched: lf(r.patched) }));

const REVIEW = "review the Pi upgrade: check whether Pi now handles mid-output model fallbacks itself, then update or remove scripts/patch-pi.mjs";

function count(text, part) {
	let n = 0;
	for (let at = text.indexOf(part); at !== -1; at = text.indexOf(part, at + part.length)) n++;
	return n;
}

/** Patch one adapter source. Returns the new text, or `undefined` when it is already patched; throws
 *  when the text is neither the pinned original nor this patch's output. */
export function patchPiSource(source) {
	if (source.includes(MARKER)) {
		const off = REPLACEMENTS.filter(r => count(source, r.patched) !== 1).map(r => r.name);
		if (off.length) throw new Error(`marked as patched, but these edits differ: ${off.join(", ")}`);
		return undefined;
	}
	const off = REPLACEMENTS.filter(r => count(source, r.original) !== 1).map(r => r.name);
	if (off.length) throw new Error(`the pinned source text was not found for: ${off.join(", ")}`);
	let text = source;
	for (const r of REPLACEMENTS) text = text.replace(r.original, () => r.patched);
	return text;
}

export function patchPiFile(file) {
	if (!existsSync(file)) throw new Error("file not found");
	const next = patchPiSource(readFileSync(file, "utf8"));
	if (next === undefined) return "already patched";
	writeFileSync(file, next);
	return "patched";
}

/** Run as a script, not imported. Node realpaths the main module's URL, so without `import.meta.main`
 *  compare real paths: a checkout reached through a junction or symlink must not turn postinstall
 *  into a silent no-op. */
function invokedAsScript() {
	if (typeof import.meta.main === "boolean") return import.meta.main;
	if (!process.argv[1]) return false;
	try {
		return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
	} catch {
		return false;
	}
}

if (invokedAsScript()) {
	const root = path.resolve(import.meta.dirname, "..");
	const files = process.argv.length > 2 ? process.argv.slice(2).map(file => path.resolve(file)) : [path.join(root, PI_ADAPTER)];
	for (const file of files) {
		const shown = path.relative(root, file) || file;
		try {
			console.log(`[patch-pi] ${shown}: ${patchPiFile(file)} (mid-output model fallback)`);
		} catch (error) {
			console.error(`[patch-pi] ${shown}: ${error instanceof Error ? error.message : String(error)}; ${REVIEW}.`);
			process.exitCode = 1;
		}
	}
}
