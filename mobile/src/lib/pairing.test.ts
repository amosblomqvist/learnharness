import test from "node:test";
import assert from "node:assert/strict";
import {
  parsePairingLink,
  validateEndpoint,
  type PairingCode,
} from "./pairing";
const code: PairingCode = {
  v: 1,
  endpoint: "ws://100.90.1.2:5123",
  publicKey: Buffer.alloc(32, 7).toString("base64"),
  name: "Raúl’s Mac",
  ticket: "single-use-ticket",
  expiresAt: 2000,
};
const link = (value: unknown) =>
  `learnharness://pair?code=${Buffer.from(JSON.stringify(value)).toString("base64url")}`;

test("pairing preserves Unicode and accepts private LAN/Tailscale/loopback endpoints", () => {
  assert.deepEqual(parsePairingLink(link(code), 1000), code);
  for (const ip of [
    "192.168.2.1",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "100.64.0.1",
    "100.127.255.255",
    "127.0.0.1",
  ])
    assert.equal(validateEndpoint(`ws://${ip}:5000`), `ws://${ip}:5000/`);
});
test("public addresses, credentials, unexpected paths and ticket-bearing endpoints are rejected", () => {
  for (const endpoint of [
    "ws://8.8.8.8",
    "ws://172.15.1.1",
    "ws://172.32.1.1",
    "ws://100.128.1.1",
    "ws://example.com",
    "https://127.0.0.1",
    "ws://user:pass@127.0.0.1",
    "ws://127.0.0.1/admin",
    "ws://127.0.0.1?token=x",
    "ws://127.0.0.1/#x",
  ])
    assert.throws(() => validateEndpoint(endpoint), Error, endpoint);
});
test("malformed, expired and future-version QR data never produces a saved computer", () => {
  assert.throws(() => parsePairingLink(link(code), 2000), /expired/);
  assert.throws(
    () => parsePairingLink(link({ ...code, v: 2 }), 1000),
    /not supported/,
  );
  assert.throws(
    () => parsePairingLink(link({ ...code, publicKey: "abc=" }), 1000),
    /key length/,
  );
  for (const value of [
    "https://example.com",
    "learnharness://pair/admin?code=e30",
    "learnharness://pair?code=%",
    link(null),
  ])
    assert.throws(() => parsePairingLink(value, 1000));
});
