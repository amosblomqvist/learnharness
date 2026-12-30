// Side questions about a revealed card, using only the public plugin UI and RPC contracts.
import { uuid } from './uuid.js';
import { sideQuestionIcon } from './icon.js';
import { createReviewEditors } from './review-editors.js';

const message = error => error instanceof Error ? error.message : String(error);

/** One card's side conversation. It owns everything about its questions, so a
 * window can close and open again at any moment, even while one is being sent. */
function createConversation({ ctx, signal, card, editCard, rephraseCard, openEditor, onRephrased }) {
  const listeners = new Set();
  let id = null, draft = '', view = { messages: [], answering: false };
  let request = null, sending = false, stopRequested = false, askError = '', loadError = '', refreshing = null, refreshAgain = false;
  let generating = null, cardRequests = {}, created = null, rephrased = null, opening = false, autoIntent = null;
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
      // A further question asks for its own card, even if an earlier one got lost.
      request = null; cardRequests = {}; rephrased = null;
      // The window that would clear its input may be gone by now.
      if (draft.trim() === question) draft = '';
      if (signal.aborted || stopRequested) await halt().catch(cause => { askError = message(cause); });
      await refresh();
      return true;
    } catch (cause) { askError = message(cause); return false; }
    finally { sending = false; changed(); }
  }
  // One generation at a time, so neither saves over the other.
  async function generate(operation, onResult) {
    if (generating) return;
    generating = operation; askError = ''; changed();
    const intent = autoIntent = { enabled: true };
    // An unanswered request may have been accepted; repeating it starts no second one.
    const messageCount = view.messages.length, requests = cardRequests, requestId = requests[operation] ??= uuid();
    try {
      const { error, ...result } = await ctx.call(operation, { conversationId: id, propositionId: card.propositionId, cueId: card.cueId, requestId });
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
  // Nobody can read a reply that finishes after its review has closed.
  signal.addEventListener('abort', () => { if (id) void halt().catch(() => {}); }, { once: true });
  return {
    get started() { return !!id; },
    subscribe(listener, until) { listeners.add(listener); until.addEventListener('abort', () => listeners.delete(listener), { once: true }); },
    refresh,
    watchResult(enabled) { if (autoIntent) autoIntent.enabled = enabled; },
    props: () => ({
      messages: view.messages, partial: view.partial, answering: sending || view.answering, error: askError || loadError || view.error, draft,
      onDraftChange: text => { draft = text; changed(); }, onAsk: ask, onStop: stop, actions: actions(),
    }),
  };
}

/** One review's conversations, keyed by cue. They stay reachable while that
 * review is open, including when the same cue comes back, and end with it. */
export function createSideQuestions({ ctx, signal, button, editCard, rephraseCard, onRephrased }) {
  const conversations = new Map();
  const editors = createReviewEditors(signal);
  const openEditor = (open, allowed, until) => editors.open(open, allowed, until);

  function openWindow(anchor, conversation, cardSignal) {
    const scope = new AbortController();
    const close = () => scope.abort();
    cardSignal.addEventListener('abort', close, { once: true, signal: scope.signal });
    const props = () => ({ ...conversation.props(), onClose: () => { conversation.watchResult(false); close(); } });
    conversation.watchResult(true);
    const handle = ctx.ui.openSideQuestion(anchor, props(), { signal: scope.signal, dockable: true });
    conversation.subscribe(() => handle.update(props()), scope.signal);
    const offNotification = ctx.onNotification(event => { if (event.topic === 'agents-changed') void conversation.refresh(); });
    const offResync = ctx.onResync(() => void conversation.refresh());
    scope.signal.addEventListener('abort', () => { offNotification(); offResync(); }, { once: true });
    void conversation.refresh();
    return scope.signal;
  }

  return {
    mountPresentation: editors.mount,
    openEditor,
    /** The app's side-question icon in the card's corner. Mount it only once the
     * answer is visible, so asking never replaces recall. */
    mountAction(parent, card, cardSignal) {
      let conversation = conversations.get(card.cueId);
      if (!conversation) conversations.set(card.cueId, conversation = createConversation({ ctx, signal, card, editCard, rephraseCard, openEditor, onRephrased }));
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
