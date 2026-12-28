// Side questions about a revealed card, using only the public plugin UI and RPC contracts.
import { uuid } from './uuid.js';
import { sideQuestionIcon } from './icon.js';

const message = error => error instanceof Error ? error.message : String(error);

/** One review's conversations, keyed by cue. They stay reachable while that
 * review is open, including when the same cue comes back, and end with it. */
export function createSideQuestions({ ctx, signal, button, addCue }) {
  const conversations = new Map();
  const stop = conversation => ctx.call('stop-side-question', { conversationId: conversation.id });
  // Nobody can read a reply that finishes after its review has closed.
  signal.addEventListener('abort', () => {
    for (const conversation of conversations.values()) if (conversation.id) void stop(conversation).catch(() => {});
  }, { once: true });

  function openWindow(anchor, card, conversation, cardSignal, onStarted) {
    const scope = new AbortController();
    const close = () => scope.abort();
    cardSignal.addEventListener('abort', close, { once: true, signal: scope.signal });
    let view = conversation.view, askError = '', loadError = '', sending = false, stopRequested = false, refreshing = false, refreshAgain = false;
    const props = () => ({
      messages: view.messages, partial: view.partial, answering: sending || view.answering, error: askError || loadError || view.error,
      draft: conversation.draft,
      onDraftChange: text => { conversation.draft = text; update(); },
      onAsk: ask,
      // Before the question is accepted there is no reply to stop yet.
      onStop: async () => { if (conversation.request) stopRequested = true; else { await stop(conversation); await refresh(); } },
      action: { label: 'Add cue', title: 'Turn what you learned into your own question for this target', onSelect: () => addCue(card.propositionId, cardSignal) },
      onClose: close,
    });
    const handle = ctx.ui.openSideQuestion(anchor, props(), { signal: scope.signal, dockable: true });
    const update = () => { if (!scope.signal.aborted) handle.update(props()); };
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
      sending = true; stopRequested = false; askError = ''; update();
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
      if (!conversation) conversations.set(card.cueId, conversation = { id: null, draft: '', request: null, view: { messages: [], answering: false } });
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
