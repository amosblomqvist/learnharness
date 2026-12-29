import type { LoadedAudio } from "./player.ts";

/** Base64 audio from the backend bridge (ctx.call is JSON-only). */
export function decodeAudio(result: unknown): LoadedAudio {
  if (!result || typeof result !== "object") throw new Error("Text-to-speech returned unusable audio. Try again.");
  const { mimeType, audioBase64, warning } = result as Record<string, unknown>;
  if (typeof mimeType !== "string" || !mimeType.startsWith("audio/") || typeof audioBase64 !== "string") throw new Error("Text-to-speech returned unusable audio. Try again.");
  const binary = atob(audioBase64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return { blob: new Blob([bytes], { type: mimeType }), ...(typeof warning === "string" ? { warning } : {}) };
}
