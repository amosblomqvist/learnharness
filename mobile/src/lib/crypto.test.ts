import test from "node:test";
import assert from "node:assert/strict";
import nacl from "tweetnacl";
import { EncryptedChannel } from "./crypto";
const clientKey = nacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(5));
const serverKey = nacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(11));
const clientNonce = new Uint8Array(32).fill(19);
const serverNonce = new Uint8Array(32).fill(23);
function channels() {
  return {
    client: new EncryptedChannel(
      clientKey.secretKey,
      serverKey.publicKey,
      clientNonce,
      serverNonce,
    ),
    server: new EncryptedChannel(
      serverKey.secretKey,
      clientKey.publicKey,
      clientNonce,
      serverNonce,
      "server",
    ),
  };
}
test("directional keys exchange Unicode payloads without exposing plaintext", () => {
  const { client, server } = channels();
  const request = { text: "Why is π irrational? 🧠", token: "secret" };
  const boxed = client.seal(request);
  assert.equal(JSON.stringify(boxed).includes("secret"), false);
  assert.deepEqual(server.open(boxed), request);
  assert.deepEqual(client.open(server.seal({ ok: true })), { ok: true });
});
test("replays, reordering, direction reflection and ciphertext tampering fail closed", () => {
  const { client, server } = channels();
  const first = client.seal({ n: 1 });
  const second = client.seal({ n: 2 });
  assert.throws(() => server.open(second), /out-of-order/);
  assert.throws(() => client.open(first), /identity/);
  const corrupt = Buffer.from(first.box, "base64");
  corrupt[3] ^= 0xff;
  assert.throws(
    () => server.open({ ...first, box: corrupt.toString("base64") }),
    /identity/,
  );
  assert.deepEqual(server.open(first), { n: 1 });
  assert.throws(() => server.open(first), /out-of-order/);
  assert.deepEqual(server.open(second), { n: 2 });
});
test("QR server pin mismatch and low-order public keys cannot authenticate", () => {
  const wrong = nacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(50));
  const wrongClient = new EncryptedChannel(
    clientKey.secretKey,
    wrong.publicKey,
    clientNonce,
    serverNonce,
  );
  assert.throws(
    () => wrongClient.open(channels().server.seal({ ok: true })),
    /identity/,
  );
  assert.throws(
    () =>
      new EncryptedChannel(
        clientKey.secretKey,
        new Uint8Array(32),
        clientNonce,
        serverNonce,
      ),
    /computer key/,
  );
});
