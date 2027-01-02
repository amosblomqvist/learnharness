import { openHistorySideQuestion } from './side-question.js';

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
const errorText = error => error instanceof Error ? error.message : String(error);
const title = 'Side question history';

// The host hides the Library while the modal owns focus. Disposing the
// dialog content can precede both unmounting the modal and unhiding the page.
function afterDialogCloses(root, anchor, close, signal, next) {
  const { body, defaultView } = root.ownerDocument;
  const modal = root.closest('[role="dialog"]') ?? root;
  const ancestors = [];
  for (let node = anchor; node; node = node.parentElement ?? node.getRootNode().host) ancestors.push(node);
  const observer = new defaultView.MutationObserver(finish);
  let pending = true;
  const cancel = () => {
    pending = false;
    observer.disconnect();
    signal.removeEventListener('abort', cancel);
  };
  function finish() {
    if (!pending || modal.isConnected || ancestors.some(node => node.matches('[aria-hidden="true"], [inert], [hidden]'))) return;
    cancel();
    if (!signal.aborted && anchor.isConnected) next();
  }
  observer.observe(body, { childList: true, subtree: true, attributeFilter: ['aria-hidden', 'inert', 'hidden'] });
  for (const node of ancestors) if (node !== body) observer.observe(node, { attributeFilter: ['aria-hidden', 'inert', 'hidden'] });
  signal.addEventListener('abort', cancel, { once: true });
  close();
  queueMicrotask(finish);
}

export function mountSideQuestionHistory({ ctx, container, signal, dialog }) {
  if (typeof ctx.ui?.openSideQuestion !== 'function') return;
  const footer = el('footer', 'fc-side-history');
  container.append(footer);
  let closeConversation;
  function openConversation(id) {
    closeConversation?.();
    closeConversation = openHistorySideQuestion({ ctx, anchor: footer, id, signal });
  }

  function openHistory() {
    dialog(title, signal, ({ root, signal: dialogSignal, close }) => {
      const status = el('p', 'fc-muted', 'Loading side question history…');
      status.setAttribute('role', 'status');
      const list = el('div');
      root.append(status, list);
      // Host dialogs don't traverse controls with Tab. Move from the heading
      // to the actual question buttons, which keep native Enter and Space.
      root.addEventListener('keydown', event => {
        if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        const questions = [...list.querySelectorAll('button.fc-tree-label')];
        if (!questions.length) return;
        const current = questions.indexOf(event.target), last = questions.length - 1;
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? last
          : event.key === 'ArrowDown' ? Math.min(last, current + 1) : current < 0 ? last : Math.max(0, current - 1);
        event.preventDefault(); event.stopPropagation();
        questions[next].focus({ preventScroll: true });
        questions[next].scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
      }, { capture: true, signal: dialogSignal });
      void ctx.call('list-side-question-history', {}).then(entries => {
        if (dialogSignal.aborted) return;
        if (!entries.length) { status.textContent = 'No past side questions yet.'; return; }
        ctx.ui.mountTree(list, {
          label: title, header: 'Question', columns: [{ key: 'date', header: 'Date', width: '7rem', align: 'right' }],
          rows: entries.map(({ conversationId, target, question, createdAt, cardDeleted }) => ({
            key: conversationId,
            content(slot, rowSignal) {
              const label = question.replace(/\s+/g, ' ').trim();
              const open = el('button', 'fc-tree-label', label);
              open.type = 'button'; open.title = label;
              open.addEventListener('click', () => {
                if (rowSignal.aborted || dialogSignal.aborted || signal.aborted) return;
                afterDialogCloses(root, footer, close, signal, () => openConversation(conversationId));
              }, { signal: rowSignal });
              const name = el('div', 'fc-tree-name');
              name.append(open, el('span', 'fc-tree-metadata', [target, cardDeleted ? 'Card deleted' : ''].filter(Boolean).join(' · ')));
              slot.append(name);
              return () => name.remove();
            },
            cells: { date: createdAt ? new Date(createdAt).toLocaleDateString() : '' },
          })),
        }, { signal: dialogSignal });
        status.textContent = 'Use ↑ and ↓ to move between questions, and Enter to open.';
      }).catch(error => {
        if (!dialogSignal.aborted) status.textContent = errorText(error);
      });
    }, 'Done');
  }
  const opener = el('button', 'fc-side-history-link', title);
  opener.type = 'button';
  opener.addEventListener('click', openHistory, { signal });
  footer.append(opener);
}
