// Result dialogs belong to a live review presentation, never to its current card.
// Serialize completed results so a second model response cannot replace a draft.
export function createReviewEditors(signal) {
  const queue = [];
  let active = false;
  function pump() {
    if (active || signal.aborted) return;
    const job = queue.shift();
    if (!job) return;
    const { until, allowed, open, resolve, reject } = job;
    if (until.aborted || !allowed()) { resolve(); queueMicrotask(pump); return; }
    active = true;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      until.removeEventListener('abort', release);
      active = false;
      // The host may still be disposing the previous modal in this call stack.
      queueMicrotask(pump);
    };
    until.addEventListener('abort', release, { once: true });
    Promise.resolve().then(() => until.aborted || !allowed() ? null : open(until, release)).then(handle => {
      if (!handle) release();
      resolve();
    }, error => { release(); reject(error); });
  }
  signal.addEventListener('abort', () => {
    for (const job of queue.splice(0)) job.resolve();
  }, { once: true });
  return (open, until, allowed = () => true) => {
    if (signal.aborted || !until || until.aborted || !allowed()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      queue.push({ open, until, allowed, resolve, reject });
      pump();
    });
  };
}
