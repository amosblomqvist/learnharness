// Side questions about a revealed card, using only the public plugin UI and RPC contracts.
import { uuid } from './uuid.js';
import { sideQuestionIcon } from './icon.js';
import { createReviewEditors } from './review-editors.js';

const message = error => error instanceof Error ? error.message : String(error);

/** One card's side conversation. It owns everything about its questions, so a
 * window can close and open again at any moment, even while one is being sent. */
function createConversation({ ctx, signal, card, historyId, keepAlive, editCard, rephraseCard, openEditor, onRephrased }) {
  const listeners = new Set();
  let sessionId = historyId ? uuid() : undefined, id = historyId ?? null;
  let attached = !historyId, attaching;
  let draft = '', draftRevision = 0, view = { messages: [], answering: false };
  let request = null, submittedDraft = null, sending = null, stopRequestId = null, askError = '', loadError = '', refreshing = null, refreshAgain = false;
  let generating = null, cardRequests = {}, created = null, rephrased = null, opening = false, autoIntent = null;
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
    cardRequests = {}; rephrased = null;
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
  // One generation at a time, so neither saves over the other.
  async function generate(operation, onResult) {
    if (generating) return;
    generating = operation; askError = ''; changed();
    const intent = autoIntent = { enabled: true };
    // An unanswered request may have been accepted; repeating it starts no second one.
    const messageCount = view.messages.length, requests = cardRequests, requestId = requests[operation] ??= uuid();
    try {
      const { error, ...result } = await ctx.call(operation, { sessionId, conversationId: id, propositionId: card.propositionId, cueId: card.cueId, requestId });
      delete requests[operation];
      if (error) askError = error; else onResult({ ...result, messageCount }, () => intent.enabled);
    } catch (cause) { askError = message(cause); }
    finally { generating = null; changed(); }
  }
  // The dialog opens after a request; a second click must not open a second one.
  async function openDialog(open) {
    if (opening) return;
    opening = true; askError = ''; changed();
    try { await open(); } catch (cause) { askError = message(cause); }
    finally { opening = false; changed(); }
  }
  // One card and one suggestion per clarification: a further answer offers new ones.
  function actions() {
    const answered = !sending && !view.answering && view.messages.at(-1)?.role === 'assistant';
    const offered = (operation, result) => generating === operation || (answered && result?.messageCount !== view.messages.length);
    // Nothing changes until the learner saves, so a dismissed suggestion stays available.
    const compare = (result = rephrased, allowed = () => true) => openDialog(() => openEditor((until, closed, canOpen) => rephraseCard(card, result.card, until, saved => { if (rephrased === result) rephrased = null; onRephrased(card, saved); changed(); }, closed, canOpen), () => allowed() && rephrased === result));
    const edit = (result = created, allowed = () => true) => openDialog(() => openEditor((until, closed) => editCard({ propositionId: result.propositionId, cueId: result.cueId }, until, undefined, closed, allowed), allowed));
    const list = [];
    const offersRephrase = offered('rephrase-side-question-card', rephrased), offersCreate = offered('create-side-question-card', created);
    if (offersRephrase) list.push({ key: 'rephrase', label: generating === 'rephrase-side-question-card' ? 'Rephrasing flashcard…' : 'Rephrase flashcard',
      title: 'Suggest a clearer wording of this card from this side question',
      onSelect: () => generate('rephrase-side-question-card', (result, allowed) => { rephrased = result; void compare(result, allowed); }) });
    if (rephrased) list.push({ key: offersRephrase ? 'compare' : 'rephrase', label: 'Show rephrased flashcard', title: 'Compare it with this card', onSelect: () => compare() });
    if (offersCreate) list.push({ key: 'create', label: generating === 'create-side-question-card' ? 'Creating flashcard…' : 'Create flashcard',
      title: 'Generate a flashcard from this side question', onSelect: () => generate('create-side-question-card', (result, allowed) => { created = result; void edit(result, allowed); }) });
    if (created) list.push({ key: offersCreate ? 'edit' : 'create', label: 'Edit new flashcard', title: 'Added to the same target as this card',
      onSelect: () => edit() });
    return list.map(action => ({ ...action, disabled: !!generating || opening }));
  }
  signal.addEventListener('abort', () => { if (sessionId) void close().catch(() => {}); }, { once: true });
  return {
    get started() { return !!id; },
    get sessionId() { return sessionId; },
    subscribe(listener, until) {
      listeners.add(listener);
      const off = () => { listeners.delete(listener); until.removeEventListener('abort', off); };
      until.addEventListener('abort', off, { once: true }); return off;
    },
    refresh,
    async resync() {
      if (historyId && !signal.aborted) {
        // A host restart loses leases, not the linked conversation.
        try { await attaching; } catch { /* Reattach on the next read. */ }
        attached = false;
      }
      await refresh();
    },
    watchResult(enabled) { if (autoIntent) autoIntent.enabled = enabled; },
    props: () => ({
      messages: view.messages, partial: view.partial, answering: !!sending || view.answering, error: askError || loadError || view.error, draft,
      onDraftChange: text => { draft = text; draftRevision++; changed(); }, onAsk: ask, onRetry: retry, onStop: stop, ...(card ? { actions: actions() } : {}),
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
  conversation.watchResult(true);
  const props = () => ({ ...conversation.props(), onClose: () => { conversation.watchResult(false); close(); }, ...(title ? { title } : {}) });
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
export function createSideQuestions({ ctx, signal, button, editCard, rephraseCard, onRephrased }) {
  const conversations = new Map();
  const editors = createReviewEditors(signal);
  const openEditor = (open, allowed, until) => editors.open(open, allowed, until);
  const keepAlive = keepSessionsAlive(ctx, signal, () => [...conversations.values()].map(conversation => conversation.sessionId).filter(Boolean));

  return {
    mountPresentation: editors.mount,
    openEditor,
    /** The app's side-question icon in the card's corner. Mount it only once the
     * answer is visible, so asking never replaces recall. */
    mountAction(parent, card, cardSignal) {
      if (typeof ctx.ui?.openSideQuestion !== 'function') return;
      function forCard(shown) {
        const key = JSON.stringify([shown.propositionId, shown.cueId, shown.question, shown.answer]);
        if (!conversations.has(key)) conversations.set(key, createConversation({ ctx, signal, card: { ...shown }, keepAlive, editCard, rephraseCard, openEditor, onRephrased }));
        return conversations.get(key);
      }
      let conversation = forCard(card);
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
      const watch = () => conversation.subscribe(() => {
        if (started !== conversation.started) { started = conversation.started; action.update(props()); }
      }, cardSignal);
      let off = watch();
      // Keep an open conversation on its original snapshot, including its
      // history link. A new question after an edit uses the revised card.
      return shown => {
        const next = forCard(shown);
        if (next === conversation) return;
        off(); conversation = next; started = next.started; action.update(props()); off = watch();
      };
    },
  };
}
