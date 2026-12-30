'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const flush = () => new Promise(resolve => setImmediate(resolve));

test('completed results wait for the real editor to close, without replacing an open draft', async () => {
  const { createReviewEditors } = await import('../src/review-editors.js');
  const review = new AbortController(), presentation = new AbortController(), opened = [];
  const enqueue = createReviewEditors(review.signal);
  let close;
  await enqueue((_, release) => { opened.push('A'); close = release; return {}; }, presentation.signal);
  const second = enqueue(() => { opened.push('B'); return {}; }, presentation.signal);
  await flush(); assert.deepEqual(opened, ['A']);
  close(); await second; assert.deepEqual(opened, ['A', 'B']);
});
test('a dismissed queued result or an unmounted review cannot open a dialog', async () => {
  const { createReviewEditors } = await import('../src/review-editors.js');
  const review = new AbortController(), presentation = new AbortController(), enqueue = createReviewEditors(review.signal);
  let release, allowed = true, count = 0;
  await enqueue((_, closed) => { release = closed; return {}; }, presentation.signal);
  const skipped = enqueue(() => { count++; return {}; }, presentation.signal, () => allowed);
  allowed = false; release(); await skipped;
  await enqueue(() => { count++; return {}; }, AbortSignal.abort());
  review.abort(); await enqueue(() => { count++; return {}; }, presentation.signal);
  assert.equal(count, 0);
});
