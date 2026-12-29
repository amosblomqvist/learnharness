// Side questions about a revealed card, using only the public plugin UI and RPC contracts.
import { uuid } from './uuid.js';
import { sideQuestionIcon } from './icon.js';

const message = error => error instanceof Error ? error.message : String(error);

/** One card's side conversation. It owns everything about its questions, so a
 * window can close and open again at any moment, even while one is being sent. */
function createConversation({ ctx, signal, card }) {
  const listeners = new Set();
  let id = null, draft = '', view = { messages: [], answering: false };
  let request = null, sending = false, stopRequested = false, askError = '', loadError = '', refreshing = null, refreshAgain = false;
  const changed = () => { for (const listener of listeners) listener(); };
  const halt = () => ctx.call('stop-side-question', { conversationId: id });
  // Resolves only once the view is as new as this call.
  function refresh() {
    if (!id || signal.aborted) return Promise.resolve();
    if (refreshing) { refreshAgain = true; return refreshing; }
    const load = async () => {
      do {
        refreshAgain = false;
        try { view = await ctx.call('get-side-question', { conversationId: id }); loadError = ''; }
        catch (cause) { loadError = message(cause); }
        changed();
      } while (refreshAgain && !signal.aborted);
      refreshing = null;
    };
    return refreshing = load();
  }
  async function stop() {
    // Before the question is accepted there is no reply to stop yet.
    if (sending) { stopRequested = true; return; }
    try { await halt(); askError = ''; } catch (cause) { askError = message(cause); changed(); }
    await refresh();
  }
  async function ask(text) {
    const question = text.trim();
    if (!question || sending || view.answering) return false;
    // The same text after a failed request is a retry, not a second question.
    if (request?.question !== question) request = { question, requestId: uuid() };
    sending = true; stopRequested = false; askError = ''; changed();
    try {
      ({ conversationId: id } = await ctx.call('ask-side-question', {
        ...(id ? { conversationId: id } : { propositionId: card.propositionId, cueId: card.cueId }), ...request,
      }));
      request = null;
      // The window that would clear its input may be gone by now.
      if (draft.trim() === question) draft = '';
      if (signal.aborted || stopRequested) await halt().catch(cause => { askError = message(cause); });
      await refresh();
      return true;
    } catch (cause) { askError = message(cause); return false; }
    finally { sending = false; changed(); }
  }
  // Nobody can read a reply that finishes after its review has closed.
  signal.addEventListener('abort', () => { if (id) void halt().catch(() => {}); }, { once: true });
  return {
    get started() { return !!id; },
    subscribe(listener, until) { listeners.add(listener); until.addEventListener('abort', () => listeners.delete(listener), { once: true }); },
    refresh,
    props: () => ({
      messages: view.messages, partial: view.partial, answering: sending || view.answering, error: askError || loadError || view.error, draft,
      onDraftChange: text => { draft = text; changed(); }, onAsk: ask, onStop: stop,
    }),
  };
}

/** One review's conversations, keyed by cue. They stay reachable while that
 * review is open, including when the same cue comes back, and end with it. */
export function createSideQuestions({ ctx, signal, button }) {
  const conversations = new Map();

  function openWindow(anchor, conversation, cardSignal) {
    const scope = new AbortController();
    const close = () => scope.abort();
    cardSignal.addEventListener('abort', close, { once: true, signal: scope.signal });
    const props = () => ({ ...conversation.props(), onClose: close });
    const handle = ctx.ui.openSideQuestion(anchor, props(), { signal: scope.signal, dockable: true });
    conversation.subscribe(() => handle.update(props()), scope.signal);
    const offNotification = ctx.onNotification(event => { if (event.topic === 'agents-changed') void conversation.refresh(); });
    const offResync = ctx.onResync(() => void conversation.refresh());
    scope.signal.addEventListener('abort', () => { offNotification(); offResync(); }, { once: true });
    void conversation.refresh();
    return scope.signal;
  }

  return {
    /** The app's side-question icon in the card's corner. Mount it only once the
     * answer is visible, so asking never replaces recall. */
    mountAction(parent, card, cardSignal) {
      let conversation = conversations.get(card.cueId);
      if (!conversation) conversations.set(card.cueId, conversation = createConversation({ ctx, signal, card }));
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
        opened = openWindow(slot, conversation, cardSignal);
      }, cardSignal, { ...options, iconOnly: true, size: 'icon-xs' });
      conversation.subscribe(() => { if (started !== conversation.started) { started = conversation.started; action.update(props()); } }, cardSignal);
    },
  };
}
