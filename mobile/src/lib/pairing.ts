import { toByteArray, fromByteArray } from "base64-js";

export interface PairingCode {
  v: 1;
  endpoint: string;
  publicKey: string;
  name: string;
  ticket: string;
  expiresAt: number;
}
export interface SavedComputer {
  endpoint: string;
  publicKey: string;
  name: string;
  token: string;
  deviceId: string;
}

export function decodeBase64(value: string, length?: number): Uint8Array {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4 !== 0)
    throw new Error("Invalid encoded data.");
  const bytes = toByteArray(value);
  if (length !== undefined && bytes.length !== length)
    throw new Error("Invalid key length.");
  return bytes;
}
export const encodeBase64 = fromByteArray;

/** Keep accidental or malicious QR codes from turning the phone into an open proxy. */
export function validateEndpoint(endpoint: string): string {
  const url = new URL(endpoint);
  if (
    !["ws:", "wss:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !["", "/"].includes(url.pathname)
  )
    throw new Error(
      "Use the connection code from LearnHarness → Settings → Mobile.",
    );
  const ip = url.hostname.split(".").map(Number);
  const isIPv4 =
    /^\d+\.\d+\.\d+\.\d+$/.test(url.hostname) &&
    ip.every((n) => n >= 0 && n <= 255);
  const local =
    isIPv4 &&
    (ip[0] === 10 ||
      ip[0] === 127 ||
      (ip[0] === 192 && ip[1] === 168) ||
      (ip[0] === 172 && ip[1]! >= 16 && ip[1]! <= 31) ||
      (ip[0] === 100 && ip[1]! >= 64 && ip[1]! <= 127));
  if (!local)
    throw new Error(
      "This connection must use a local Wi-Fi or Tailscale address. Generate a fresh code on your computer.",
    );
  return url.toString();
}

export function parsePairingLink(raw: string, now = Date.now()): PairingCode {
  let value: unknown;
  try {
    const url = new URL(raw.trim());
    if (
      url.protocol !== "learnharness:" ||
      url.hostname !== "pair" ||
      url.username ||
      url.password ||
      url.hash ||
      !["", "/"].includes(url.pathname)
    )
      throw new Error();
    const encoded = url.searchParams.get("code");
    if (!encoded || encoded.length > 8192 || !/^[\w-]+$/.test(encoded))
      throw new Error();
    const base64 = encoded.replace(/-/g, "+").replace(/_/g, "/");
    value = JSON.parse(
      new TextDecoder().decode(
        toByteArray(base64.padEnd(Math.ceil(base64.length / 4) * 4, "=")),
      ),
    );
  } catch {
    throw new Error(
      "That is not a LearnHarness pairing link. Copy a new link from Settings → Mobile on your computer.",
    );
  }
  const code = value as Partial<PairingCode>;
  if (
    !code ||
    code.v !== 1 ||
    typeof code.endpoint !== "string" ||
    typeof code.publicKey !== "string" ||
    typeof code.ticket !== "string" ||
    !code.ticket ||
    typeof code.name !== "string" ||
    typeof code.expiresAt !== "number"
  )
    throw new Error(
      "This pairing code is not supported. Generate a fresh code on your computer.",
    );
  validateEndpoint(code.endpoint);
  decodeBase64(code.publicKey, 32);
  if (!Number.isFinite(code.expiresAt) || code.expiresAt <= now)
    throw new Error(
      "This pairing code has expired. Generate a fresh one on your computer.",
    );
  return code as PairingCode;
}
