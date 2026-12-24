const assert = require('node:assert/strict');
const test = require('node:test');

// Browsers expose crypto.randomUUID only in secure contexts; over plain http
// it is undefined. Browser-generated RPC request ids retain their UUID shape.
test('uuid mints RFC 4122 v4 ids without crypto.randomUUID', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis.crypto, 'randomUUID');
  Object.defineProperty(globalThis.crypto, 'randomUUID', { value: undefined, configurable: true });
  try {
    const { uuid } = await import('../src/uuid.js');
    const ids = new Set(Array.from({ length: 1000 }, () => uuid()));
    assert.equal(ids.size, 1000);
    for (const id of ids) assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  } finally {
    if (original) Object.defineProperty(globalThis.crypto, 'randomUUID', original);
    else delete globalThis.crypto.randomUUID;
  }
});
