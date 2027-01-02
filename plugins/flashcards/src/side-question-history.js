const el = (tag, text) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
};
const errorText = error => error instanceof Error ? error.message : String(error);
const readOnlyReason = 'Past conversations are read-only. You can ask follow-ups during the review that started the conversation.';

export function mountSideQuestionHistory({ ctx, container, signal, button }) {
  if (typeof ctx.ui?.openSideQuestion !== 'function') return;
  const details = el('details'), list = el('ul'), status = el('p');
  details.className = 'fc-side-history'; status.className = 'fc-muted';
  status.setAttribute('role', 'status');
  details.append(el('summary', 'Side question history'), status, list); container.append(details);
  const rows = new Map();
  let open = null, loading = false, refreshAgain = false;

  function openConversation(anchor, id) {
    if (signal.aborted || !details.hasAttribute('open') || open?.id === id) return;
    open?.close();
    const scope = new AbortController();
    const close = () => { scope.abort(); if (open?.close === close) open = null; };
    const handle = ctx.ui.openSideQuestion(anchor, {
      title: 'Past side question', messages: [], draft: '', answering: false, readOnlyReason: 'Loading past conversation…',
      onAsk: () => false, onDraftChange: () => {}, onStop: () => {}, onClose: close,
    }, { signal: scope.signal, dockable: true });
    open = { id, close };
    void ctx.call('read-side-question-history', { conversationId: id }).then(view => {
      if (!scope.signal.aborted) handle.update({ messages: view.messages, error: view.error, readOnlyReason });
    }).catch(error => {
      if (!scope.signal.aborted) handle.update({ error: errorText(error), readOnlyReason });
    });
  }

  function render(entries) {
    const ids = new Set(entries.map(entry => entry.conversationId));
    for (const [id, row] of rows) if (!ids.has(id)) {
      if (open?.id === id) open.close();
      row.action.dispose(); row.item.remove(); rows.delete(id);
    }
    let next = list.firstElementChild;
    for (const { conversationId: id, target, question, createdAt, cardDeleted } of entries) {
      let row = rows.get(id);
      if (!row) {
        const item = el('li'), slot = el('span'), secondary = el('span');
        item.append(slot, secondary);
        secondary.className = 'fc-muted';
        const label = question.replace(/\s+/g, ' ').trim();
        const action = button(slot, label.length > 100 ? `${label.slice(0, 99)}…` : label,
          () => openConversation(slot, id), signal, { variant: 'ghost' });
        row = { item, secondary, action }; rows.set(id, row);
      }
      const date = createdAt ? new Date(createdAt).toLocaleDateString() : '';
      row.secondary.textContent = [target, cardDeleted ? 'Card deleted' : '', date].filter(Boolean).join(' · ');
      if (row.item !== next) list.insertBefore(row.item, next);
      next = row.item.nextElementSibling;
    }
    status.textContent = entries.length ? '' : 'No past side questions yet.';
  }

  async function refresh() {
    if (!details.hasAttribute('open') || signal.aborted) return;
    if (loading) { refreshAgain = true; return; }
    loading = true;
    if (!rows.size) status.textContent = 'Loading side question history…';
    try {
      do {
        refreshAgain = false;
        const entries = await ctx.call('list-side-question-history', {});
        if (details.hasAttribute('open') && !signal.aborted) render(entries);
      } while (refreshAgain && details.hasAttribute('open') && !signal.aborted);
    } catch (error) {
      if (details.hasAttribute('open') && !signal.aborted) status.textContent = errorText(error);
    } finally { loading = false; }
  }

  details.addEventListener('toggle', () => {
    if (details.hasAttribute('open')) void refresh();
    else open?.close();
  }, { signal });
  const offNotification = ctx.onNotification(event => {
    if ((!event.pluginId || event.pluginId === ctx.manifest.id) && ['changed', 'side-question-archived'].includes(event.topic)) void refresh();
  });
  const offResync = ctx.onResync(() => void refresh());
  signal.addEventListener('abort', () => { open?.close(); offNotification(); offResync(); }, { once: true });
}
