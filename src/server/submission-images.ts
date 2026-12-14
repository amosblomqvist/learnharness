import type { ImageContent } from "@earendil-works/pi-ai";
import type { PiEngine } from "../agent/models.ts";
import { detectSupportedImageMimeType, processImage } from "../agent/image-processing/index.ts";
import { validatePluginSubmissionImageArray, validatePluginSubmissionImages, type PluginSubmissionImages } from "../core/plugin-submissions.ts";
import { ChatInputError } from "../core/input-events.ts";
import { preparePluginProblemSubmissionImages, type PluginProblemSubmissionImages } from "../core/plugin-submissions.ts";
import { DEFAULT_APP_LOCALE, type AppLocale } from "../core/i18n.ts";
import { serverTranslate } from "./i18n.ts";

type ImageEngine = Pick<PiEngine, "model">;

/** Only admission policy, not a second provider/model resolver. The caller
 * supplies the actual engine it will dispatch (or the captured live model). */
export function submissionImagePolicyKey(engine: ImageEngine): string {
	const resize = engine.model.inputLimits?.images?.resize;
	return JSON.stringify([engine.model.provider, engine.model.id, engine.model.input.includes("image"),
		resize?.maxWidth, resize?.maxHeight, resize?.maxBytes, resize?.jpegQuality]);
}

/** Strict native blocks only. The decoder below verifies the entire image;
 * signature sniffing also prevents a false MIME declaration reaching it. */
export async function prepareSubmissionImages(
	images: readonly Readonly<ImageContent>[] | undefined,
	engine: ImageEngine,
	locale: AppLocale = DEFAULT_APP_LOCALE,
): Promise<ImageContent[] | undefined> {
	if (images === undefined) return undefined;
	try { images = validatePluginSubmissionImageArray(images); }
	catch (error) { throw new ChatInputError(error instanceof Error ? error.message : serverTranslate(locale, "serverErrors.invalidSubmittedImages")); }
	if (images.length === 0) return undefined;
	if (!engine.model.input.includes("image")) throw new ChatInputError(serverTranslate(locale, "serverErrors.modelNoImages"));
	// Capture bytes and policy before the first await; caller-owned mutations
	// must not alter an in-flight submission or its later image channels.
	const resizeOptions = { ...engine.model.inputLimits?.images?.resize };
	const captured = images.map(image => {
		const bytes = Buffer.from(image.data, "base64");
		// The existing file-tool sniffer intentionally excludes animated PNG.
		// Submission PNGs may still be decoded by the real processor; do not
		// silently narrow the approved PNG format family to static files.
		const detected = detectSupportedImageMimeType(bytes) ?? (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? "image/png" : null);
		if (!bytes.length || bytes.toString("base64") !== image.data || detected !== image.mimeType)
			throw new ChatInputError(serverTranslate(locale, "serverErrors.imageBytesMismatch"));
		return { bytes, mimeType: image.mimeType };
	});
	const prepared: ImageContent[] = [];
	for (const image of captured) {
		try {
			const result = await processImage(image.bytes, image.mimeType, { resizeOptions });
			if (!result.ok) throw new Error("Image processing failed");
			// Processor hints are not learner text; only normalized image bytes
			// become accepted native content. Never substitute an omission marker.
			prepared.push({ type: "image", data: result.data, mimeType: result.mimeType });
		} catch {
			throw new ChatInputError(serverTranslate(locale, "serverErrors.couldNotPrepareImage"));
		}
	}
	return prepared;
}

export async function prepareProblemSubmissionImageChannels(images: PluginProblemSubmissionImages | undefined, engine: ImageEngine, locale: AppLocale = DEFAULT_APP_LOCALE): Promise<PluginProblemSubmissionImages | undefined> {
	if (images === undefined) return undefined;
	try { images = preparePluginProblemSubmissionImages(images); }
	catch { throw new ChatInputError(serverTranslate(locale, "serverErrors.invalidProblemImages")); }
	const [submission, thinking] = await Promise.all([prepareSubmissionImages(images.submission, engine, locale), prepareSubmissionImages(images.thinking, engine, locale)]);
	return submission || thinking ? { ...(submission ? { submission } : {}), ...(thinking ? { thinking } : {}) } : undefined;
}

export async function prepareSubmissionImageChannels(
	images: PluginSubmissionImages | undefined,
	engine: ImageEngine,
	locale: AppLocale = DEFAULT_APP_LOCALE,
): Promise<PluginSubmissionImages | undefined> {
	if (images === undefined) return undefined;
	try { images = validatePluginSubmissionImages(images); }
	catch (error) { throw new ChatInputError(error instanceof Error ? error.message : serverTranslate(locale, "serverErrors.invalidImageChannels")); }
	// Start all preparations synchronously so every channel is captured before
	// processing yields; even direct server callers cannot mutate later ones.
	const [answer, thinking, readingThinking] = await Promise.all([
		prepareSubmissionImages(images.answer, engine, locale),
		prepareSubmissionImages(images.thinking, engine, locale),
		prepareSubmissionImages(images.readingThinking, engine, locale),
	]);
	if (!answer && !thinking && !readingThinking) return undefined;
	return { ...(answer ? { answer } : {}), ...(thinking ? { thinking } : {}), ...(readingThinking ? { readingThinking } : {}) };
}
