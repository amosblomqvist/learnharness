import { createHash } from "node:crypto";

/** The host's native tool-name rule (plugin-host.ts). */
export const NATIVE_TOOL_NAME = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
export const MAX_TOOL_NAME = 64;

export { SIGN_IN_TOOL } from "./config.ts";

const hash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 8);

/** `<prefix>_<tool>`, sanitised to the host rule. Over-long names keep a readable head
 * plus a stable hash of the full original, so the name never changes between turns. */
export function toolName(prefix: string, mcpName: string): string {
  const tool = mcpName.replace(/[^A-Za-z0-9_-]/g, "_");
  const full = `${prefix}_${tool}`;
  if (full.length <= MAX_TOOL_NAME) return full;
  return `${full.slice(0, MAX_TOOL_NAME - 9)}_${hash(`${prefix}\u0000${mcpName}`)}`;
}

/** Variant used when two tools sanitise to the same name. */
export function disambiguatedToolName(prefix: string, mcpName: string): string {
  const base = toolName(prefix, mcpName);
  const suffix = `_${hash(`collision\u0000${prefix}\u0000${mcpName}`)}`;
  return `${base.slice(0, MAX_TOOL_NAME - suffix.length)}${suffix}`;
}
