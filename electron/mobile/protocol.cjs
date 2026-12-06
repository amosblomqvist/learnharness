"use strict";
// Protocol inspired by Orca's paired E2EE transport; see NOTICE.md. NaCl
// authenticates ciphertext; HKDF separates directions and binds both nonces.
const nacl = require('tweetnacl');
const { hkdf } = require('@noble/hashes/hkdf');
const { sha256 } = require('@noble/hashes/sha256');
function bytes(value, length) {
  if (typeof value !== 'string' || value.length > 2_000_000) throw new Error('Invalid encoding');
  const data = Buffer.from(value, 'base64');
  if (data.toString('base64') !== value || (length !== undefined && data.length !== length)) throw new Error('Invalid encoding');
  return new Uint8Array(data);
}
function channel(secretKey, peerPublicKey, clientNonce, serverNonce, server = true) {
  if (nacl.scalarMult(secretKey, peerPublicKey).every((byte) => byte === 0)) throw new Error('Invalid peer key');
  const shared = nacl.box.before(peerPublicKey, secretKey);
  const salt = Buffer.concat([Buffer.from(clientNonce), Buffer.from(serverNonce)]);
  const derive = (direction) => hkdf(sha256, shared, salt, Buffer.from(`learnharness-mobile-v1/${direction}`), 32);
  const sendKey = derive(server ? 'server' : 'client');
  const receiveKey = derive(server ? 'client' : 'server');
  const prefix = Buffer.from(sha256(salt).slice(0, 16));
  let incoming = 0, outgoing = 0;
  const nonce = (counter) => {
    const result = Buffer.alloc(24); prefix.copy(result); result.writeBigUInt64LE(BigInt(counter), 16); return new Uint8Array(result);
  };
  return {
    seal(payload) {
      if (!Number.isSafeInteger(outgoing)) throw new Error('Counter exhausted');
      const counter = outgoing++;
      const box = nacl.secretbox(new Uint8Array(Buffer.from(JSON.stringify(payload))), nonce(counter), sendKey);
      return JSON.stringify({ type: 'box', counter, box: Buffer.from(box).toString('base64') });
    },
    open(frame) {
      if (frame?.type !== 'box' || !Number.isSafeInteger(frame.counter) || frame.counter !== incoming) throw new Error('Invalid frame counter');
      const plain = nacl.secretbox.open(bytes(frame.box), nonce(incoming), receiveKey);
      if (!plain) throw new Error('Invalid encrypted frame');
      const payload = JSON.parse(Buffer.from(plain).toString('utf8'));
      incoming++;
      return payload;
    },
  };
}
module.exports = { bytes, channel };
