import nacl from "tweetnacl";
import { hkdf } from "@noble/hashes/hkdf";
import { sha256 } from "@noble/hashes/sha256";
import { concatBytes, utf8ToBytes } from "@noble/hashes/utils";
import { decodeBase64, encodeBase64 } from "./pairing";

export interface BoxFrame {
  type: "box";
  counter: number;
  box: string;
}

/** Wire-compatible with electron/mobile/protocol.cjs; keys never leave this session. */
export class EncryptedChannel {
  private sendCounter = 0;
  private receiveCounter = 0;
  private readonly sendKey: Uint8Array;
  private readonly receiveKey: Uint8Array;
  private readonly prefix: Uint8Array;

  constructor(
    secretKey: Uint8Array,
    serverPublic: Uint8Array,
    clientNonce: Uint8Array,
    serverNonce: Uint8Array,
    side: "client" | "server" = "client",
  ) {
    if (
      [secretKey, serverPublic, clientNonce, serverNonce].some(
        (v) => v.length !== 32,
      )
    )
      throw new Error("Invalid handshake.");
    if (nacl.scalarMult(secretKey, serverPublic).every((byte) => byte === 0))
      throw new Error("Invalid computer key.");
    const shared = nacl.box.before(serverPublic, secretKey);
    const salt = concatBytes(clientNonce, serverNonce);
    const key = (direction: string) =>
      hkdf(
        sha256,
        shared,
        salt,
        utf8ToBytes(`learnharness-mobile-v1/${direction}`),
        32,
      );
    this.sendKey = key(side);
    this.receiveKey = key(side === "client" ? "server" : "client");
    this.prefix = sha256(salt).slice(0, 16);
  }

  private nonce(counter: number): Uint8Array {
    const nonce = new Uint8Array(24);
    nonce.set(this.prefix);
    const view = new DataView(nonce.buffer);
    view.setUint32(16, counter >>> 0, true);
    view.setUint32(20, Math.floor(counter / 0x100000000), true);
    return nonce;
  }

  seal(payload: unknown): BoxFrame {
    if (!Number.isSafeInteger(this.sendCounter))
      throw new Error("Connection expired. Reconnect.");
    const counter = this.sendCounter++;
    return {
      type: "box",
      counter,
      box: encodeBase64(
        nacl.secretbox(
          utf8ToBytes(JSON.stringify(payload)),
          this.nonce(counter),
          this.sendKey,
        ),
      ),
    };
  }

  open(frame: BoxFrame): unknown {
    if (
      frame.type !== "box" ||
      !Number.isSafeInteger(frame.counter) ||
      frame.counter !== this.receiveCounter
    )
      throw new Error("Rejected an out-of-order encrypted message.");
    const plaintext = nacl.secretbox.open(
      decodeBase64(frame.box),
      this.nonce(frame.counter),
      this.receiveKey,
    );
    if (!plaintext)
      throw new Error(
        "The computer identity could not be verified. Pair again from its screen.",
      );
    const parsed: unknown = JSON.parse(new TextDecoder().decode(plaintext));
    this.receiveCounter++;
    return parsed;
  }
}
