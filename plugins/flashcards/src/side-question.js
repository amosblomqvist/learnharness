// Side questions about a revealed card, using only the public plugin UI and RPC contracts.
import { uuid } from './uuid.js';
import { sideQuestionIcon } from './icon.js';

const message = error => error instanceof Error ? error.message : String(error);

/** One review's conversations, keyed by cue. They stay reachable while that
 * review is open, including when the same cue comes back, and end with it. */
export function createSideQuestions({ ctx, signal, button, editCard, rephraseCard }) {
  const conversations = new Map();
  const stop = conversation => ctx.call('stop-side-question', { conversationId: conversation.id });
  // Nobody can read a reply that finishes after its review has closed.
  signal.addEventListener('abort', () => {
    for (const conversation of conversations.values()) if (conversation.id) void stop(conversation).catch(() => {});
  }, { once: true });

  // The result belongs to its conversation, so it survives closing the window.
  async function generate(operation, card, conversation, onResult) {
    if (conversation.generating) return;
    conversation.generating = operation; conversation.cardError = ''; conversation.changed();
    const messageCount = conversation.view.messages.length, requests = conversation.cardRequests;
    // An unanswered request may have been accepted; repeating it starts no second one.
    requests[operation] ??= uuid();
    try {
      const { error, ...result } = await ctx.call(operation, { conversationId: conversation.id, propositionId: card.propositionId, cueId: card.cueId, requestId: requests[operation] });
      delete requests[operation];
      if (error) conversation.cardError = error; else onResult(result, messageCount);
    } catch (cause) { conversation.cardError = message(cause); }
    finally { conversation.generating = null; conversation.changed(); }
  }

  function openWindow(anchor, card, conversation, cardSignal, onStarted, onRephrased) {
    const scope = new AbortController();
    const close = () => scope.abort();
    cardSignal.addEventListener('abort', close, { once: true, signal: scope.signal });
    let view = conversation.view, askError = '', loadError = '', sending = false, stopRequested = false, refreshing = false, refreshAgain = false;
    // One card per clarification: a further answer offers a new one.
    const createAction = () => {
      if (conversation.generating === 'create-side-question-card') return { label: 'Creating flashcard…', disabled: true, onSelect() {} };
      if (conversation.created?.messageCount === view.messages.length) return { label: 'Edit new flashcard', title: 'Added to the same target as this card', onSelect: guarded(() => editCard(conversation.created, cardSignal)) };
      if (!answered()) return null;
      return { label: 'Create flashcard', title: 'Generate a flashcard from this side question', onSelect: () => generate('create-side-question-card', card, conversation, ({ propositionId, cueId }, messageCount) => { conversation.created = { propositionId, cueId, messageCount }; }) };
    };
    // Nothing changes until the learner saves, so a dismissed suggestion stays available.
    const showRephrased = guarded(() => rephraseCard(card, conversation.rephrased.card, cardSignal, saved => {
      conversation.rephrased = null; onRephrased(saved); conversation.changed();
    }));
    const rephraseAction = () => {
      if (conversation.generating === 'rephrase-side-question-card') return { label: 'Rephrasing flashcard…', disabled: true, onSelect() {} };
      if (conversation.rephrased?.messageCount === view.messages.length) return { label: 'Show rephrased flashcard', title: 'Compare it with this card', onSelect: showRephrased };
      if (!answered()) return null;
      return { label: 'Rephrase flashcard', title: 'Suggest a clearer wording of this card from this side question', onSelect: async () => {
        await generate('rephrase-side-question-card', card, conversation, (result, messageCount) => { conversation.rephrased = { card: result.card, messageCount }; });
        if (!scope.signal.aborted && conversation.rephrased) await showRephrased();
      } };
    };
    const answered = () => !sending && !view.answering && view.messages.at(-1)?.role === 'assistant';
    function guarded(action) {
      return async () => { try { await action(); } catch (cause) { conversation.cardError = message(cause); update(); } };
    }
    // One generation at a time, so neither saves over the other.
    const cardActions = () => [rephraseAction(), createAction()].filter(Boolean).map(action => ({ ...action, disabled: !!conversation.generating }));
    const props = () => ({
      messages: view.messages, partial: view.partial, answering: sending || view.answering, error: askError || loadError || view.error || conversation.cardError,
      draft: conversation.draft,
      onDraftChange: text => { conversation.draft = text; update(); },
      onAsk: ask,
      // Before the question is accepted there is no reply to stop yet.
      onStop: async () => { if (conversation.request) stopRequested = true; else { await stop(conversation); await refresh(); } },
      actions: cardActions(),
      onClose: close,
    });
    const handle = ctx.ui.openSideQuestion(anchor, props(), { signal: scope.signal, dockable: true });
    const update = () => { if (!scope.signal.aborted) handle.update(props()); };
    conversation.changed = update;
    async function refresh() {
      if (!conversation.id || scope.signal.aborted) return;
      if (refreshing) { refreshAgain = true; return; }
      refreshing = true;
      try {
        do {
          refreshAgain = false;
          view = conversation.view = await ctx.call('get-side-question', { conversationId: conversation.id });
          loadError = '';
          update();
        } while (refreshAgain && !scope.signal.aborted);
      } catch (cause) { loadError = message(cause); update(); }
      finally { refreshing = false; }
    }
    async function ask(text) {
      const question = text.trim();
      if (!question || sending || view.answering) return false;
      // The same text after a failed request is a retry, not a second question.
      if (conversation.request?.question !== question) conversation.request = { question, requestId: uuid() };
      sending = true; stopRequested = false; askError = conversation.cardError = ''; update();
      try {
        const { conversationId } = await ctx.call('ask-side-question', {
          ...(conversation.id ? { conversationId: conversation.id } : { propositionId: card.propositionId, cueId: card.cueId }),
          ...conversation.request,
        });
        conversation.id = conversationId; conversation.request = null;
        onStarted();
        if (signal.aborted || stopRequested) await stop(conversation).catch(cause => { askError = message(cause); });
        await refresh();
        return true;
      } catch (cause) { askError = message(cause); return false; }
      finally { sending = false; update(); }
    }
    const offNotification = ctx.onNotification(event => { if (event.topic === 'agents-changed') void refresh(); });
    const offResync = ctx.onResync(() => void refresh());
    scope.signal.addEventListener('abort', () => { offNotification(); offResync(); }, { once: true });
    void refresh();
    return scope.signal;
  }

  return {
    /** The app's side-question icon in the card's corner. Mount it only once the
     * answer is visible, so asking never replaces recall. */
    mountAction(parent, card, cardSignal, onRephrased) {
      let conversation = conversations.get(card.cueId);
      if (!conversation) conversations.set(card.cueId, conversation = { id: null, draft: '', request: null, generating: null, cardRequests: {}, cardError: '', created: null, rephrased: null, changed() {}, view: { messages: [], answering: false } });
      const slot = document.createElement('div');
      slot.className = 'fc-side-action'; parent.append(slot);
      const props = () => {
        const label = conversation.id ? 'Open side conversation' : 'Ask a side question';
        return { label, title: label, icon: sideQuestionIcon(!!conversation.id), variant: conversation.id ? 'outline' : 'ghost' };
      };
      let opened = null;
      const { label, ...options } = props();
      const action = button(slot, label, () => {
        if (opened && !opened.aborted) return;
        opened = openWindow(slot, card, conversation, cardSignal, () => { if (!cardSignal.aborted) action.update(props()); }, onRephrased);
      }, cardSignal, { ...options, iconOnly: true, size: 'icon-xs' });
    },
  };
}
