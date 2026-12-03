/** Patch Pi's Anthropic adapter in node_modules so a mid-output server-side model fallback continues
 * on the fallback model instead of failing the turn ("Anthropic performed an unsupported mid-output
 * model fallback", pi-ai 1.7.0), and so every attempt a fallback billed is recorded. Runs as the root
 * package's postinstall, so dev, tests and the standalone build (which traces node_modules) all load
 * the patched file.
 *
 * Every edit is a pinned exact-match replacement. An already-patched file is recognised by MARKER and
 * left alone; an installed v1 copy is upgraded in place (its pinned edits are reversed, then v2 is
 * applied); any other text means Pi changed, and the script fails so the upgrade gets reviewed.
 *
 * A second, independent patch (REFUSAL_MARKER, its own pinned edit and version) keeps a classifier
 * refusal's `stop_details` on the message as `lhRefusal`; Pi reduces a refusal to its explanation
 * text. Each patch is checked and applied on its own, so either can change without the other.
 *
 *   node scripts/patch-pi.mjs            patch the installed pi-ai
 *   node scripts/patch-pi.mjs <file...>  patch the given copies (tests) */
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

export const MARKER = "[learnharness patch-pi: mid-output-fallback v2]";
export const MARKER_V1 = "[learnharness patch-pi: mid-output-fallback v1]";
export const REFUSAL_MARKER = "[learnharness patch-pi: refusal-details v1]";
export const PI_ADAPTER = path.join("node_modules", "@earendil-works", "pi-ai", "dist", "api", "anthropic-messages.js");

// Anthropic's protocol for a mid-output fallback (a `fallback` content block after output began): the
// declined partial stays on the same stream and the fallback model continues it. Only the partial's
// text is continuation context; thinking, redacted thinking and tool calls before the final fallback
// block must be omitted when the turn is echoed back. Top-level usage covers only the attempt that
// produced the message; `usage.iterations` (typed by @anthropic-ai/sdk 0.129.0, which Pi pins) lists
// each attempt: every `message` entry before the final `fallback_message` entry is a declined attempt,
// billed at its own model's rates (pre-output fallbacks included: that model ran too).
//
// What v2 adds to the message, none of it ever sent back to a provider (Pi's conversion reads only
// `content`; the app's toLlmMessages strips `lhSeams` as well):
//   message.lhSeams            content indexes where each mid-output hop's output begins
//   message.usage.lhFallback   { served?: model that answered, declined: [{ model, input, output, cacheRead,
//                              cacheWrite, cacheWrite1h }] } once a server-side fallback is known
// The pinned texts are compared with LF line endings (as published), even if this script was checked
// out with CRLF.
const lf = text => text.replace(/\r\n/g, "\n");
const normalize = list => list.map(r => ({ ...r, original: lf(r.original), patched: lf(r.patched) }));

/** The shipped v1 edits, kept only to upgrade an installed v1 copy: reversed (patched -> original) in
 *  reverse order, then v2 applies to the pristine text. Never edit these strings. */
const V1_REPLACEMENTS = normalize([
	{
		name: "helpers",
		original: `import { splitErrorToolResultImages, transformMessages } from "./transform-messages.js";
`,
		patched: `import { splitErrorToolResultImages, transformMessages } from "./transform-messages.js";
// ${MARKER_V1} Applied by LearnHarness scripts/patch-pi.mjs:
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
]);

export const REPLACEMENTS = normalize([
	{
		name: "helpers",
		original: `import { splitErrorToolResultImages, transformMessages } from "./transform-messages.js";
`,
		patched: `import { splitErrorToolResultImages, transformMessages } from "./transform-messages.js";
// ${MARKER} Applied by LearnHarness scripts/patch-pi.mjs:
// continue a mid-output server-side model fallback instead of throwing, and record every attempt.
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
/** The declined attempts in \`usage.iterations\`: every \`message\` entry before the final
 *  \`fallback_message\` entry. Its model is the entry's, else the matching fallback block's \`from\`
 *  (in order), else the requested model. */
function lhDeclinedAttempts(model, iterations, fallbackFrom) {
    const served = iterations.findLastIndex((entry) => entry?.type === "fallback_message");
    const attempts = [];
    for (const [index, entry] of iterations.entries()) {
        if (index >= served || entry?.type !== "message")
            continue;
        attempts.push({
            model: typeof entry.model === "string" ? entry.model : fallbackFrom[attempts.length] ?? model.id,
            input: entry.input_tokens || 0,
            output: entry.output_tokens || 0,
            cacheRead: entry.cache_read_input_tokens || 0,
            cacheWrite: entry.cache_creation_input_tokens || 0,
            cacheWrite1h: entry.cache_creation?.ephemeral_1h_input_tokens || 0,
        });
    }
    return attempts;
}
/** What the declined attempts cost, each at its own model's rates. */
function lhDeclinedCost(model, attempts) {
    const total = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
    for (const attempt of attempts) {
        const usage = {
            input: attempt.input,
            output: attempt.output,
            cacheRead: attempt.cacheRead,
            cacheWrite: attempt.cacheWrite,
            cacheWrite1h: attempt.cacheWrite1h,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        };
        const cost = calculateCost(lhUsageModelFor(model, attempt.model), usage);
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
            // then mid-output too), the models that declined (from each fallback block, in order), and
            // what the declined attempts cost.
            let lhMidOutputFallback = false;
            const lhFallbackFrom = [];
            let lhDeclinedTotal;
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
                        // [learnharness patch-pi] The fallback model answers from here on; a mid-output
                        // fallback keeps the declined text and notes where the new output begins.
                        const declinedModel = event.content_block.from?.model;
                        lhFallbackFrom.push(typeof declinedModel === "string" ? declinedModel : undefined);
                        const responseModel = event.content_block.to?.model;
                        if (typeof responseModel === "string") {
                            if (responseModel !== model.id)
                                output.responseModel = responseModel;
                            usageModel = lhUsageModelFor(model, responseModel);
                        }
                        if (output.content.length > 0 || lhMidOutputFallback) {
                            lhMidOutputFallback = true;
                            lhDropDeclinedNonText(output, openBlocks);
                            const seams = output.lhSeams ?? [];
                            if (seams[seams.length - 1] !== output.content.length)
                                output.lhSeams = [...seams, output.content.length];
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
                    // [learnharness patch-pi] Record the attempts that declined (billed separately) and add
                    // them to the cost. Only once this delta reports the served attempt's input: until then
                    // usage.input is message_start's, which may count the declined attempt, and adding it
                    // would bill it twice.
                    if (lhFallbackFrom.length > 0 && event.usage?.input_tokens != null && Array.isArray(event.usage.iterations)) {
                        const attempts = lhDeclinedAttempts(model, event.usage.iterations, lhFallbackFrom);
                        lhDeclinedTotal = attempts.length > 0 ? lhDeclinedCost(model, attempts) : undefined;
                        output.usage.lhFallback = { ...(output.responseModel !== undefined ? { served: output.responseModel } : {}), declined: attempts };
                    }
                    else if (output.responseModel !== undefined && output.usage.lhFallback === undefined) {
                        output.usage.lhFallback = { served: output.responseModel, declined: [] };
                    }
                    if (lhDeclinedTotal) {
                        output.usage.cost.input += lhDeclinedTotal.input;
                        output.usage.cost.output += lhDeclinedTotal.output;
                        output.usage.cost.cacheRead += lhDeclinedTotal.cacheRead;
                        output.usage.cost.cacheWrite += lhDeclinedTotal.cacheWrite;
                        output.usage.cost.total += lhDeclinedTotal.total;
                    }
                    if (isOpenRouterModel(model) && event.usage) {
`,
	},
]);

// The refusal-details patch. Anthropic reports a classifier refusal as `stop_reason: "refusal"` with
// `stop_details: { category, explanation, recommended_model? }` on the closing message_delta. Pi keeps
// only the explanation (as errorMessage). This edit also records, on the message:
//   message.lhRefusal   { category, explanation, recommendedModel }, each a string or null
// A refused message ends with stopReason "error", which Pi never sends back to a provider; the app's
// toLlmMessages strips `lhRefusal` as well.
export const REFUSAL_REPLACEMENTS = normalize([
	{
		name: "refusal details",
		original: `                        const stopReasonResult = mapStopReason(event.delta.stop_reason, event.delta.stop_details);
                        output.stopReason = stopReasonResult.stopReason;
                        if (stopReasonResult.errorMessage) {
                            output.errorMessage = stopReasonResult.errorMessage;
                        }
`,
		patched: `                        const stopReasonResult = mapStopReason(event.delta.stop_reason, event.delta.stop_details);
                        output.stopReason = stopReasonResult.stopReason;
                        if (stopReasonResult.errorMessage) {
                            output.errorMessage = stopReasonResult.errorMessage;
                        }
                        // ${REFUSAL_MARKER} Applied by LearnHarness scripts/patch-pi.mjs:
                        // keep the refusal's classifier details, which mapStopReason reduces to the explanation.
                        if (event.delta.stop_reason === "refusal") {
                            const details = event.delta.stop_details;
                            output.lhRefusal = {
                                category: typeof details?.category === "string" ? details.category : null,
                                explanation: typeof details?.explanation === "string" ? details.explanation : null,
                                recommendedModel: typeof details?.recommended_model === "string" ? details.recommended_model : null,
                            };
                        }
`,
	},
]);

const REVIEW = "review the Pi upgrade: check whether Pi now handles mid-output model fallbacks itself, then update or remove scripts/patch-pi.mjs";
const REFUSAL_REVIEW = "review the Pi upgrade: check whether Pi now keeps a refusal's stop_details itself, then update or remove the refusal-details patch in scripts/patch-pi.mjs";

function count(text, part) {
	let n = 0;
	for (let at = text.indexOf(part); at !== -1; at = text.indexOf(part, at + part.length)) n++;
	return n;
}

/** Undo the pinned v1 edits; throws when the file is not exactly a v1 patch's output. */
function revertV1(source) {
	const off = V1_REPLACEMENTS.filter(r => count(source, r.patched) !== 1).map(r => r.name);
	if (off.length) throw new Error(`marked as patched, but these edits differ: ${off.join(", ")}`);
	let text = source;
	for (const r of [...V1_REPLACEMENTS].reverse()) text = text.replace(r.patched, () => r.original);
	return text;
}

/** Patch one adapter source. Returns the new text, or `undefined` when it is already patched; throws
 *  when the text is neither the pinned original, a v1 patch's output, nor this patch's output. */
export function patchPiSource(source) {
	if (source.includes(MARKER)) {
		const off = REPLACEMENTS.filter(r => count(source, r.patched) !== 1).map(r => r.name);
		if (off.length) throw new Error(`marked as patched, but these edits differ: ${off.join(", ")}`);
		return undefined;
	}
	if (source.includes(MARKER_V1)) source = revertV1(source);
	const off = REPLACEMENTS.filter(r => count(source, r.original) !== 1).map(r => r.name);
	if (off.length) throw new Error(`the pinned source text was not found for: ${off.join(", ")}`);
	let text = source;
	for (const r of REPLACEMENTS) text = text.replace(r.original, () => r.patched);
	return text;
}

/** The pristine (unpatched) text of a file this script produced; `undefined` unless every v2 edit is there. */
export function unpatchPiSource(source) {
	if (!source.includes(MARKER)) return undefined;
	if (REPLACEMENTS.some(r => count(source, r.patched) !== 1)) return undefined;
	let text = source;
	for (const r of [...REPLACEMENTS].reverse()) text = text.replace(r.patched, () => r.original);
	return text;
}

/** Test helper: the text an installed v1 patch produced from a pristine file. */
export function patchPiSourceV1(pristine) {
	let text = pristine;
	for (const r of V1_REPLACEMENTS) text = text.replace(r.original, () => r.patched);
	return text;
}

export function patchPiFile(file) {
	if (!existsSync(file)) throw new Error("file not found");
	const next = patchPiSource(readFileSync(file, "utf8"));
	if (next === undefined) return "already patched";
	writeFileSync(file, next);
	return "patched";
}

/** Apply the refusal-details patch to one adapter source. Returns the new text, or `undefined` when it
 *  is already applied; throws when the text is neither the pinned original nor this patch's output. */
export function patchRefusalSource(source) {
	if (source.includes(REFUSAL_MARKER)) {
		const off = REFUSAL_REPLACEMENTS.filter(r => count(source, r.patched) !== 1).map(r => r.name);
		if (off.length) throw new Error(`marked as patched, but these edits differ: ${off.join(", ")}`);
		return undefined;
	}
	const off = REFUSAL_REPLACEMENTS.filter(r => count(source, r.original) !== 1).map(r => r.name);
	if (off.length) throw new Error(`the pinned source text was not found for: ${off.join(", ")}`);
	let text = source;
	for (const r of REFUSAL_REPLACEMENTS) text = text.replace(r.original, () => r.patched);
	return text;
}

export function patchRefusalFile(file) {
	if (!existsSync(file)) throw new Error("file not found");
	const next = patchRefusalSource(readFileSync(file, "utf8"));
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
	const patches = [
		{ label: "mid-output model fallback", apply: patchPiFile, review: REVIEW },
		{ label: "refusal details", apply: patchRefusalFile, review: REFUSAL_REVIEW },
	];
	for (const file of files) {
		const shown = path.relative(root, file) || file;
		for (const patch of patches) {
			try {
				console.log(`[patch-pi] ${shown}: ${patch.apply(file)} (${patch.label})`);
			} catch (error) {
				console.error(`[patch-pi] ${shown}: ${error instanceof Error ? error.message : String(error)}; ${patch.review}.`);
				process.exitCode = 1;
			}
		}
	}
}
