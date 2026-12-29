// Side questions about a revealed card, using only the public plugin UI and RPC contracts.
import { uuid } from './uuid.js';
import { sideQuestionIcon } from './icon.js';

const message = error => error instanceof Error ? error.message : String(error);

/** One review's conversations, keyed by cue. They stay reachable while that
 * review is open, including when the same cue comes back, and end with it. */
export function createSideQuestions({ ctx, signal, button, editCard }) {
  const conversations = new Map();
  const stop = conversation => ctx.call('stop-side-question', { conversationId: conversation.id });
  // Nobody can read a reply that finishes after its review has closed.
  signal.addEventListener('abort', () => {
    for (const conversation of conversations.values()) if (conversation.id) void stop(conversation).catch(() => {});
  }, { once: true });

  // The card belongs to its conversation, so it survives closing the window.
  async function createCard(card, conversation) {
    if (conversation.creating) return;
    conversation.creating = true; conversation.cardError = ''; conversation.changed();
    const messageCount = conversation.view.messages.length;
    // An unanswered request may have been accepted; repeating it adds no second card.
    conversation.cardRequest ??= uuid();
    try {
      const result = await ctx.call('create-side-question-card', { conversationId: conversation.id, propositionId: card.propositionId, cueId: card.cueId, requestId: conversation.cardRequest });
      conversation.cardRequest = null;
      if (result.error) conversation.cardError = result.error;
      else conversation.created = { propositionId: result.propositionId, cueId: result.cueId, messageCount };
    } catch (cause) { conversation.cardError = message(cause); }
    finally { conversation.creating = false; conversation.changed(); }
  }

  function openWindow(anchor, card, conversation, cardSignal, onStarted) {
    const scope = new AbortController();
    const close = () => scope.abort();
    cardSignal.addEventListener('abort', close, { once: true, signal: scope.signal });
    let view = conversation.view, askError = '', loadError = '', sending = false, stopRequested = false, refreshing = false, refreshAgain = false;
    // One card per clarification: a further answer offers a new one.
    const cardActions = () => {
      if (conversation.creating) return [{ label: 'Creating flashcard…', disabled: true, onSelect() {} }];
      if (conversation.created?.messageCount === view.messages.length) return [{ label: 'Edit new flashcard', title: 'Added to the same target as this card', onSelect: async () => {
        try { await editCard(conversation.created, cardSignal); } catch (cause) { conversation.cardError = message(cause); update(); }
      } }];
      if (sending || view.answering || view.messages.at(-1)?.role !== 'assistant') return [];
      return [{ label: 'Create flashcard', title: 'Generate a flashcard from this side question', onSelect: () => createCard(card, conversation) }];
    };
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
    mountAction(parent, card, cardSignal) {
      let conversation = conversations.get(card.cueId);
      if (!conversation) conversations.set(card.cueId, conversation = { id: null, draft: '', request: null, creating: false, cardRequest: null, cardError: '', created: null, changed() {}, view: { messages: [], answering: false } });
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
        opened = openWindow(slot, card, conversation, cardSignal, () => { if (!cardSignal.aborted) action.update(props()); });
      }, cardSignal, { ...options, iconOnly: true, size: 'icon-xs' });
    },
  };
}
