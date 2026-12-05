/** Map an MCP `tools/call` result to a native Pi tool result, with size caps. */
import type { CompatibilityCallToolResult } from "@modelcontextprotocol/sdk/types.js";

export const MAX_TEXT_BYTES = 100_000;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export type NativeContent = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
export interface NativeResult {
  content: NativeContent[];
  details: { server: string; tool: string; truncated?: boolean; omitted?: string[] };
}
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const base64Bytes = (data: string) => Math.floor(data.replace(/=+$/, "").length * 3 / 4);

/** Cut UTF-8 text to a byte budget without splitting a character. */
export function cutUtf8(text: string, budget: number): string {
  if (Buffer.byteLength(text, "utf8") <= budget) return text;
  let end = Math.min(text.length, budget);
  while (end > 0 && Buffer.byteLength(text.slice(0, end), "utf8") > budget) end = Math.floor(end * 0.9);
  if (end > 0 && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--;
  return text.slice(0, end);
}

export class McpToolError extends Error {}

/** Throws McpToolError for `isError` results so the host records a failed call. */
export function toNativeResult(result: CompatibilityCallToolResult, meta: { server: string; tool: string }): NativeResult {
  // Servers on protocol 2024-10-07 answer with `toolResult` instead of content.
  if ("toolResult" in result) result = { content: [], structuredContent: { toolResult: result.toolResult } };
  const texts: string[] = [];
  const images: { data: string; mimeType: string }[] = [];
  const omitted: string[] = [];
  for (const part of result.content) {
    switch (part.type) {
      case "text": texts.push(part.text); break;
      case "image":
        if (IMAGE_TYPES.has(part.mimeType)) images.push({ data: part.data, mimeType: part.mimeType });
        else omitted.push(`image (${part.mimeType})`);
        break;
      case "resource":
        if ("text" in part.resource) texts.push(`[${part.resource.uri}]\n${part.resource.text}`);
        else omitted.push(`binary resource ${part.resource.uri}`);
        break;
      case "resource_link": texts.push(`${part.name}: ${part.uri}`); break;
      case "audio": omitted.push("audio"); break;
    }
  }
  if (!texts.length && result.structuredContent !== undefined) texts.push(JSON.stringify(result.structuredContent, null, 2));
  let text = texts.join("\n\n");
  if (result.isError === true) throw new McpToolError(cutUtf8(text || "The MCP tool reported an error without a message.", 4_000));
  let truncated = false;
  if (Buffer.byteLength(text, "utf8") > MAX_TEXT_BYTES) {
    text = `${cutUtf8(text, MAX_TEXT_BYTES)}\n\n[Truncated: the MCP server returned more than ${MAX_TEXT_BYTES / 1000} KB of text.]`;
    truncated = true;
  }
  const content: NativeContent[] = [];
  let imageBudget = MAX_IMAGE_BYTES;
  for (const image of images) {
    const size = base64Bytes(image.data);
    if (size > imageBudget) { omitted.push(`image over the ${MAX_IMAGE_BYTES / 1024 / 1024} MB limit`); truncated = true; continue; }
    imageBudget -= size;
    content.push({ type: "image", data: image.data, mimeType: image.mimeType });
  }
  if (omitted.length) text = `${text}${text ? "\n\n" : ""}[Not shown: ${omitted.join(", ")}.]`;
  content.unshift({ type: "text", text: text || "(The tool returned no content.)" });
  return { content, details: { server: meta.server, tool: meta.tool, ...(truncated ? { truncated } : {}), ...(omitted.length ? { omitted } : {}) } };
}
