// Result dialogs belong to a live review, never to its current card.
// Serialize completed results so a second model response cannot replace a draft.
// A replayable presentation can disappear while the logical review stays alive.
export function createReviewEditors(signal) {
  const queue = [];
  let active = false, presentation;
  function pump() {
    if (active || signal.aborted || !presentation || presentation.aborted) return;
    const job = queue.shift();
    if (!job) return;
    const { scope, allowed, open, resolve, reject } = job, until = scope ?? presentation;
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
    Promise.resolve().then(() => until.aborted || !allowed() ? null : open(until, release, allowed)).then(handle => {
      if (!handle) {
        release();
        // An automatic result that had not opened yet should survive a content
        // replay. Manual card-bound actions never carry across that boundary.
        if (!scope && until.aborted && !signal.aborted && allowed()) {
          queue.unshift(job);
          queueMicrotask(pump);
          return;
        }
      }
      resolve();
    }, error => { release(); reject(error); });
  }
  signal.addEventListener('abort', () => {
    for (const job of queue.splice(0)) job.resolve();
  }, { once: true });
  return {
    mount(until) { presentation = until; pump(); },
    open(open, allowed = () => true, scope) {
      if (signal.aborted || scope?.aborted || !allowed()) return Promise.resolve();
      return new Promise((resolve, reject) => {
        queue.push({ open, scope, allowed, resolve, reject });
        pump();
      });
    },
  };
}
