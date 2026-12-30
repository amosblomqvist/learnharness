'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const flush = () => new Promise(resolve => setImmediate(resolve));

test('completed results wait for the real editor to close, without replacing an open draft', async () => {
  const { createReviewEditors } = await import('../src/review-editors.js');
  const review = new AbortController(), presentation = new AbortController(), opened = [];
  const queue = createReviewEditors(review.signal);
  queue.mount(presentation.signal);
  let close;
  await queue.open((_, release) => { opened.push('A'); close = release; return {}; });
  const second = queue.open(() => { opened.push('B'); return {}; });
  await flush(); assert.deepEqual(opened, ['A']);
  close(); await second; assert.deepEqual(opened, ['A', 'B']);
});
test('a dismissed queued result or a closed review cannot open a dialog', async () => {
  const { createReviewEditors } = await import('../src/review-editors.js');
  const review = new AbortController(), presentation = new AbortController(), queue = createReviewEditors(review.signal);
  queue.mount(presentation.signal);
  let release, allowed = true, count = 0;
  await queue.open((_, closed) => { release = closed; return {}; });
  const skipped = queue.open(() => { count++; return {}; }, () => allowed);
  allowed = false; release(); await skipped;
  await queue.open(() => { count++; return {}; }, () => true, AbortSignal.abort());
  review.abort(); await queue.open(() => { count++; return {}; });
  assert.equal(count, 0);
});
test('queued results survive a logical review content replay, never opening in the detached presentation', async () => {
  const { createReviewEditors } = await import('../src/review-editors.js');
  const review = new AbortController(), first = new AbortController(), second = new AbortController(), queue = createReviewEditors(review.signal);
  queue.mount(first.signal);
  await queue.open(() => ({}));
  const opened = [];
  const pending = queue.open(scope => { opened.push(scope); return {}; });
  first.abort(); await flush(); assert.deepEqual(opened, []);
  queue.mount(second.signal); await pending;
  assert.deepEqual(opened, [second.signal]);
  second.abort();
  const after = queue.open(scope => { opened.push(scope); return {}; });
  const third = new AbortController();
  queue.mount(third.signal); await after;
  assert.deepEqual(opened, [second.signal, third.signal]);
});
