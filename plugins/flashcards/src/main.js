import { mountLibraryTree } from './library-tree.js';
import { createReviewController } from './review.js';
import { mountDashboard } from './dashboard.js';
import { mountSideQuestionHistory } from './side-question-history.js';
import { buildPracticeCards } from './practice-queue.js';
import { uuid } from './uuid.js';
import { flashcardsIcon } from './icon.js';

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
const message = error => error instanceof Error ? error.message : String(error);
const generationSummary = (source, tokens) => `${source} (approximately ${tokens.toLocaleString()} input tokens)`;
const trashIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7"/></svg>';
const deletionBlocked = 'Wait for generation to finish or cancel it before deleting content.';
const activeBatch = batch => batch && ['running', 'pending', 'queued', 'cancelling'].includes(batch.status);
function lifetime(...parents) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  for (const parent of parents) { if (parent.aborted) abort(); else parent.addEventListener('abort', abort, { once: true }); }
  controller.signal.addEventListener('abort', () => { for (const parent of parents) parent.removeEventListener('abort', abort); }, { once: true });
  return controller;
}
function parseSteps(text) {
  const parts = text.trim().split(/[\s,]+/).filter(Boolean);
  if (!parts.length) throw new Error('Enter at least one learning step.');
  const values = parts.map(part => {
    const match = /^(\d+)(m|h)?$/i.exec(part);
    if (!match) throw new Error('Use whole minutes, separated by spaces or commas (for example 1m 10m).');
    return Number(match[1]) * (match[2]?.toLowerCase() === 'h' ? 60 : 1);
  });
  if (values.some((value, index) => !Number.isSafeInteger(value) || value <= 0 || value >= 1440 || (index > 0 && value <= values[index - 1]))) throw new Error('Steps must be increasing positive whole minutes, each shorter than one day.');
  return values;
}

export function activate(ctx) {
  for (const capability of ['mountMarkdown', 'mountKnowledgePicker', 'mountTree', 'openSurface', 'openMenu']) {
    if (typeof ctx.ui?.[capability] !== 'function') throw new Error(`Flashcards requires a newer LearnHarness host with ctx.ui.${capability}. Please update LearnHarness.`);
  }
  let snapshot = null, refreshing = null, refreshAgain = false;
  const observers = new Set(), registrations = [];
  const publish = value => {
    if (!value || ctx.signal.aborted || (snapshot && value.revision < snapshot.revision)) return;
    snapshot = value; for (const observer of observers) observer(value);
  };
  const report = error => { for (const observer of observers) observer(null, message(error)); };
  const refresh = () => {
    if (!observers.size || ctx.signal.aborted) return Promise.resolve();
    if (refreshing) { refreshAgain = true; return refreshing; }
    refreshing = (async () => {
      do {
        refreshAgain = false;
        try { const state = await ctx.call('get-state'); if (observers.size) publish(state); }
        catch (error) { if (observers.size) report(error); }
      } while (refreshAgain && observers.size && !ctx.signal.aborted);
    })().finally(() => { refreshing = null; });
    return refreshing;
  };
  const observe = (fn, signal) => {
    observers.add(fn); signal.addEventListener('abort', () => observers.delete(fn), { once: true });
    if (snapshot) fn(snapshot); void refresh();
  };
  function widget(handle, signal) {
    if (signal.aborted) handle.dispose(); else signal.addEventListener('abort', () => handle.dispose(), { once: true });
    return handle;
  }
  function button(parent, label, action, signal, options = {}) {
    const slot = el('span', 'fc-button'); parent.append(slot);
    let pending = false, disabled = !!options.disabled;
    const handle = widget(ctx.ui.mountButton(slot, { label, size: 'sm', variant: 'outline', ...options, onClick: async () => {
      if (pending || signal.aborted || disabled) return;
      pending = true; handle.update({ disabled: true });
      try { await action(); } finally { pending = false; if (!signal.aborted) handle.update({ disabled }); }
    } }, { signal }), signal);
    return { update(props) { if (Object.hasOwn(props, 'disabled')) disabled = props.disabled; handle.update({ ...props, disabled: pending || disabled }); }, dispose: () => handle.dispose() };
  }
  function markdown(parent, text, signal) {
    const slot = el('div', 'fc-markdown'); parent.append(slot);
    return widget(ctx.ui.mountMarkdown(slot, { text: text || '' }, { signal }), signal);
  }
  async function mutate(operation, input, signal) {
    const value = await ctx.call(operation, input);
    if (signal.aborted) return false;
    publish(value); return true;
  }
  function field(parent, label, value, type = 'text') {
    const wrapper = el('label', 'fc-field'), input = el('input', 'fc-input');
    input.type = type;
    input.value = String(value ?? ''); wrapper.append(el('span', 'fc-label', label), input); parent.append(wrapper); return input;
  }
  function dialog(title, parentSignal, build, closeLabel = 'Cancel', onClosed) {
    let handle;
    const close = () => { handle?.dispose(); onClosed?.(); };
    handle = ctx.ui.openDialog({ title, onClose: onClosed, content: (container, hostSignal) => {
      const scope = lifetime(parentSignal, hostSignal, ctx.signal), root = el('div', 'fc-root fc-dialog');
      const error = el('p', 'fc-error'); error.setAttribute('role', 'alert');
      root.append(el('h2', 'fc-dialog-heading', title)); container.append(root);
      const actions = el('div', 'fc-actions');
      const run = action => async () => { try { await action(); } catch (cause) { if (!scope.signal.aborted) error.textContent = message(cause); } };
      build({ root, actions, signal: scope.signal, run, close });
      root.append(error, actions); button(actions, closeLabel, close, scope.signal, { variant: 'ghost' });
      return () => { scope.abort(); root.remove(); };
    } }, { signal: parentSignal });
    return widget(handle, parentSignal);
  }
  async function confirmGeneration(propositionIds, signal, showError) {
    try {
      const preflight = await ctx.call('preflight', { propositionIds: [...propositionIds] });
      if (signal.aborted) return;
      const requestId = uuid();
      dialog('Generate flashcards', signal, ({ root, actions, signal: ds, run, close }) => {
        root.append(el('p', 'fc-muted', generationSummary(`${preflight.propositionCount} propositions`, preflight.estimatedTokens)));
        button(actions, 'Start', run(async () => { if (await mutate('start-generation', { preflightId: preflight.id, requestId }, ds)) close(); }), ds, { variant: 'default' });
      });
    } catch (error) { if (!signal.aborted) showError(message(error)); }
  }
  function confirmFileGeneration(preflight, notices, signal, onStarted) {
    const requestId = uuid();
    dialog('Generate flashcards', signal, ({ root, actions, signal: ds, run, close }) => {
      root.append(el('p', 'fc-muted fc-file-name', generationSummary(preflight.name, preflight.estimatedTokens)));
      for (const notice of notices) root.append(el('p', 'fc-muted', notice));
      button(actions, 'Start', run(async () => {
        const state = await ctx.call('start-generation', { preflightId: preflight.id, requestId });
        if (ds.aborted) return;
        publish(state); close(); onStarted(state);
      }), ds, { variant: 'default' });
    });
  }
  // Use the host's live editor (the same one as Session Notes), or its plain field on older hosts.
  function markdownField(parent, label, value, signal) {
    const wrapper = el('div', 'fc-field'), caption = el('span', 'fc-label', label), slot = el('div', 'fc-editor');
    wrapper.append(caption, slot); parent.append(wrapper);
    // Untouched text is saved back exactly as it was loaded.
    let text = String(value ?? '');
    const mount = typeof ctx.ui.mountMarkdownEditor === 'function' ? 'mountMarkdownEditor' : 'mountTextarea';
    const editor = widget(ctx.ui[mount](slot, { label, value: text, onChange: next => { text = next; } }, { signal }), signal);
    caption.addEventListener('click', () => editor.focus(), { signal });
    return { get value() { return text; } };
  }
  // Laid out like the revealed review card, so a cue reads the same while you edit it.
  function cueFields(root, signal, cue = {}) {
    root.classList.add('fc-cue-dialog');
    const card = el('div', 'fc-review-card fc-cue-card'), answer = el('div', 'fc-answer');
    root.append(card);
    const question = markdownField(card, 'Question', cue.question, signal);
    card.append(answer);
    return { question, answer: markdownField(answer, 'Answer', cue.answer, signal) };
  }
  function createCard(deck, proposition, signal, onCreated) {
    const requestId = uuid();
    dialog(proposition ? 'Add cue' : 'Create card', signal, ({ root, actions, signal: ds, run, close }) => {
      const name = proposition ? null : field(root, 'Name', '');
      const { question, answer } = cueFields(root, ds);
      button(actions, 'Save', run(async () => {
        const created = await ctx.call(proposition ? 'create-cue' : 'create-card', {
          ...(proposition ? { propositionId: proposition.id } : { deckId: deck.id, name: name.value }),
          question: question.value, answer: answer.value, requestId,
        });
        if (ds.aborted) return;
        publish(created.state); close(); onCreated(created);
      }), ds, { variant: 'default' });
    });
  }
  function editCue(proposition, cue, signal, onSaved, onClosed) {
    return dialog('Edit cue', signal, controls => {
      cueEditor(controls, proposition, cue, cue, 'Save', onSaved);
    }, 'Cancel', onClosed);
  }
  function cueEditor({ root, actions, signal, run, close }, proposition, cue, draft, saveLabel, onSaved) {
    const { question, answer } = cueFields(root, signal, draft);
    button(actions, saveLabel, run(async () => {
      const saved = { question: question.value, answer: answer.value };
      if (await mutate('save-cue', { propositionId: proposition.id, cueId: cue.id, ...saved, version: proposition.version }, signal)) { close(); onSaved?.(saved); }
    }), signal, { variant: 'default' });
  }
  // A review edits the saved card, not the copy it is showing.
  async function savedCue({ propositionId, cueId }, signal) {
    const state = await ctx.call('get-state');
    if (signal.aborted) return null;
    publish(state);
    const proposition = snapshot?.propositions.find(p => p.id === propositionId), cue = proposition?.cues.find(c => c.id === cueId && !c.deleted);
    if (!cue) throw new Error('This flashcard no longer exists.');
    return { proposition, cue };
  }
  async function editCueById(ids, signal, onSaved, onClosed, canOpen = () => true) {
    const saved = await savedCue(ids, signal);
    if (saved && canOpen()) return editCue(saved.proposition, saved.cue, signal, onSaved, onClosed);
  }
  async function rephraseCue(ids, rephrased, signal, onSaved, onClosed, canOpen = () => true) {
    const saved = await savedCue(ids, signal);
    if (!saved || !canOpen()) return;
    const { proposition, cue } = saved;
    return dialog('Rephrase flashcard', signal, controls => {
      const { root, signal: ds } = controls, current = el('div', 'fc-review-card fc-cue-card'), answer = el('div', 'fc-answer');
      root.classList.add('fc-compare');
      root.append(el('h3', 'fc-label', 'Current card'), current);
      markdown(current, cue.question, ds); current.append(answer); markdown(answer, cue.answer, ds);
      root.append(el('h3', 'fc-label', 'Rephrased card'));
      cueEditor(controls, proposition, cue, rephrased, 'Replace card', onSaved);
    }, 'Cancel', onClosed);
  }
  function deleteContents(scope, signal) {
    const state = snapshot;
    if (!state) return;
    const whole = new Set(scope.propositionIds ?? []);
    for (const d of state.decks) if (scope.deckIds?.includes(d.id)) for (const id of d.propositionIds) whole.add(id);
    const selected = new Set(scope.cueIds ?? []);
    const count = state.propositions.reduce((n, p) => n + p.cues.filter(c => !c.deleted && (whole.has(p.id) || selected.has(c.id))).length, 0);
    const request = { ...structuredClone(scope), revision: state.revision, requestId: uuid() };
    dialog('Delete flashcards?', signal, ({ root, actions, signal: ds, run, close }) => {
      const description = el('div', 'fc-muted fc-delete-description'); root.append(description);
      markdown(description, `${count} ${count === 1 ? 'cue' : 'cues'} will be deleted from every deck. Targets with no remaining cues and their schedules will be removed. Past review statistics are kept. Learning-graph data is unchanged.`, ds);
      const label = el('label', 'fc-check'), emptyDecks = el('input'); emptyDecks.type = 'checkbox'; emptyDecks.checked = true;
      label.append(emptyDecks, document.createTextNode('Delete empty decks too')); root.append(label);
      const note = el('p', 'fc-muted'); root.append(note);
      let submitted;
      const confirm = button(actions, 'Delete', run(async () => {
        submitted ??= { ...request, deleteEmptyDecks: emptyDecks.checked };
        emptyDecks.disabled = true;
        if (await mutate('delete-content', submitted, ds)) close();
      }), ds, { variant: 'destructive' });
      observe(current => {
        if (!current) return;
        const blocked = !!activeBatch(current.batch);
        note.textContent = blocked ? deletionBlocked : '';
        confirm.update({ disabled: blocked, title: blocked ? deletionBlocked : undefined });
      }, ds);
    });
  }
  function deleteCue(proposition, cue, signal) { deleteContents({ cueIds: [cue.id] }, signal); }
  function previewCue(proposition, cue, archive, signal) {
    dialog(proposition.name, signal, ({ root, actions, signal: ds, close }) => {
      root.classList.add('fc-preview-dialog');
      const card = el('div', 'fc-review-card fc-preview-card'), answer = el('div', 'fc-answer');
      markdown(card, cue.question, ds); markdown(answer, cue.answer, ds);
      card.append(answer); root.append(card);
      if (!archive) {
        button(actions, 'Edit', () => { close(); editCue(proposition, cue, signal); }, ds);
        const deletion = button(actions, 'Delete', () => { close(); deleteCue(proposition, cue, signal); }, ds, { variant: 'destructive' });
        observe(current => { if (!current) return; const blocked = !!activeBatch(current.batch); deletion.update({ disabled: blocked, title: blocked ? deletionBlocked : undefined }); }, ds);
      }
    }, 'Close');
  }
  function memberships(proposition, state, signal) {
    dialog('Deck memberships', signal, ({ root, actions, signal: ds, run, close }) => {
      root.append(el('p', 'fc-muted', 'Memberships share the same cues, schedule, and history. Keep at least one deck.'));
      const choices = state.decks.map(deck => {
        const label = el('label', 'fc-check'), input = el('input'); input.type = 'checkbox'; input.checked = proposition.memberships.includes(deck.id);
        label.append(input, document.createTextNode(deck.name)); root.append(label); return { id: deck.id, input };
      });
      button(actions, 'Save memberships', run(async () => {
        const deckIds = choices.filter(choice => choice.input.checked).map(choice => choice.id);
        if (!deckIds.length) throw new Error('Choose at least one deck.');
        if (await mutate('set-memberships', { propositionId: proposition.id, deckIds }, ds)) close();
      }), ds, { variant: 'default' });
    });
  }
  function editDeck(deck, signal) {
    dialog(deck ? 'Deck settings' : 'Create deck', signal, ({ root, actions, signal: ds, run, close }) => {
      const name = field(root, 'Deck name', deck?.name || ''), limit = deck ? field(root, 'New propositions per day', deck.newLimit, 'number') : null;
      if (limit) { limit.min = '0'; limit.step = '1'; }
      button(actions, deck ? 'Save' : 'Create', run(async () => {
        if (!name.value.trim()) throw new Error('Enter a deck name.');
        const input = deck ? { id: deck.id, name: name.value, newLimit: Number(limit.value) } : { name: name.value };
        if (await mutate(deck ? 'save-deck' : 'create-deck', input, ds)) close();
      }), ds, { variant: 'default' });
      if (deck) {
        const deletion = button(actions, 'Delete deck…', () => { close(); deleteContents({ deckIds: [deck.id] }, signal); }, ds, { variant: 'destructive' });
        observe(current => { if (!current) return; const blocked = !!activeBatch(current.batch); deletion.update({ disabled: blocked, title: blocked ? deletionBlocked : undefined }); }, ds);
      }
    });
  }

  function mountLibrary(container, hostSignal) {
    const view = lifetime(hostSignal, ctx.signal), signal = view.signal;
    const root = el('div', 'fc-root fc-library'), toolbar = el('div', 'fc-toolbar'), error = el('p', 'fc-error');
    error.setAttribute('role', 'alert');
    const showError = text => { if (!signal.aborted) error.textContent = text; };
    const guarded = action => async () => { try { await action(); } catch (cause) { showError(message(cause)); } };
    const review = createReviewController({ ctx, signal, button, markdown, editCard: editCueById, rephraseCard: rephraseCue, onRated: () => { void refresh(); } });
    const practice = scope => review.openPractice(buildPracticeCards(snapshot, scope));
    const pickerSlot = el('div', 'fc-picker'), fileInput = el('input'), fileStatus = el('p', 'fc-muted fc-file-status');
    const canConvertFiles = typeof ctx.documents?.toMarkdown === 'function';
    fileInput.type = 'file'; fileInput.multiple = false; fileInput.hidden = true; fileInput.setAttribute('aria-label', 'Choose a file for flashcards');
    fileStatus.setAttribute('role', 'status');
    let generationIds = [], generationButton, fileButton, filePreparing = false, cleanupMessage = null;
    function updateGenerationButtons() {
      const busy = filePreparing || !!activeBatch(snapshot?.batch);
      generationButton?.update({ disabled: !generationIds.length || busy });
      fileButton?.update({ disabled: !canConvertFiles || busy });
    }
    const picker = widget(ctx.ui.mountKnowledgePicker(pickerSlot, { value: generationIds, onChange: ids => {
      generationIds = [...ids]; picker.update({ value: generationIds }); updateGenerationButtons();
    } }, { signal }), signal);
    toolbar.append(pickerSlot);
    generationButton = button(toolbar, 'Generate', () => confirmGeneration(generationIds, signal, showError), signal, { disabled: true, variant: 'default' });
    fileButton = button(toolbar, 'Generate from file…', () => fileInput.click(), signal, { disabled: !canConvertFiles, title: canConvertFiles ? undefined : 'Update LearnHarness to generate flashcards from files.' });
    toolbar.append(fileInput);
    const deckPanel = el('section', 'fc-deck-panel'), deckToolbar = el('div', 'fc-deck-toolbar');
    deckPanel.setAttribute('aria-label', 'Decks');
    const searchLabel = el('label', 'fc-search'), search = el('input', 'fc-input');
    search.type = 'search'; search.placeholder = 'Search decks, propositions, and cues'; search.setAttribute('aria-label', 'Search flashcards'); searchLabel.append(search);
    const batchArea = el('div'), selectionActions = el('div', 'fc-actions fc-selection-actions'), selectionCount = el('span', 'fc-muted'), treeSlot = el('div', 'fc-tree');
    const scopeActions = el('div', 'fc-actions fc-scope-actions'), selectionSummary = el('div', 'fc-selection-summary');
    selectionSummary.append(selectionCount); selectionActions.append(scopeActions, selectionSummary);
    let selection = { cueIds: [], propositionIds: [], count: 0 }, tree, hasPracticeCards = false;
    const currentScope = () => selection.count ? { cueIds: [...selection.cueIds], propositionIds: [...selection.propositionIds] } : {};
    const reviewAction = button(scopeActions, 'Review all', () => review.open(currentScope()), signal);
    const practiceAction = button(scopeActions, 'Practice all', () => practice(currentScope()), signal, { disabled: true });
    const deleteSlot = el('span', 'fc-delete-selected');
    const deleteAction = button(deleteSlot, 'Delete selected', () => deleteContents({ cueIds: [...selection.cueIds], propositionIds: [...selection.emptyPropositionIds], deckIds: [...selection.emptyDeckIds] }, signal), signal, { icon: trashIcon, iconOnly: true, size: 'icon-sm', variant: 'ghost', title: 'Delete selected' });
    const clearSelection = button(selectionSummary, 'Clear', () => tree.clearSelection(), signal, { variant: 'ghost', disabled: true });
    const updateSelection = () => {
      const selected = selection.count > 0;
      selectionCount.textContent = `${selection.count} selected`;
      reviewAction.update({ label: selected ? 'Review selected' : 'Review all', disabled: selected && !selection.cueIds.length });
      practiceAction.update({ label: selected ? 'Practice selected' : 'Practice all', disabled: selected ? !selection.cueIds.length : !hasPracticeCards });
      const blocked = !!activeBatch(snapshot?.batch);
      deleteAction.update({ disabled: !selected || blocked, title: blocked ? deletionBlocked : 'Delete selected' });
      if (selected) scopeActions.append(deleteSlot); else deleteSlot.remove();
      clearSelection.update({ disabled: !selected });
    };
    updateSelection();
    deckToolbar.append(searchLabel);
    button(deckToolbar, 'Create deck', () => editDeck(null, signal), signal);
    deckPanel.append(deckToolbar, selectionActions, treeSlot);
    const dashboardSlot = el('div', 'fc-dashboard-slot');
    root.append(toolbar, fileStatus, error, batchArea, deckPanel, dashboardSlot); container.append(root);
    const dashboard = mountDashboard({ container: dashboardSlot, signal });
    mountSideQuestionHistory({ ctx, container: root, signal, dialog });
    tree = mountLibraryTree({ ctx, container: treeSlot, signal, button,
      onReview: scope => review.open(scope), onPreview: (p, cue, archive) => previewCue(p, cue, archive, signal),
      onEdit: (p, cue) => editCue(p, cue, signal), onDelete: (p, cue) => deleteCue(p, cue, signal),
      onCreateCard: deck => createCard(deck, null, signal, created => revealCreatedCard(created, deck.id)),
      onCreateCue: (p, deck) => createCard(deck, p, signal, created => revealCreatedCard(created, deck.id)),
      onDeckSettings: deck => editDeck(deck, signal), onMemberships: p => memberships(p, snapshot, signal),
      onReorder: input => mutate('reorder', input, signal), onRename: (id, name) => mutate('save-deck', { id, name }, signal),
      onSelection: value => { selection = value; updateSelection(); }, onError: showError,
    });
    const revealDeck = (id, propositionId) => {
      if (signal.aborted || !id) return;
      search.value = ''; tree.update(snapshot, ''); tree.revealDeck(id, propositionId);
    };
    const revealCreatedCard = (created, preferredDeckId) => {
      if (signal.aborted) return;
      const p = snapshot.propositions.find(p => p.id === created.propositionId);
      if (!p) return;
      revealDeck(p.memberships.includes(preferredDeckId) ? preferredDeckId : p.memberships[0], p.id);
    };
    fileInput.addEventListener('change', async () => {
      const files = [...(fileInput.files || [])]; fileInput.value = '';
      if (signal.aborted || !canConvertFiles || filePreparing || activeBatch(snapshot?.batch) || !files.length) return;
      if (files.length !== 1) { showError('Choose one file at a time.'); return; }
      filePreparing = true; error.textContent = ''; fileStatus.textContent = 'Converting file…'; updateGenerationButtons();
      try {
        const converted = await ctx.documents.toMarkdown(files[0], { signal });
        if (signal.aborted) return;
        fileStatus.textContent = 'Preparing generation…';
        const preflight = await ctx.call('preflight-file', { name: converted.name, markdown: converted.markdown });
        if (signal.aborted) return;
        if (preflight.existingSourceId) {
          const opened = await ctx.call('open-file-deck', { sourceId: preflight.existingSourceId });
          if (signal.aborted) return;
          publish(opened.state); revealDeck(opened.deckId);
        } else confirmFileGeneration(preflight, converted.notices, signal, state => revealDeck(state.batch?.deckId));
      } catch (cause) { if (!signal.aborted) showError(message(cause)); }
      finally { if (!signal.aborted) { filePreparing = false; fileStatus.textContent = ''; updateGenerationButtons(); } }
    }, { signal });
    const retryFileGeneration = async batchId => {
      try {
        const preflight = await ctx.call('preflight-file-retry', { batchId });
        if (!signal.aborted) confirmFileGeneration(preflight, [], signal, state => revealDeck(state.batch?.deckId));
      } catch (cause) { if (!signal.aborted) showError(message(cause)); }
    };
    let batchScope = lifetime(signal);
    function renderBatch(batch) {
      batchScope.abort(); batchScope = lifetime(signal); batchArea.replaceChildren();
      const emptyFileResult = batch?.kind === 'file' && batch.status === 'completed' && batch.added === 0;
      if (!batch || (batch.status === 'completed' && !batch.error && !batch.chunks.some(chunk => chunk.error) && !emptyFileResult)) return;
      const bs = batchScope.signal, panel = el('section', 'fc-batch'); batchArea.append(panel);
      if (batch.kind === 'file') panel.append(el('p', 'fc-muted fc-file-name', batch.name));
      panel.append(el('p', '', `Generation: ${batch.status} · ${batch.completed}/${batch.total} chunks · ${batch.added} cues added`));
      if (emptyFileResult) panel.append(el('p', '', 'No flashcards were generated from this file.'));
      for (const chunk of batch.chunks.filter(chunk => chunk.error)) panel.append(el('p', 'fc-error', `Chunk ${chunk.id}: ${chunk.error}`));
      if (batch.error) panel.append(el('p', 'fc-error', batch.error));
      const controls = el('div', 'fc-actions'); panel.append(controls);
      if (activeBatch(batch)) button(controls, 'Cancel generation', guarded(() => mutate('cancel-generation', { batchId: batch.id }, signal)), bs);
      if (!activeBatch(batch) && (batch.kind === 'file' ? batch.failedChunkIds?.length : batch.failedTargetIds?.length)) button(controls, 'Retry failed…', () => batch.kind === 'file' ? retryFileGeneration(batch.id) : confirmGeneration(batch.failedTargetIds, signal, showError), bs);
      if (batch.error) button(controls, 'Retry saving', guarded(() => mutate('resume-results', {}, signal)), bs);
    }
    search.addEventListener('input', () => { if (snapshot) tree.update(snapshot, search.value); }, { signal });
    observe((state, loadError) => {
      if (signal.aborted) return; if (loadError) { showError(loadError); return; }
      if (state.cleanupError) { cleanupMessage = state.cleanupError; showError(cleanupMessage); }
      else if (cleanupMessage && error.textContent === cleanupMessage) { error.textContent = ''; cleanupMessage = null; }
      updateGenerationButtons(); renderBatch(state.batch); tree.update(state, search.value);
      hasPracticeCards = state.propositions.some(p => !p.archived && p.cues.some(c => !c.deleted)); updateSelection();
      dashboard.update(state.statistics);
    }, signal);
    return () => { view.abort(); review.dispose(); tree.dispose(); dashboard.dispose(); root.remove(); };
  }

  function mountSettings(container, hostSignal) {
    const scope = lifetime(hostSignal, ctx.signal), signal = scope.signal;
    const root = el('div', 'fc-root fc-settings'), error = el('p', 'fc-error'), fields = el('div');
    error.setAttribute('role', 'alert'); root.append(fields, error); container.append(root);
    let rows, catalog = null;
    const modelSettings = [];
    const updateModels = settings => { for (const update of modelSettings) update(settings); };
    const showError = (cause, target = error) => { if (!signal.aborted) target.textContent = message(cause); };
    const save = async (patch, target = error) => {
      try { const state = await ctx.call('save-settings', patch); if (signal.aborted) return; target.textContent = ''; publish(state); rows?.update({ rows: settingsRows(snapshot.settings) }); updateModels(snapshot.settings); }
      catch (cause) { showError(cause, target); throw cause; }
    };
    const settingsRows = settings => {
      const row = (key, label, value, type, parse = value => value, extras = {}) => ({ key, label, value, type, ...extras, onChange: async value => { try { await save({ [key]: parse(value) }); } catch (cause) { showError(cause); throw cause; } } });
      return [
        row('retention', 'Desired retention (%)', settings.retention * 100, 'number', value => Number(value) / 100, { min: 70, max: 99, step: 1 }),
        row('learningSteps', 'Learning steps (minutes)', settings.learningSteps.map(value => `${value}m`).join(' '), 'text', parseSteps),
        row('relearningSteps', 'Relearning steps (minutes)', settings.relearningSteps.map(value => `${value}m`).join(' '), 'text', parseSteps),
        row('dayStart', 'Day starts at (hour)', settings.dayStart, 'number', Number, { min: 0, max: 23, step: 1 }),
        row('chunkBudget', 'Generation chunk budget (estimated tokens)', settings.chunkBudget, 'number', Number, { min: 1, step: 1 }),
      ];
    };
    function mountModelSettings(settings, { key, label, modelKey, thinkingKey }) {
      const area = el('div', 'fc-model-settings'), followSlot = el('div', 'fc-follow-cheap-row'), modelError = el('p', 'fc-error');
      const modelPickers = el('div', 'fc-model-overrides'), modelRow = el('div', 'fc-model-row'), thinkingRow = el('div', 'fc-thinking-row');
      const modelSlot = el('div'), thinkingSlot = el('div');
      modelError.setAttribute('role', 'alert');
      modelRow.append(modelSlot); thinkingRow.append(thinkingSlot);
      modelPickers.append(modelRow, thinkingRow); area.append(followSlot, modelPickers, modelError); root.insertBefore(area, error);
      let overrideDraft = false, busy = false;
      const followingCheap = settings => !overrideDraft && !settings[modelKey] && settings[thinkingKey] == null;
      const changeModels = async patch => {
        if (busy || signal.aborted) return;
        busy = true; update(snapshot.settings);
        try { await save(patch, modelError); if (!signal.aborted) overrideDraft = false; }
        finally { busy = false; if (!signal.aborted) update(snapshot.settings); }
      };
      const followCheapRow = settings => ({ key, label, description: 'Follow cheap slot', type: 'toggle', value: followingCheap(settings), disabled: busy,
        onChange: async follow => {
          if (busy || signal.aborted) return;
          const cheap = catalog?.slots?.cheap;
          if (follow) await changeModels({ [modelKey]: null, [thinkingKey]: null });
          else if (cheap?.model) await changeModels({ [modelKey]: cheap.model, [thinkingKey]: cheap.thinkingLevel ?? null });
          else { overrideDraft = true; update(snapshot.settings); }
        },
      });
      const followRows = widget(ctx.ui.mountSettingsRows(followSlot, { rows: [followCheapRow(settings)] }, { signal }), signal);
      const modelPicker = widget(ctx.ui.mountModelPicker(modelSlot, { value: settings[modelKey] || undefined, onChange: async value => { try { await changeModels({ [modelKey]: value, [thinkingKey]: null }); } catch { /* Keep error visible. */ } } }, { signal }), signal);
      const thinkingPicker = widget(ctx.ui.mountThinkingPicker(thinkingSlot, { model: settings[modelKey] || undefined, value: settings[thinkingKey] ?? undefined, onChange: async value => { try { await changeModels({ [thinkingKey]: value }); } catch { /* Keep error visible. */ } } }, { signal }), signal);
      function update(settings) {
        const cheap = catalog?.slots?.cheap, following = followingCheap(settings), model = settings[modelKey] || cheap?.model || undefined;
        followRows.update({ rows: [followCheapRow(settings)] });
        modelPickers.hidden = modelRow.hidden = thinkingRow.hidden = following;
        modelPicker.update({ value: model, disabled: following || busy });
        thinkingPicker.update({ model, value: settings[thinkingKey] ?? (settings[modelKey] ? undefined : cheap?.thinkingLevel), disabled: following || busy || !model });
      }
      return update;
    }
    observe((state, loadError) => {
      if (signal.aborted) return; if (loadError) { showError(loadError); return; }
      if (!rows) {
        rows = widget(ctx.ui.mountSettingsRows(fields, { rows: settingsRows(state.settings) }, { signal }), signal);
        modelSettings.push(
          mountModelSettings(state.settings, { key: 'followCheapSlot', label: 'Card generation', modelKey: 'modelOverride', thinkingKey: 'thinkingOverride' }),
          mountModelSettings(state.settings, { key: 'followSideCheapSlot', label: 'Side conversation', modelKey: 'sideModelOverride', thinkingKey: 'sideThinkingOverride' }),
        );
        updateModels(state.settings);
        void ctx.call('get-catalog').then(value => { if (!signal.aborted) { catalog = value; updateModels(snapshot.settings); } }).catch(showError);
      } else { rows.update({ rows: settingsRows(state.settings) }); updateModels(state.settings); }
    }, signal);
    return () => { scope.abort(); root.remove(); };
  }
  registrations.push(ctx.registerView({ id: 'library', name: 'Flashcards', mount: mountLibrary }));
  registrations.push(ctx.registerAction({ id: 'open', name: 'Flashcards', icon: flashcardsIcon, run: () => ctx.app.openView('library') }));
  registrations.push(ctx.placeAction({ id: 'open-sidebar', actionId: 'open', location: 'sidebar' }));
  registrations.push(ctx.registerSettings(mountSettings));
  registrations.push(ctx.onNotification(event => { if ((!event.pluginId || event.pluginId === ctx.manifest.id) && ['changed', 'batch-changed'].includes(event.topic)) void refresh(); }));
  registrations.push(ctx.onResync(() => { void refresh(); }));
  registrations.push(ctx.onAppEvent(event => { if (['sources-changed', 'activity-changed', 'chats-changed'].includes(event.type)) void refresh(); }));
  const dispose = () => { for (const unregister of registrations.splice(0).reverse()) unregister(); observers.clear(); };
  ctx.cleanup(dispose); return dispose;
}
