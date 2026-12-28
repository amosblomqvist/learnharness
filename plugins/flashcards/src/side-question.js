// Side questions about a revealed card, using only the public plugin UI and RPC contracts.
import { uuid } from './uuid.js';

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
const message = error => error instanceof Error ? error.message : String(error);

/** One review's conversations, keyed by cue. They stay reachable while that
 * review is open, including when the same cue comes back, and end with it. */
export function createSideQuestions({ ctx, signal, button, markdown, addCue }) {
  const conversations = new Map();
  const stop = conversation => ctx.call('stop-side-question', { conversationId: conversation.id });
  // Nobody can read a reply that finishes after its review has closed.
  signal.addEventListener('abort', () => {
    for (const conversation of conversations.values()) if (conversation.id) void stop(conversation).catch(() => {});
  }, { once: true });
  let open = null;

  function mount(container, hostSignal, card, conversation, cardSignal) {
    const root = el('div', 'fc-root fc-side'), list = el('div', 'fc-side-messages');
    const error = el('p', 'fc-error'), composerSlot = el('div', 'fc-side-composer'), actions = el('div', 'fc-actions');
    list.setAttribute('aria-live', 'polite'); error.setAttribute('role', 'alert');
    root.append(list, error, composerSlot, actions); container.append(root);
    const rows = [];
    let answering = false, sending = false, refreshing = false, refreshAgain = false;

    const composerProps = () => ({
      value: conversation.draft,
      onChange: value => { conversation.draft = value; composer.update(composerProps()); },
      onSend: send, busy: sending || answering,
      onStop: async () => { if (conversation.id) { await stop(conversation); await refresh(); } },
      canSend: !!conversation.draft.trim() && !sending && !answering,
      placeholder: rows.length ? 'Ask a follow-up…' : 'Ask a side question…',
      autoFocus: true,
    });
    const composer = ctx.ui.mountComposer(composerSlot, composerProps(), { signal: hostSignal });
    const waiting = el('p', 'fc-muted', 'Answering…');

    function show(view) {
      const atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
      view.messages.forEach((entry, index) => {
        let row = rows[index];
        if (row && row.role !== entry.role) { for (const old of rows.splice(index)) { old.scope.abort(); old.node.remove(); } row = undefined; }
        if (!row) {
          const node = el('div', entry.role === 'user' ? 'fc-side-question' : 'fc-side-answer'), scope = new AbortController();
          hostSignal.addEventListener('abort', () => scope.abort(), { once: true, signal: scope.signal });
          row = { role: entry.role, node, scope, text: entry.text };
          if (entry.role === 'user') node.textContent = entry.text;
          else row.markdown = markdown(node, entry.text, scope.signal);
          rows[index] = row; list.append(node);
        } else if (row.text !== entry.text) {
          row.text = entry.text;
          if (row.markdown) row.markdown.update({ text: entry.text }); else row.node.textContent = entry.text;
        }
        if (entry.stopped && !row.stopped) { row.stopped = true; row.node.append(el('span', 'fc-muted', 'Stopped')); }
      });
      for (const old of rows.splice(view.messages.length)) { old.scope.abort(); old.node.remove(); }
      answering = view.answering;
      if (answering && view.messages.at(-1)?.role === 'user') list.append(waiting); else waiting.remove();
      if (view.error) {
        error.textContent = view.error;
        // Offer a failed question again, once, without replacing a newer draft.
        const failed = view.messages.findLastIndex(entry => entry.role === 'user');
        if (conversation.restored !== failed) {
          conversation.restored = failed;
          if (!conversation.draft) conversation.draft = view.messages[failed]?.text ?? '';
        }
      } else if (answering) error.textContent = '';
      composer.update(composerProps());
      if (atEnd) list.scrollTop = list.scrollHeight;
    }
    async function refresh() {
      if (!conversation.id || hostSignal.aborted) return;
      if (refreshing) { refreshAgain = true; return; }
      refreshing = true;
      try {
        do {
          refreshAgain = false;
          const view = await ctx.call('get-side-question', { conversationId: conversation.id });
          if (hostSignal.aborted) return;
          show(view);
        } while (refreshAgain);
      } catch (cause) { if (!hostSignal.aborted) error.textContent = message(cause); }
      finally { refreshing = false; }
    }
    async function send() {
      const question = conversation.draft.trim();
      if (!question || sending || answering) return;
      // The same text after a failed request is a retry, not a second question.
      if (conversation.request?.question !== question) conversation.request = { question, requestId: uuid() };
      sending = true; error.textContent = ''; composer.update(composerProps());
      try {
        const { conversationId } = await ctx.call('ask-side-question', {
          ...(conversation.id ? { conversationId: conversation.id } : { propositionId: card.propositionId, cueId: card.cueId }),
          ...conversation.request,
        });
        conversation.id = conversationId; conversation.request = null;
        if (conversation.draft.trim() === question) conversation.draft = '';
        if (signal.aborted) { void stop(conversation).catch(() => {}); return; }
        await refresh();
      } catch (cause) { if (!hostSignal.aborted) error.textContent = message(cause); }
      finally { sending = false; if (!hostSignal.aborted) composer.update(composerProps()); }
    }

    button(actions, 'Add cue', () => addCue(card.propositionId, cardSignal), hostSignal, { title: 'Turn what you learned into your own question for this target' });
    const offNotification = ctx.onNotification(event => { if (event.topic === 'agents-changed') void refresh(); });
    const offResync = ctx.onResync(() => void refresh());
    void refresh();
    return () => { offNotification(); offResync(); root.remove(); };
  }

  return {
    open(card, cardSignal) {
      if (signal.aborted || cardSignal.aborted || open) return;
      let conversation = conversations.get(card.cueId);
      if (!conversation) conversations.set(card.cueId, conversation = { id: null, draft: '', request: null, restored: -1 });
      const release = () => { open = null; };
      cardSignal.addEventListener('abort', release, { once: true });
      // The review is a page cover, and the host keeps floating windows under
      // covers. The right panel stays usable beside the card.
      open = ctx.ui.openSidePanel({
        title: 'Side question',
        content: (container, hostSignal) => mount(container, hostSignal, card, conversation, cardSignal),
        onClose: release,
      }, { signal: cardSignal });
    },
  };
}
