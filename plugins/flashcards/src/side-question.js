// Side questions about a revealed card, using only the public plugin UI and RPC contracts.
import { uuid } from './uuid.js';
import { sideQuestionIcon } from './icon.js';

const message = error => error instanceof Error ? error.message : String(error);

/** One card's side conversation. It owns everything about its questions, so a
 * window can close and open again at any moment, even while one is being sent. */
function createConversation({ ctx, signal, card, historyId, keepAlive }) {
  const listeners = new Set();
  let sessionId = historyId ? uuid() : undefined, id = historyId ?? null;
  let attached = !historyId, attaching;
  let draft = '', draftRevision = 0, view = { messages: [], answering: false };
  let request = null, submittedDraft = null, sending = null, stopRequestId = null, askError = '', loadError = '', refreshing = null, refreshAgain = false;
  const changed = () => { for (const listener of listeners) listener(); };
  const halt = requestId => ctx.call('stop-side-question', { sessionId, conversationId: id, requestId });
  const close = () => ctx.call('close-side-question', { sessionId });
  async function attachHistory() {
    if (attached) return;
    attaching ??= ctx.call('open-side-question-history', { sessionId, conversationId: historyId }).then(async () => {
      if (signal.aborted) { await close().catch(() => {}); return; }
      attached = true;
      keepAlive();
    }).finally(() => { attaching = undefined; });
    await attaching;
  }
  function clearAcceptedDraft() {
    if (submittedDraft?.revision === draftRevision && draft.trim() === request.question) draft = '';
    submittedDraft = null;
    request = null;
  }
  function takeStop(requestId) {
    if (!requestId || stopRequestId !== requestId) return false;
    stopRequestId = null;
    return true;
  }
  function stopRecoveredRun() {
    if (!signal.aborted && !sending && takeStop(view.runningRequestId)) void stop();
  }
  // Resolves only once the view is as new as this call.
  function refresh() {
    if (!sessionId || signal.aborted) return Promise.resolve();
    if (refreshing) { refreshAgain = true; return refreshing; }
    const load = async () => {
      do {
        refreshAgain = false;
        try {
          await attachHistory();
          if (signal.aborted) break;
          const next = await ctx.call('get-side-question', {
            sessionId, ...(id ? { conversationId: id } : {}), ...(request ? { requestId: request.requestId } : {}),
          });
          if (next) {
            view = next; id = next.conversationId;
            // A later resync can recover acceptance when the connection was
            // still down during the original Send and its fallback read.
            if (!sending && request && next.acceptedRequestId === request.requestId) {
              clearAcceptedDraft(); askError = '';
            }
            stopRecoveredRun();
          }
          loadError = '';
        } catch (cause) { loadError = message(cause); }
        changed();
      } while (refreshAgain && !signal.aborted);
      refreshing = null;
    };
    return refreshing = load();
  }
  async function stop() {
    // Before a question is accepted, remember which send the learner stopped.
    if (sending) { stopRequestId = sending; return; }
    if (!id || signal.aborted) return;
    stopRequestId = null;
    try { await halt(view.runningRequestId ?? undefined); askError = ''; } catch (cause) { askError = message(cause); changed(); }
    await refresh();
  }
  async function ask(text, fromDraft = true) {
    const question = text.trim();
    if (signal.aborted || !question || sending || view.answering) return false;
    // The same text after a failed request is a retry, not a second question.
    if (request?.question !== question) request = { question, requestId: uuid() };
    const submitted = request;
    submittedDraft = fromDraft ? { revision: draftRevision } : null;
    if (!sessionId) { sessionId = uuid(); keepAlive(); }
    sending = submitted.requestId; askError = ''; changed();
    try {
      try {
        await attachHistory();
        if (signal.aborted) return false;
        ({ conversationId: id } = await ctx.call('ask-side-question', {
          sessionId, ...(id ? { conversationId: id } : { propositionId: card.propositionId, cueId: card.cueId, shown: { question: card.question, answer: card.answer } }), ...submitted,
        }));
      } catch (cause) {
        // If the server accepted the input before transport failed, recover it
        // without asking the learner to send again. Match the exact input ID.
        await refresh();
        if (view.acceptedRequestId !== submitted.requestId) { askError = message(cause); return false; }
        id = view.conversationId;
      }
      // The host window may be gone by now. Don't erase a newer draft, or one
      // that was never submitted when the learner used Retry answer instead.
      clearAcceptedDraft();
      if (!signal.aborted && takeStop(submitted.requestId)) await halt(submitted.requestId).catch(cause => { askError = message(cause); });
      await refresh();
      return true;
    } finally {
      // The request may have reached the backend after the close RPC, or the
      // acceptance response may have been lost. The session ID is still known.
      if (signal.aborted) await close().catch(() => {});
      sending = null; stopRecoveredRun(); changed();
    }
  }
  async function retry() {
    const last = view.messages.at(-1);
    if (last?.role === 'user') await ask(last.text, false);
  }
  signal.addEventListener('abort', () => { if (sessionId) void close().catch(() => {}); }, { once: true });
  return {
    get started() { return !!id; },
    get sessionId() { return sessionId; },
    subscribe(listener, until) { listeners.add(listener); until.addEventListener('abort', () => listeners.delete(listener), { once: true }); },
    refresh,
    async resync() {
      if (historyId && !signal.aborted) {
        // A host restart loses leases, not the linked conversation.
        try { await attaching; } catch { /* Reattach on the next read. */ }
        attached = false;
      }
      await refresh();
    },
    props: () => ({
      messages: view.messages, partial: view.partial, answering: !!sending || view.answering, error: askError || loadError || view.error, draft,
      onDraftChange: text => { draft = text; draftRevision++; changed(); }, onAsk: ask, onRetry: retry, onStop: stop,
    }),
  };
}

function keepSessionsAlive(ctx, signal, ids) {
  let renewal;
  signal.addEventListener('abort', () => clearInterval(renewal), { once: true });
  return () => {
    if (!signal.aborted) renewal ??= setInterval(() => {
      void ctx.call('renew-side-questions', { sessionIds: ids() }).catch(() => {});
    }, 60 * 1000);
  };
}

function openWindow(ctx, anchor, conversation, parentSignal, scope = new AbortController(), title) {
  const close = () => scope.abort();
  if (parentSignal.aborted) close();
  if (scope.signal.aborted) return scope.signal;
  parentSignal.addEventListener('abort', close, { once: true, signal: scope.signal });
  const props = () => ({ ...conversation.props(), onClose: close, ...(title ? { title } : {}) });
  const handle = ctx.ui.openSideQuestion(anchor, props(), { signal: scope.signal, dockable: true });
  conversation.subscribe(() => handle.update(props()), scope.signal);
  const offNotification = ctx.onNotification(event => { if (event.topic === 'agents-changed') void conversation.refresh(); });
  const offResync = ctx.onResync(() => void conversation.resync());
  scope.signal.addEventListener('abort', () => { offNotification(); offResync(); }, { once: true });
  void conversation.refresh();
  return scope.signal;
}

export function openHistorySideQuestion({ ctx, anchor, id, signal }) {
  const scope = new AbortController();
  const keepAlive = keepSessionsAlive(ctx, scope.signal, () => [conversation.sessionId]);
  const conversation = createConversation({ ctx, signal: scope.signal, historyId: id, keepAlive });
  openWindow(ctx, anchor, conversation, signal, scope, 'Past side question');
  return () => scope.abort();
}

/** One review's conversations, keyed by cue. They stay reachable while that
 * review is open, including when the same cue comes back, and end with it. */
export function createSideQuestions({ ctx, signal, button }) {
  const conversations = new Map();
  const keepAlive = keepSessionsAlive(ctx, signal, () => [...conversations.values()].map(conversation => conversation.sessionId).filter(Boolean));

  return {
    /** The app's side-question icon in the card's corner. Mount it only once the
     * answer is visible, so asking never replaces recall. */
    mountAction(parent, card, cardSignal) {
      if (typeof ctx.ui?.openSideQuestion !== 'function') return;
      const key = JSON.stringify([card.propositionId, card.cueId, card.question, card.answer]);
      let conversation = conversations.get(key);
      if (!conversation) conversations.set(key, conversation = createConversation({ ctx, signal, card, keepAlive }));
      const slot = document.createElement('div');
      slot.className = 'fc-side-action'; parent.append(slot);
      let started = conversation.started, opened = null;
      const props = () => {
        const label = started ? 'Open side conversation' : 'Ask a side question';
        return { label, title: label, icon: sideQuestionIcon(started), variant: started ? 'outline' : 'ghost' };
      };
      const { label, ...options } = props();
      const action = button(slot, label, () => {
        if (opened && !opened.aborted) return;
        opened = openWindow(ctx, slot, conversation, cardSignal);
      }, cardSignal, { ...options, iconOnly: true, size: 'icon-xs' });
      conversation.subscribe(() => { if (started !== conversation.started) { started = conversation.started; action.update(props()); } }, cardSignal);
    },
  };
}
