// Ported from @earendil-works/pi-coding-agent 1.1.0, dist/utils/image-resize-core.js (MIT).
// Runtime .mjs resources stay unbundled for Next's Node/Electron worker packaging.
import { applyExifOrientation } from "./exif-orientation.mjs";
import { loadPhoton } from "./photon.mjs";
/**
 * Tag on image resize worker replies. Node can post its own messages on the worker channel
 * (for example `{ "watch:require": [...] }` under `node --watch`), so replies must be identifiable.
 */
export const IMAGE_RESIZE_WORKER_RESPONSE_TYPE = "pi:image-resize-response";
// 4.5MB of base64 payload. Provides headroom below Anthropic's 5MB limit.
const DEFAULT_MAX_BYTES = 4.5 * 1024 * 1024;
const DEFAULT_OPTIONS = {
    maxWidth: 2000,
    maxHeight: 2000,
    maxBytes: DEFAULT_MAX_BYTES,
    jpegQuality: 80,
    forceReencode: false,
};
function base64Size(rawByteLength) {
    return Math.ceil(rawByteLength / 3) * 4;
}
/**
 * Resize an image to fit within the specified max dimensions and encoded file size.
 * Returns null if the image cannot be resized below maxBytes.
 *
 * Uses Photon (Rust/WASM) for image processing. If Photon is not available,
 * returns null.
 *
 * Strategy for staying under maxBytes:
 * 1. First resize to maxWidth/maxHeight
 * 2. Try PNG first, then JPEG qualities in insertion order (first under cap wins)
 * 3. If still too large, try the remaining JPEG qualities
 * 4. If still too large, progressively reduce dimensions until 1x1
 */
export async function resizeImageInProcess(inputBytes, mimeType, options) {
    const opts = { ...DEFAULT_OPTIONS, ...options };
    const inputBase64Size = Math.ceil(inputBytes.byteLength / 3) * 4;
    const photon = await loadPhoton();
    if (!photon) {
        return null;
    }
    let image;
    try {
        const rawImage = photon.PhotonImage.new_from_byteslice(inputBytes);
        image = applyExifOrientation(photon, rawImage, inputBytes);
        if (image !== rawImage)
            rawImage.free();
        const originalWidth = image.get_width();
        const originalHeight = image.get_height();
        const format = mimeType.split("/")[1] ?? "png";
        // Check if already within all limits (dimensions AND encoded size)
        let triedOriginalPng = false;
        if (originalWidth <= opts.maxWidth && originalHeight <= opts.maxHeight) {
            if (!opts.forceReencode) {
                if (inputBase64Size < opts.maxBytes) {
                    return {
                        data: Buffer.from(inputBytes).toString("base64"),
                        mimeType: mimeType || `image/${format}`,
                        originalWidth,
                        originalHeight,
                        width: originalWidth,
                        height: originalHeight,
                        wasResized: false,
                    };
                }
            }
            else {
                const pngBytes = image.get_bytes();
                triedOriginalPng = true;
                if (base64Size(pngBytes.byteLength) < opts.maxBytes) {
                    return {
                        data: Buffer.from(pngBytes).toString("base64"),
                        mimeType: "image/png",
                        originalWidth,
                        originalHeight,
                        width: originalWidth,
                        height: originalHeight,
                        wasResized: false,
                    };
                }
            }
        }
        // Calculate initial dimensions respecting max limits
        let targetWidth = originalWidth;
        let targetHeight = originalHeight;
        if (targetWidth > opts.maxWidth) {
            targetHeight = Math.round((targetHeight * opts.maxWidth) / targetWidth);
            targetWidth = opts.maxWidth;
        }
        if (targetHeight > opts.maxHeight) {
            targetWidth = Math.round((targetWidth * opts.maxHeight) / targetHeight);
            targetHeight = opts.maxHeight;
        }
        function tryEncodings(width, height, jpegQualities, skipPng) {
            const needsResize = width !== originalWidth || height !== originalHeight;
            const target = needsResize
                ? photon.resize(image, width, height, photon.SamplingFilter.Lanczos3)
                : image;
            try {
                if (!skipPng) {
                    const pngBytes = target.get_bytes();
                    if (base64Size(pngBytes.byteLength) < opts.maxBytes) {
                        return {
                            data: Buffer.from(pngBytes).toString("base64"),
                            mimeType: "image/png",
                        };
                    }
                }
                for (const quality of jpegQualities) {
                    const jpegBytes = target.get_bytes_jpeg(quality);
                    if (base64Size(jpegBytes.byteLength) < opts.maxBytes) {
                        return {
                            data: Buffer.from(jpegBytes).toString("base64"),
                            mimeType: "image/jpeg",
                        };
                    }
                }
                return null;
            }
            finally {
                if (needsResize) {
                    target.free();
                }
            }
        }
        const qualitySteps = Array.from(new Set([opts.jpegQuality, 85, 70, 55, 40]));
        let currentWidth = targetWidth;
        let currentHeight = targetHeight;
        while (true) {
            const skipPng = triedOriginalPng && currentWidth === originalWidth && currentHeight === originalHeight;
            const fit = tryEncodings(currentWidth, currentHeight, qualitySteps, skipPng);
            if (fit) {
                return {
                    data: fit.data,
                    mimeType: fit.mimeType,
                    originalWidth,
                    originalHeight,
                    width: currentWidth,
                    height: currentHeight,
                    wasResized: true,
                };
            }
            if (currentWidth === 1 && currentHeight === 1) {
                break;
            }
            const nextWidth = currentWidth === 1 ? 1 : Math.max(1, Math.floor(currentWidth * 0.75));
            const nextHeight = currentHeight === 1 ? 1 : Math.max(1, Math.floor(currentHeight * 0.75));
            if (nextWidth === currentWidth && nextHeight === currentHeight) {
                break;
            }
            currentWidth = nextWidth;
            currentHeight = nextHeight;
        }
        return null;
    }
    catch {
        return null;
    }
    finally {
        if (image) {
            image.free();
        }
    }
}
